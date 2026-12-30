use std::collections::HashSet;
use std::path::Path;

use futures::{stream, StreamExt};

mod batch;

use super::auth::{forge_to_app_error, host_configs, resolve_credentials};
use super::provider::{ForgeContext, ForgeError, ForgeProvider};
use super::{api_base_url, effective_kind, provider_for};
use crate::error::AppError;
use crate::host::{detect_origin_remote, GitHost, RemoteInfo};
use crate::state::GitState;

/// A feature's forge, resolved end to end: which provider speaks for it, where
/// its API lives, and the credentials to reach it with.
pub struct FeatureForge {
    pub context: ForgeContext,
    pub kind: GitHost,
    pub provider: &'static dyn ForgeProvider,
}

/// Why a feature has no usable forge.
pub enum ForgeAccessError {
    /// The forge is not connected, or cannot be: the user can act on it.
    Forge(ForgeError),
    App(AppError),
}

impl From<AppError> for ForgeAccessError {
    fn from(error: AppError) -> Self {
        Self::App(error)
    }
}

impl From<ForgeError> for ForgeAccessError {
    fn from(error: ForgeError) -> Self {
        Self::Forge(error)
    }
}

/// [`feature_forge`] for callers that answer every failure the same way.
pub async fn feature_forge_context(
    state: &GitState,
    feature_id: i64,
) -> Result<FeatureForge, AppError> {
    feature_forge(state, feature_id)
        .await
        .map_err(|error| match error {
            ForgeAccessError::Forge(error) => forge_to_app_error(error),
            ForgeAccessError::App(error) => error,
        })
}

/// Resolve everything a per-feature forge call needs, in one place.
///
/// Both the comment list and the image proxy have to agree on the host, the
/// kind, and the credentials for a feature — resolving them twice invites the
/// two to drift, and an image authenticated against a host the comment fetch
/// rejected would fail in a way neither route could explain.
pub async fn feature_forge(
    state: &GitState,
    feature_id: i64,
) -> Result<FeatureForge, ForgeAccessError> {
    let target = resolve_feature_target(state, feature_id).await;
    if let Some(error) = target.error {
        return Err(AppError::internal(error).into());
    }
    let remote = target
        .remote
        .ok_or_else(|| AppError::BadRequest("Feature has no origin remote".into()))?;
    let configs = host_configs()?;
    let config = configs.get(&remote.hostname);
    let kind = effective_kind(remote.host, config);
    let provider = provider_for(kind)
        .ok_or_else(|| ForgeError::Configuration("Configure this remote's forge kind".into()))?;
    let api_base_url = api_base_url(&remote.hostname, kind, config)?
        .ok_or_else(|| ForgeError::Configuration("Configure this forge's API base URL".into()))?;
    let credentials = resolve_credentials(&state.forge_auth, &remote.hostname, kind, config)
        .await?
        .ok_or_else(|| ForgeError::Configuration("Connect this forge in Settings first".into()))?;
    Ok(FeatureForge {
        context: ForgeContext {
            remote,
            api_base_url,
            credentials,
            http: state.forge_http.clone(),
        },
        kind,
        provider,
    })
}

#[derive(Debug, Clone)]
pub struct FeatureForgeTarget {
    pub feature_id: i64,
    /// The conversation's current branch.
    pub branch: Option<String>,
    /// Every branch to look proposals up for: the current one first, then
    /// the conversation's other linked branches.
    pub tracked: Vec<TrackedBranch>,
    pub remote: Option<RemoteInfo>,
    pub error: Option<String>,
}

#[derive(Debug, Clone)]
pub struct TrackedBranch {
    pub name: String,
    /// Stored as one of the conversation's branches, so its proposal is worth
    /// remembering. False for the checkout a worktree-free conversation only
    /// follows: remembering it would link every branch the user visits.
    pub linked: bool,
    /// The proposal last recorded for it (number, state), which survives a
    /// restart where the in-memory snapshot does not.
    pub stored_pr: Option<(u64, String)>,
}

pub async fn active_feature_targets(state: &GitState) -> Result<Vec<FeatureForgeTarget>, AppError> {
    batch::active_feature_targets(&state.read_pool).await
}

/// Resolve one feature's forge target with the same rules as the poller.
pub async fn resolve_feature_target(state: &GitState, feature_id: i64) -> FeatureForgeTarget {
    batch::feature_target(&state.read_pool, feature_id).await
}

pub(super) fn failed_target(feature_id: i64, error: impl Into<String>) -> FeatureForgeTarget {
    FeatureForgeTarget {
        feature_id,
        branch: None,
        tracked: Vec::new(),
        remote: None,
        error: Some(error.into()),
    }
}

pub(super) fn linked_branch_entry(
    branch: String,
    pr_number: Option<i64>,
    pr_state: Option<String>,
) -> TrackedBranch {
    TrackedBranch {
        stored_pr: pr_number
            .and_then(|number| u64::try_from(number).ok())
            .map(|number| (number, pr_state.unwrap_or_default())),
        name: branch,
        linked: true,
    }
}

pub(super) fn assemble_tracked(
    mut tracked: Vec<TrackedBranch>,
    recorded: Option<String>,
    current: Option<&str>,
) -> Vec<TrackedBranch> {
    if let Some(name) = recorded.filter(|n| !tracked.iter().any(|branch| branch.name == *n)) {
        tracked.push(TrackedBranch {
            name,
            linked: true,
            stored_pr: None,
        });
    }
    if let Some(current) = current {
        let entry = match tracked.iter().position(|branch| branch.name == current) {
            Some(index) => tracked.remove(index),
            None => TrackedBranch {
                name: current.to_string(),
                linked: false,
                stored_pr: None,
            },
        };
        tracked.insert(0, entry);
    }
    tracked
}

pub async fn detected_project_remotes(state: &GitState) -> Result<Vec<RemoteInfo>, AppError> {
    let paths = sqlx::query_scalar::<_, String>("SELECT path FROM projects ORDER BY id")
        .fetch_all(&state.read_pool)
        .await?;
    let discovered = stream::iter(paths)
        .map(|path| async move { remote_for_path(Path::new(&path)).await })
        .buffered(8)
        .collect::<Vec<_>>()
        .await;
    let mut remotes = Vec::new();
    let mut seen = HashSet::new();
    for remote in discovered {
        let Some(remote) = remote? else {
            continue;
        };
        let key = format!("{}:{}/{}", remote.hostname, remote.owner, remote.repo);
        if seen.insert(key) {
            remotes.push(remote);
        }
    }
    Ok(remotes)
}

async fn remote_for_path(path: &Path) -> Result<Option<RemoteInfo>, AppError> {
    if !crate::shared::git_context::has_git_metadata(path).await? {
        return Ok(None);
    }
    detect_origin_remote(path).await
}
