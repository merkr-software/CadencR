//! A paired machine hands this one a conversation (`POST /api/mesh/sessions`):
//! bring the pushed branch here, create the conversation as a local spawn
//! would, and send it the brief. Nothing of the caller's session exists here,
//! so nothing is inherited from it; the caller may follow the brief's turn
//! (`mesh_follow`). A launch the caller queued (`idempotency_key`, no source
//! session) is created once whatever the retries, its first prompt goes out
//! as the user's own message, and nothing follows it.

mod first_prompt;

use std::path::Path;

use axum::http::StatusCode;

use self::first_prompt::{dispatch, first_prompt, Target};
pub(super) use self::first_prompt::{settle, PendingPrompt};
use super::spawn_permissions::{SpawnPermissions, INHERIT};
use super::spawn_persist::insert_spawned_session;
use super::spawn_placement::reserve_placement;
use super::spawn_resolve::{
    codex_permission_mode_for_spawn, fetch_project_by_id, preflight_spawn_worktree,
    resolve_spawn_runtime, RuntimeRequest, SpawnRuntimeSelection, TargetProject,
};
use super::trimmed_optional;
use crate::domain::agents::providers::bypass_permission_opt_in;
use crate::domain::feature_events::FeatureEventAction;
use crate::domain::features::placement::{keep_summary, PlacementSummary};
use crate::domain::features::service::{insert_feature_with_worktree, NewFeature};
use crate::domain::git::workflow_service::{checkout_project_branch, LaunchCheckout};
use crate::domain::mcp::state::McpControlContext;
use crate::domain::mesh::pushed_branch;
use crate::domain::mesh::session_wire::{PeerBranch, PeerSpawnRequest, PeerSpawnResponse};
use crate::domain::mesh::spawn_requests::{self, Owned};
use crate::domain::remote::repo as remote_repo;
use crate::domain::workflow::worktree::launch_preflight::{
    refuse_unplaceable, LaunchPlacement, LaunchProject,
};
use crate::domain::ws_session::runtime::prompt::McpSettings;
use crate::error::AppError;
use crate::shared::cross_machine_id::{feature_uuid, require_canonical_uuid, session_uuid};
use crate::shared::worktree_paths::default_worktrees_root;

/// Create the conversation the paired machine `from_node` asked for.
/// A queued launch's `idempotency_key` makes it happen once
/// ([`super::peer_spawn_once`]).
pub(super) async fn accept_peer_spawn(
    state: &McpControlContext,
    from_node: &str,
    request: PeerSpawnRequest,
) -> Result<PeerSpawnResponse, AppError> {
    match request.idempotency_key.clone() {
        Some(key) if request.lookup => {
            super::peer_spawn_once::look_up(state, from_node, &key).await
        }
        Some(key) => super::peer_spawn_once::accept_once(state, from_node, &key, request).await,
        // A lookup only reads a key: without one it never creates anything.
        None if request.lookup => Err(AppError::BadRequest(
            "a lookup names the launch's idempotency_key".into(),
        )),
        None => {
            let prepared = prepare(state, &request, None).await?;
            Ok(create(state, from_node, request, prepared).await?.response)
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
    /// The project's folder held on the launch's branch until its first
    /// prompt is taken ("on branch").
    held: Option<LaunchCheckout>,
    pub(super) feature_id: i64,
}

/// Everything that can refuse the spawn, then the feature row (one
/// transaction, with the launch's key recording it under `owned`): an error
/// here leaves no conversation behind.
pub(super) async fn prepare(
    state: &McpControlContext,
    request: &PeerSpawnRequest,
    owned: Option<&Owned>,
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
    let here = LaunchProject {
        name: &project.name,
        path: Path::new(&project.path),
    };
    refuse_unplaceable(here, placement(&request.branch), default_worktrees_root).await?;
    let runtime = resolve_spawn_runtime(state, None, &project, runtime_request(request)).await?;
    let permissions = permissions(state, &runtime, request).await?;
    let (base_branch, held) = bring_branch_here(state, &project, &request.branch).await?;
    bypass_permission_opt_in(&*runtime.adapter, &state.read_pool, None, Some(project.id)).await?;
    let feature = NewFeature {
        project_id: project.id,
        title: trimmed_optional(request.title.as_deref()),
        type_: Some("ws-session".to_string()),
        worktree_mode: Some(worktree_mode.to_string()),
        reuse_branch: reuse_branch.clone(),
        base_branch,
    }
    .validated(&state.read_pool)
    .await?;
    let mut tx = state.write_pool.begin().await?;
    let created = insert_feature_with_worktree(&mut tx, feature).await?;
    if let Some(owned) = owned {
        spawn_requests::created_in(&mut tx, owned, created.id).await?;
    }
    tx.commit().await?;
    Ok(Prepared {
        project,
        brief,
        worktree_mode,
        reuse_branch,
        runtime,
        permissions,
        held,
        feature_id: created.id,
    })
}

/// The conversation created, and its first prompt if it is still starting.
pub(super) struct Created {
    pub(super) response: PeerSpawnResponse,
    pub(super) pending: Option<PendingPrompt>,
}

/// Complete the conversation whose feature [`prepare`] created, and send its
/// first prompt.
pub(super) async fn create(
    state: &McpControlContext,
    from_node: &str,
    request: PeerSpawnRequest,
    prepared: Prepared,
) -> Result<Created, AppError> {
    let Prepared {
        project,
        brief,
        worktree_mode,
        reuse_branch,
        runtime,
        permissions,
        held,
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
    let target = Target {
        from_node,
        feature_id,
        session_id,
    };
    let first = first_prompt(state, &target, &request, brief).await?;
    state.projects.feature_events_tx.emit(
        feature_id,
        Some(project.id),
        FeatureEventAction::Created,
    );
    audit(state, from_node, &request, &session_uuid).await?;
    let reply_wait_id = first.reply_wait_id();
    let dispatched = dispatch(state, &target, first, held).await;
    let response = PeerSpawnResponse {
        feature_id,
        feature_uuid: Some(feature_uuid),
        session_id,
        session_uuid,
        project_id: project.id,
        project_name: project.name,
        branch: placement.branch,
        worktree_path: placement.worktree_path,
        dispatch_error: dispatched.error,
        dispatch_pending: dispatched.brief_pending || dispatched.pending.is_some(),
        reply_wait_id,
    };
    Ok(Created {
        response,
        pending: dispatched.pending,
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

/// What the first prompt makes here for `branch`, once it is fetched.
fn placement(branch: &PeerBranch) -> LaunchPlacement<'_> {
    match branch {
        PeerBranch::PushedBranch { branch } => LaunchPlacement::BranchWorktree { branch },
        PeerBranch::NewWorktree { base: Some(_) } => LaunchPlacement::NewWorktreeFromFetched,
        PeerBranch::NewWorktree { base: None } => LaunchPlacement::NewWorktree { base: None },
        PeerBranch::ProjectBranch { base } => LaunchPlacement::ProjectBranch {
            base: base.as_deref(),
        },
        PeerBranch::OnBranch { .. } | PeerBranch::None => LaunchPlacement::ProjectFolder,
    }
}

/// Fetch the pushed branch. Worked on as is, it becomes the local branch; a
/// new worktree only forks from it, so no local branch moves and the base it
/// returns is the fetched `origin/<base>`: a local `<base>` checked out in the
/// project folder or another worktree never stops it. Without a base, a new
/// worktree forks from the project's HEAD here. A launch picked a branch of
/// the project's folder: it is switched to it, and held there.
async fn bring_branch_here(
    state: &McpControlContext,
    project: &TargetProject,
    branch: &PeerBranch,
) -> Result<(Option<String>, Option<LaunchCheckout>), AppError> {
    let repo = Path::new(&project.path);
    match branch {
        PeerBranch::PushedBranch { branch } => {
            pushed_branch::bring_here(repo, branch).await?;
            Ok((None, None))
        }
        PeerBranch::NewWorktree { base: Some(base) } => {
            let base = pushed_branch::fetch_start_point(repo, base).await?;
            Ok((Some(base), None))
        }
        PeerBranch::OnBranch { branch } => {
            let held = checkout_project_branch(&state.projects.git, project.id, branch).await?;
            Ok((None, Some(held)))
        }
        PeerBranch::NewWorktree { base: None }
        | PeerBranch::ProjectBranch { .. }
        | PeerBranch::None => Ok((None, None)),
    }
}

/// Why Auto chose this machine, kept on the conversation.
async fn keep_placement(
    state: &McpControlContext,
    feature_id: i64,
    placement: Option<&PlacementSummary>,
) -> Result<(), AppError> {
    match placement {
        Some(placement) => keep_summary(&state.write_pool, feature_id, placement).await,
        None => Ok(()),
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
    state: &McpControlContext,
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
        read_only: None,
    })
}

async fn audit(
    state: &McpControlContext,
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
