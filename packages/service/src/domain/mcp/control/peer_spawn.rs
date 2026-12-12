//! A paired machine hands this one a conversation (`POST /api/mesh/sessions`):
//! bring the pushed branch here, create the conversation as a local spawn
//! would, and send it the brief. Nothing of the caller's session exists here,
//! so nothing is inherited from it; the caller may follow the brief's turn
//! (`mesh_follow`). A launch the caller queued (`idempotency_key`, no source
//! session) is created once whatever the retries, its first prompt goes out
//! as the user's own message, and nothing follows it.

use std::path::Path;
use std::time::Duration;

use axum::http::StatusCode;

use super::mesh_follow::{self, dispatch_peer_prompt, persist_peer_prompt};
use super::spawn_permissions::{SpawnPermissions, INHERIT};
use super::spawn_persist::insert_spawned_session;
use super::spawn_placement::reserve_placement;
use super::spawn_resolve::{
    codex_permission_mode_for_spawn, fetch_project_by_id, preflight_spawn_worktree,
    resolve_spawn_runtime, RuntimeRequest, SpawnRuntimeSelection, TargetProject,
};
use super::trimmed_optional;
use crate::app_state::AppState;
use crate::domain::feature_events::FeatureEventAction;
use crate::domain::features::service::create_feature_with_worktree;
use crate::domain::git::workflow_service::checkout_project_branch;
use crate::domain::mesh::pushed_branch;
use crate::domain::mesh::session_wire::{PeerBranch, PeerSpawnRequest, PeerSpawnResponse};
use crate::domain::placement::{keep_summary, PlacementSummary};
use crate::domain::remote::repo as remote_repo;
use crate::domain::ws_session::protocol::NewProjectBranchPayload;
use crate::domain::ws_session::runtime::application::{dispatch_launch_prompt, LaunchPrompt};
use crate::domain::ws_session::runtime::prompt::McpSettings;
use crate::error::AppError;
use crate::shared::cross_machine_id::{feature_uuid, require_canonical_uuid, session_uuid};

/// How long the answer waits for a queued launch's first prompt to be
/// delivered (worktree setup, agent start) before reporting it still running.
const LAUNCH_DISPATCH_WAIT: Duration = Duration::from_secs(10);

/// Create the conversation the paired machine `from_node` asked for.
/// A queued launch's `idempotency_key` makes it happen once
/// ([`super::peer_spawn_once`]).
pub(crate) async fn accept_peer_spawn(
    state: &AppState,
    from_node: &str,
    request: PeerSpawnRequest,
) -> Result<PeerSpawnResponse, AppError> {
    match request.idempotency_key.clone() {
        Some(key) => super::peer_spawn_once::accept_once(state, from_node, &key, request).await,
        None => {
            let prepared = prepare(state, &request).await?;
            create(state, from_node, request, prepared).await
        }
    }
}

/// What a spawn checked and resolved before creating anything here.
pub(super) struct Prepared {
    project: TargetProject,
    brief: String,
    worktree_mode: &'static str,
    reuse_branch: Option<String>,
    runtime: SpawnRuntimeSelection,
    permissions: SpawnPermissions,
    pub(super) feature_id: i64,
}

/// Everything that can refuse the spawn, then the feature row (one
/// transaction): an error here leaves no conversation behind.
pub(super) async fn prepare(
    state: &AppState,
    request: &PeerSpawnRequest,
) -> Result<Prepared, AppError> {
    let project = fetch_project_by_id(&state.read_pool, request.project_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("project {} not found", request.project_id)))?;
    let brief = trimmed_optional(Some(&request.initial_message))
        .ok_or_else(|| AppError::BadRequest("initial_message is required".into()))?;
    require_source(request)?;
    McpSettings::read()?;
    let (worktree_mode, reuse_branch) = worktree_settings(&request.branch);
    // Everything that can refuse locally does, before any network fetch.
    preflight_spawn_worktree(&project, worktree_mode)?;
    let runtime = resolve_spawn_runtime(state, None, &project, runtime_request(request)).await?;
    let permissions = permissions(state, &runtime, request).await?;
    let base_branch = bring_branch_here(state, &project, &request.branch).await?;
    if let Some(adapter) = crate::domain::agents::runtime_adapter(&runtime.effective_provider) {
        adapter
            .bypass_permission_opt_in(&state.read_pool, None, Some(project.id))
            .await?;
    }
    let created = create_feature_with_worktree(
        &state.write_pool,
        project.id,
        trimmed_optional(request.title.as_deref()),
        Some("ws-session".to_string()),
        Some(worktree_mode.to_string()),
        reuse_branch.clone(),
        base_branch,
    )
    .await?;
    Ok(Prepared {
        project,
        brief,
        worktree_mode,
        reuse_branch,
        runtime,
        permissions,
        feature_id: created.id,
    })
}

/// Complete the conversation whose feature [`prepare`] created, and send its
/// first prompt.
pub(super) async fn create(
    state: &AppState,
    from_node: &str,
    request: PeerSpawnRequest,
    prepared: Prepared,
) -> Result<PeerSpawnResponse, AppError> {
    let Prepared {
        project,
        brief,
        worktree_mode,
        reuse_branch,
        runtime,
        permissions,
        feature_id,
    } = prepared;
    let placement = reserve_placement(
        state,
        &project,
        feature_id,
        worktree_mode,
        reuse_branch,
        true,
    )
    .await?;
    let session_id = insert_spawned_session(state, feature_id, &runtime, &permissions).await?;
    let session_uuid = session_uuid(&state.write_pool, session_id).await?;
    let feature_uuid = feature_uuid(&state.write_pool, feature_id).await?;
    keep_placement(state, feature_id, request.placement.as_ref()).await?;
    let first = first_prompt(state, from_node, &request, feature_id, session_id, brief).await?;
    state
        .feature_events_tx
        .emit(feature_id, Some(project.id), FeatureEventAction::Created);
    audit(state, from_node, &request, &session_uuid).await?;
    let reply_wait_id = first.reply_wait_id();
    let (dispatch_error, dispatch_pending) = dispatch(state, feature_id, session_id, first).await;
    Ok(PeerSpawnResponse {
        feature_id,
        feature_uuid: Some(feature_uuid),
        session_id,
        session_uuid,
        project_id: project.id,
        project_name: project.name,
        branch: placement.branch,
        worktree_path: placement.worktree_path,
        dispatch_error,
        dispatch_pending,
        reply_wait_id,
    })
}

/// A handed-over session names its source; only a queued launch has none.
fn require_source(request: &PeerSpawnRequest) -> Result<(), AppError> {
    match &request.source_session_uuid {
        Some(source) => require_canonical_uuid(source, "source_session_uuid"),
        None if request.is_launch() => Ok(()),
        None => Err(AppError::BadRequest(
            "source_session_uuid is required".into(),
        )),
    }
}

/// `(worktree_mode, reuse_branch)` as `features` stores them.
fn worktree_settings(branch: &PeerBranch) -> (&'static str, Option<String>) {
    match branch {
        PeerBranch::PushedBranch { branch } => ("reuse", Some(branch.clone())),
        PeerBranch::NewWorktree { .. } => ("new", None),
        // The prompt forks the branch in the project's folder, or works on it.
        PeerBranch::ProjectBranch { .. } | PeerBranch::OnBranch { .. } | PeerBranch::None => {
            ("skip", None)
        }
    }
}

/// Fetch the pushed branch. Worked on as is, it becomes the local branch; a
/// new worktree only forks from it, so no local branch moves and the base it
/// returns is the fetched `origin/<base>`: a local `<base>` checked out in the
/// project folder or another worktree never stops it. Without a base, a new
/// worktree forks from the project's HEAD here. A launch picked a branch of
/// the project's folder: it is switched to it.
async fn bring_branch_here(
    state: &AppState,
    project: &TargetProject,
    branch: &PeerBranch,
) -> Result<Option<String>, AppError> {
    let repo = Path::new(&project.path);
    match branch {
        PeerBranch::PushedBranch { branch } => {
            pushed_branch::bring_here(repo, branch).await?;
            Ok(None)
        }
        PeerBranch::NewWorktree { base: Some(base) } => {
            pushed_branch::fetch_start_point(repo, base).await.map(Some)
        }
        PeerBranch::OnBranch { branch } => {
            checkout_project_branch(state, project.id, branch).await?;
            Ok(None)
        }
        PeerBranch::NewWorktree { base: None }
        | PeerBranch::ProjectBranch { .. }
        | PeerBranch::None => Ok(None),
    }
}

/// Why Auto chose this machine, kept on the conversation.
async fn keep_placement(
    state: &AppState,
    feature_id: i64,
    placement: Option<&PlacementSummary>,
) -> Result<(), AppError> {
    match placement {
        Some(placement) => keep_summary(&state.write_pool, feature_id, placement).await,
        None => Ok(()),
    }
}

/// The conversation's first prompt: a handed-over session's brief, already
/// persisted with the caller's wait for its turn, or a queued launch's
/// message, persisted by the prompt path.
enum FirstPrompt {
    Brief {
        message: crate::domain::sessions::user_messages::PersistedUserMessage,
        reply_wait_id: i64,
    },
    Launch(LaunchPrompt),
}

impl FirstPrompt {
    fn reply_wait_id(&self) -> Option<i64> {
        match self {
            Self::Brief { reply_wait_id, .. } => Some(*reply_wait_id),
            Self::Launch(_) => None,
        }
    }
}

async fn first_prompt(
    state: &AppState,
    from_node: &str,
    request: &PeerSpawnRequest,
    feature_id: i64,
    session_id: i64,
    brief: String,
) -> Result<FirstPrompt, AppError> {
    let Some(source) = request.source_session_uuid.as_deref() else {
        return Ok(FirstPrompt::Launch(launch_prompt(request, brief)));
    };
    let message =
        persist_peer_prompt(state, feature_id, session_id, &brief, uuid::Uuid::new_v4()).await?;
    // Always armed: the brief's turn keeps the session followed (running)
    // until it ends, whether or not its end is delivered there.
    let waiter = mesh_follow::Waiter {
        node_id: from_node,
        source_session_uuid: source,
    };
    let reply_wait_id = mesh_follow::arm(&state.write_pool, waiter, session_id, message.id).await?;
    Ok(FirstPrompt::Brief {
        message,
        reply_wait_id,
    })
}

/// A queued launch's first prompt: the user's own message, as the composer
/// would have sent it. Its uuid follows from the launch's, so a second
/// delivery of the same launch reconciles with the first.
fn launch_prompt(request: &PeerSpawnRequest, text: String) -> LaunchPrompt {
    let key = request.idempotency_key.as_deref().unwrap_or_default();
    LaunchPrompt {
        text,
        attachments: request.attachments.clone(),
        new_project_branch: match &request.branch {
            PeerBranch::ProjectBranch { base } => {
                Some(NewProjectBranchPayload { base: base.clone() })
            }
            _ => None,
        },
        message_uuid: uuid::Uuid::new_v5(
            &uuid::Uuid::NAMESPACE_URL,
            format!("cadencr:mesh-launch:{key}").as_bytes(),
        ),
    }
}

/// Deliver the first prompt; report its outcome when it settles in time,
/// else that it is still running.
async fn dispatch(
    state: &AppState,
    feature_id: i64,
    session_id: i64,
    first: FirstPrompt,
) -> (Option<String>, bool) {
    let launch = match first {
        FirstPrompt::Brief {
            message,
            reply_wait_id,
        } => {
            return dispatch_peer_prompt(
                state,
                feature_id,
                session_id,
                message,
                Some(reply_wait_id),
            )
            .await
        }
        FirstPrompt::Launch(launch) => launch,
    };
    let state = state.clone();
    let task = tokio::spawn(async move {
        dispatch_launch_prompt(&state, feature_id, session_id, launch)
            .await
            .map(|outcome| outcome.delivery_confirmed())
    });
    match tokio::time::timeout(LAUNCH_DISPATCH_WAIT, task).await {
        Ok(Ok(Ok(()))) => (None, false),
        Ok(Ok(Err(error))) => (Some(error.to_string()), false),
        Ok(Err(error)) => (Some(format!("delivery task failed: {error}")), false),
        Err(_) => (None, true),
    }
}

fn runtime_request(request: &PeerSpawnRequest) -> RuntimeRequest<'_> {
    RuntimeRequest {
        provider: request.provider.as_deref(),
        model: request.model.as_deref(),
        thinking_level: request.thinking_level.as_deref(),
        ..RuntimeRequest::default()
    }
}

/// The requested mode, else the provider's default. There is no caller here
/// to inherit from.
async fn permissions(
    state: &AppState,
    runtime: &SpawnRuntimeSelection,
    request: &PeerSpawnRequest,
) -> Result<SpawnPermissions, AppError> {
    let permission_mode = trimmed_optional(request.permission_mode.as_deref());
    if permission_mode.as_deref() == Some(INHERIT) {
        return Err(AppError::coded(
            StatusCode::BAD_REQUEST,
            "MESH_PERMISSION_INHERIT",
            "permission_mode \"inherit\" cannot cross machines: name the mode",
        ));
    }
    Ok(SpawnPermissions {
        permission_mode,
        codex_permission_mode: codex_permission_mode_for_spawn(
            state,
            runtime,
            trimmed_optional(request.codex_permission_mode.as_deref()).as_deref(),
        )
        .await?
        .mode,
    })
}

async fn audit(
    state: &AppState,
    from_node: &str,
    request: &PeerSpawnRequest,
    session_uuid: &str,
) -> Result<(), AppError> {
    let from = match (&request.source_session_uuid, &request.idempotency_key) {
        (Some(source), _) => format!("from session {source}"),
        (None, Some(key)) => format!("queued launch {key}"),
        (None, None) => "no source".to_string(),
    };
    let detail = format!(
        "session {session_uuid} in project {} for {from_node} ({from})",
        request.project_id
    );
    remote_repo::record_audit(
        &state.write_pool,
        "mesh_session_spawned",
        None,
        Some(&detail),
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_peer_branch_maps_to_a_feature_worktree_mode() {
        let pushed = PeerBranch::PushedBranch {
            branch: "feat/x".into(),
        };
        assert_eq!(worktree_settings(&pushed), ("reuse", Some("feat/x".into())));
        let new = PeerBranch::NewWorktree {
            base: Some("feat/x".into()),
        };
        assert_eq!(worktree_settings(&new), ("new", None));
        assert_eq!(
            worktree_settings(&PeerBranch::NewWorktree { base: None }),
            ("new", None)
        );
        assert_eq!(worktree_settings(&PeerBranch::None), ("skip", None));
        let project = PeerBranch::ProjectBranch { base: None };
        assert_eq!(worktree_settings(&project), ("skip", None));
        let on = PeerBranch::OnBranch {
            branch: "feat/y".into(),
        };
        assert_eq!(worktree_settings(&on), ("skip", None));
    }
}
