//! A paired machine hands this one a conversation (`POST /api/mesh/sessions`):
//! bring the pushed branch here, create the conversation as a local spawn
//! would, and send it the brief. Nothing of the caller's session exists here,
//! so nothing is inherited from it and nothing follows it. A launch the
//! caller queued (`idempotency_key`) is created once whatever the retries,
//! and its first prompt goes out as the user's own message.

use std::path::Path;
use std::time::Duration;

use axum::http::StatusCode;

use super::generated_message::dispatch_generated_prompt;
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
use crate::domain::features::service::{create_feature_with_worktree, set_feature_setting};
use crate::domain::git::workflow_service::checkout_project_branch;
use crate::domain::mesh::pushed_branch;
use crate::domain::mesh::session_wire::{PeerBranch, PeerSpawnRequest, PeerSpawnResponse};
use crate::domain::mesh::spawn_requests::{self, Claim};
use crate::domain::placement::{normalize_summary, PlacementSummary, PLACEMENT_SETTING_KEY};
use crate::domain::remote::repo as remote_repo;
use crate::domain::sessions::user_messages::{
    persist_user_message, NewUserMessage, PersistedUserMessage,
};
use crate::domain::ws_session::protocol::NewProjectBranchPayload;
use crate::domain::ws_session::runtime::application::{dispatch_launch_prompt, LaunchPrompt};
use crate::domain::ws_session::runtime::prompt::{publish_user_message, McpSettings};
use crate::error::AppError;
use crate::shared::cross_machine_id::{feature_uuid, require_canonical_uuid, session_uuid};
use crate::shared::discard::cleanup;

/// How long the answer waits for the brief's delivery (worktree setup, agent
/// start) before reporting it still running.
const DISPATCH_WAIT: Duration = Duration::from_secs(10);

pub(crate) async fn accept_peer_spawn(
    state: &AppState,
    from_node: &str,
    request: PeerSpawnRequest,
) -> Result<PeerSpawnResponse, AppError> {
    let Some(key) = request.idempotency_key.clone() else {
        return create_peer_session(state, from_node, request).await;
    };
    require_canonical_uuid(&key, "idempotency_key")?;
    match spawn_requests::claim(&state.write_pool, &key, from_node).await? {
        Claim::Answered(response) => return Ok(*response),
        Claim::Claimed => {}
    }
    match create_peer_session(state, from_node, request).await {
        Ok(response) => {
            spawn_requests::answer(&state.write_pool, &key, &response).await?;
            Ok(response)
        }
        Err(error) => {
            cleanup(
                spawn_requests::release(&state.write_pool, &key).await,
                "release the spawn's idempotency key",
            );
            Err(error)
        }
    }
}

async fn create_peer_session(
    state: &AppState,
    from_node: &str,
    request: PeerSpawnRequest,
) -> Result<PeerSpawnResponse, AppError> {
    let project = fetch_project_by_id(&state.read_pool, request.project_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("project {} not found", request.project_id)))?;
    let brief = trimmed_optional(Some(&request.initial_message))
        .ok_or_else(|| AppError::BadRequest("initial_message is required".into()))?;
    match &request.source_session_uuid {
        Some(source) => require_canonical_uuid(source, "source_session_uuid")?,
        None if request.is_launch() => {}
        None => {
            return Err(AppError::BadRequest(
                "source_session_uuid is required".into(),
            ))
        }
    }
    McpSettings::read()?;
    let (worktree_mode, reuse_branch, base_branch) = worktree_settings(&request.branch);
    // Everything that can refuse locally does, before any network fetch.
    preflight_spawn_worktree(&project, worktree_mode)?;
    let runtime = resolve_spawn_runtime(state, None, &project, runtime_request(&request)).await?;
    let permissions = permissions(state, &runtime, &request).await?;
    prepare_branch(state, &project, &request.branch).await?;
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
    let placement = reserve_placement(
        state,
        &project,
        created.id,
        worktree_mode,
        reuse_branch,
        true,
    )
    .await?;
    let session_id = insert_spawned_session(state, created.id, &runtime, &permissions).await?;
    let session_uuid = session_uuid(&state.write_pool, session_id).await?;
    let feature_uuid = feature_uuid(&state.write_pool, created.id).await?;
    keep_placement(state, created.id, request.placement.as_ref()).await?;
    let first = if request.is_launch() {
        FirstPrompt::Launch(launch_prompt(&request, brief))
    } else {
        FirstPrompt::Brief(persist_brief(state, created.id, session_id, &brief).await?)
    };
    state
        .feature_events_tx
        .emit(created.id, Some(project.id), FeatureEventAction::Created);
    audit(state, from_node, &request, &session_uuid).await?;
    let (dispatch_error, dispatch_pending) = dispatch(state, created.id, session_id, first).await;
    Ok(PeerSpawnResponse {
        feature_id: created.id,
        feature_uuid: Some(feature_uuid),
        session_id,
        session_uuid,
        project_id: project.id,
        project_name: project.name,
        branch: placement.branch,
        worktree_path: placement.worktree_path,
        dispatch_error,
        dispatch_pending,
    })
}

/// Bring the branch the conversation needs here: fetch a pushed one, or
/// switch the project's folder to the one picked in the composer.
async fn prepare_branch(
    state: &AppState,
    project: &TargetProject,
    branch: &PeerBranch,
) -> Result<(), AppError> {
    if let Some(fetched) = branch.fetched_branch() {
        pushed_branch::bring_here(Path::new(&project.path), fetched).await?;
    }
    if let PeerBranch::OnBranch { branch } = branch {
        checkout_project_branch(state, project.id, branch).await?;
    }
    Ok(())
}

/// Why Auto chose this machine, kept on the conversation.
async fn keep_placement(
    state: &AppState,
    feature_id: i64,
    placement: Option<&PlacementSummary>,
) -> Result<(), AppError> {
    let Some(placement) = placement else {
        return Ok(());
    };
    let value = serde_json::to_string(placement).map_err(|e| AppError::internal(e.to_string()))?;
    set_feature_setting(
        &state.write_pool,
        feature_id,
        PLACEMENT_SETTING_KEY,
        &normalize_summary(&value)?,
    )
    .await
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

/// `(worktree_mode, reuse_branch, base_branch)` as `features` stores them.
fn worktree_settings(branch: &PeerBranch) -> (&'static str, Option<String>, Option<String>) {
    match branch {
        PeerBranch::PushedBranch { branch } => ("reuse", Some(branch.clone()), None),
        PeerBranch::NewWorktree { base } => ("new", None, base.clone()),
        // The prompt forks the branch in the project's folder.
        PeerBranch::ProjectBranch { .. } | PeerBranch::OnBranch { .. } | PeerBranch::None => {
            ("skip", None, None)
        }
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

async fn persist_brief(
    state: &AppState,
    feature_id: i64,
    session_id: i64,
    brief: &str,
) -> Result<PersistedUserMessage, AppError> {
    let mut tx = state.write_pool.begin().await?;
    let message = persist_user_message(
        &mut tx,
        NewUserMessage {
            session_id,
            content: brief,
            message_uuid: uuid::Uuid::new_v4(),
            delivery_state: None,
        },
    )
    .await?;
    tx.commit().await?;
    publish_user_message(
        &state.ws_feature_senders,
        None,
        feature_id,
        &message,
        None,
        false,
    )
    .await
    .map_err(|error| AppError::internal(error.to_string()))?;
    Ok(message)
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

/// The conversation's first prompt: a handed-over session's brief, already
/// persisted, or a queued launch's message, persisted by the prompt path.
enum FirstPrompt {
    Brief(PersistedUserMessage),
    Launch(LaunchPrompt),
}

/// Deliver the first prompt in the background; report its outcome when it
/// settles within [`DISPATCH_WAIT`], else that it is still running. A failure
/// stays recorded on the message here either way.
async fn dispatch(
    state: &AppState,
    feature_id: i64,
    session_id: i64,
    first: FirstPrompt,
) -> (Option<String>, bool) {
    let state = state.clone();
    let task = match first {
        FirstPrompt::Brief(message) => {
            let identity = match uuid::Uuid::parse_str(&message.message_uuid) {
                Ok(identity) => identity,
                Err(error) => return (Some(format!("invalid message UUID: {error}")), false),
            };
            tokio::spawn(async move {
                dispatch_generated_prompt(
                    &state,
                    feature_id,
                    session_id,
                    &message.content,
                    identity,
                )
                .await
            })
        }
        FirstPrompt::Launch(launch) => tokio::spawn(async move {
            dispatch_launch_prompt(&state, feature_id, session_id, launch)
                .await
                .map(|outcome| outcome.delivery_confirmed())
        }),
    };
    match tokio::time::timeout(DISPATCH_WAIT, task).await {
        Ok(Ok(Ok(()))) => (None, false),
        Ok(Ok(Err(error))) => (Some(error.to_string()), false),
        Ok(Err(error)) => (Some(format!("delivery task failed: {error}")), false),
        Err(_) => (None, true),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_peer_branch_maps_to_a_feature_worktree_mode() {
        let pushed = PeerBranch::PushedBranch {
            branch: "feat/x".into(),
        };
        assert_eq!(
            worktree_settings(&pushed),
            ("reuse", Some("feat/x".into()), None)
        );
        let new = PeerBranch::NewWorktree {
            base: Some("feat/x".into()),
        };
        assert_eq!(
            worktree_settings(&new),
            ("new", None, Some("feat/x".into()))
        );
        assert_eq!(worktree_settings(&PeerBranch::None), ("skip", None, None));
        let head = PeerBranch::NewWorktree { base: None };
        assert_eq!(worktree_settings(&head), ("new", None, None));
        let project = PeerBranch::ProjectBranch { base: None };
        assert_eq!(worktree_settings(&project), ("skip", None, None));
    }
}
