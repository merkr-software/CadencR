//! `project_spawn_session` with `node` naming another machine: find (or
//! clone) the project there, hand it the brief on the pushed branch, and
//! record the link here. Nothing local travels: the agent pushed the branch
//! first, and the other machine fetches it.

use std::time::Duration;

use axum::http::StatusCode;
use serde::Serialize;

use super::audit::{elapsed_ms, record_tool_audit, result_size_bytes, ToolAudit};
use super::mesh_follow::{self, FollowWants};
use super::peer_project::{find_or_clone, PeerProject};
use super::remote_links::{self, RemoteTarget};
use super::scope::SessionScope;
use super::spawn_follow::SpawnFollowResponse;
use super::spawn_permissions::INHERIT;
use super::spawn_resolve::{branch_worktree_settings, SpawnBranch, TargetProject};
use super::spawn_session::{SpawnSessionRequest, SpawnSessionResponse};
use super::trimmed_optional;
use crate::app_state::AppState;
use crate::domain::mesh::peer_api::PeerApi;
use crate::domain::mesh::session_routes::SPAWN_PATH;
use crate::domain::mesh::session_wire::{PeerBranch, PeerSpawnRequest, PeerSpawnResponse};
use crate::error::AppError;
use crate::shared::cross_machine_id::session_uuid;

/// A session started here, or on another machine of the mesh.
#[derive(Debug, Serialize)]
#[serde(untagged)]
pub(super) enum SpawnOutcome {
    Here(SpawnSessionResponse),
    Peer(PeerSpawnOutcome),
}

impl SpawnOutcome {
    /// The session of a spawn that named no other machine.
    pub(super) fn into_local(self) -> Result<SpawnSessionResponse, AppError> {
        match self {
            Self::Here(response) => Ok(response),
            Self::Peer(_) => Err(AppError::internal(
                "a local spawn started on another machine",
            )),
        }
    }
}

/// The other machine `node` names, or `None` to spawn here (omitted, or
/// this machine's own id).
pub(super) async fn peer_node(
    state: &AppState,
    node: Option<&str>,
) -> Result<Option<String>, AppError> {
    let Some(node) = trimmed_optional(node) else {
        return Ok(None);
    };
    let pools = crate::domain::mesh::MeshPools::from(state);
    Ok((node != state.mesh.self_id(&pools).await?).then_some(node))
}

/// The other machine fetches the branch and may set up a worktree before
/// it answers.
const SPAWN_TIMEOUT: Duration = Duration::from_secs(120);

/// What a session started on another machine is: its machine and its
/// cross-machine id, to read it with `project_read_session`.
#[derive(Debug, Serialize)]
pub(super) struct PeerSpawnOutcome {
    node_id: String,
    machine_name: String,
    session_uuid: String,
    /// The conversation's cross-machine id: the client opens it on that
    /// machine by this uuid.
    conversation_uuid: Option<String>,
    /// Ids on that machine; they mean nothing here.
    remote_feature_id: i64,
    remote_session_id: i64,
    project: PeerProject,
    branch: Option<String>,
    #[serde(rename = "worktreePath")]
    worktree_path: Option<String>,
    #[serde(rename = "dispatchError", skip_serializing_if = "Option::is_none")]
    dispatch_error: Option<String>,
    #[serde(rename = "dispatchPending")]
    dispatch_pending: bool,
    link_id: i64,
    followed: bool,
    follow: SpawnFollowResponse,
    note: &'static str,
}

const FOLLOWED: &str = "This session runs on another machine and is followed like a local \
     child: its gates arrive as <cadencr-gate from-node=… from-session-uuid=…> (answer with \
     project_respond_gate { node, session_uuid, request_id, decision }) and its turn end as \
     <cadencr-reply>. Do not poll it.";
const NOT_FOLLOWED: &str = "This session is not followed: its gates and its reply do not come \
     back here. Read it with project_read_session { node, session_uuid } before reporting on it.";
const UNFOLLOWABLE: &str = "That machine runs an older CadencR that cannot be followed: its \
     gates and its reply do not come back here. Read the session with project_read_session \
     { node, session_uuid } before reporting on it.";

pub(super) async fn spawn_on_peer(
    state: &AppState,
    source: &SessionScope,
    local_project: &TargetProject,
    body: &SpawnSessionRequest,
    node: &str,
    started_at: std::time::Instant,
) -> Result<PeerSpawnOutcome, AppError> {
    let peer = PeerApi::connect(state, node).await?;
    let brief = trimmed_optional(body.initial_message.as_deref()).ok_or_else(|| {
        AppError::BadRequest("initial_message (the brief) is required on another machine".into())
    })?;
    refuse_what_stays_here(body)?;
    let branch = peer_branch(body.branch.as_ref())?;
    let source_session_uuid = session_uuid(&state.read_pool, source.session_id).await?;
    let project = find_or_clone(state, &peer, local_project).await?;
    let request = PeerSpawnRequest {
        project_id: project.id,
        title: trimmed_optional(body.title.as_deref()),
        initial_message: brief,
        branch,
        provider: trimmed_optional(body.provider.as_deref()),
        model: trimmed_optional(body.model.as_deref()),
        thinking_level: trimmed_optional(body.thinking_level.as_deref()),
        permission_mode: trimmed_optional(body.permission_mode.as_deref()),
        codex_permission_mode: trimmed_optional(body.codex_permission_mode.as_deref()),
        source_session_uuid: Some(source_session_uuid),
        idempotency_key: None,
        attachments: Vec::new(),
        placement: None,
        lookup: false,
    };
    let answer: PeerSpawnResponse = peer.post(SPAWN_PATH, &request, Some(SPAWN_TIMEOUT)).await?;
    let target = RemoteTarget {
        node_id: peer.id(),
        session_uuid: &answer.session_uuid,
    };
    let link_id = remote_links::insert(
        state,
        source,
        &target,
        "spawned",
        body.source_note.as_deref(),
    )
    .await?;
    // A machine that records no wait predates following.
    let followable = answer.reply_wait_id.is_some();
    let wants = FollowWants {
        gates: followable && body.follows_gates(),
        completion: followable && body.follows_completion(),
    };
    let followed = wants.gates || wants.completion;
    if followed {
        mesh_follow::begin(state, source, peer.id(), &answer.session_uuid, wants).await?;
    }
    let outcome = PeerSpawnOutcome {
        node_id: peer.id().to_string(),
        machine_name: peer.name().to_string(),
        session_uuid: answer.session_uuid,
        conversation_uuid: answer.feature_uuid,
        remote_feature_id: answer.feature_id,
        remote_session_id: answer.session_id,
        project,
        branch: answer.branch,
        worktree_path: answer.worktree_path,
        dispatch_error: answer.dispatch_error,
        dispatch_pending: answer.dispatch_pending,
        link_id,
        followed,
        note: match (followable, followed) {
            (false, _) => UNFOLLOWABLE,
            (true, true) => FOLLOWED,
            (true, false) => NOT_FOLLOWED,
        },
        follow: SpawnFollowResponse::followed(wants.gates, wants.completion),
    };
    audit_peer_spawn(state, source, local_project, &outcome, started_at).await?;
    Ok(outcome)
}

/// The success audit of a spawn on another machine. Its ids live there, so
/// the row names only this machine's project; the link names the session.
async fn audit_peer_spawn(
    state: &AppState,
    source: &SessionScope,
    local_project: &TargetProject,
    outcome: &PeerSpawnOutcome,
    started_at: std::time::Instant,
) -> Result<(), AppError> {
    record_tool_audit(
        &state.write_pool,
        ToolAudit {
            server_name: "cadencr-project",
            tool_name: "project_spawn_session",
            source_session_id: Some(source.session_id),
            source_feature_id: Some(source.feature_id),
            source_project_id: Some(source.project_id),
            target_session_id: None,
            target_feature_id: None,
            target_project_id: Some(local_project.id),
            status: if outcome.dispatch_error.is_some() {
                "error"
            } else {
                "ok"
            },
            result_size_bytes: result_size_bytes(outcome),
            latency_ms: elapsed_ms(started_at),
            error: outcome.dispatch_error.as_deref(),
        },
    )
    .await
}

/// Arguments that only mean something on this machine: refused rather than
/// dropped, so the agent knows what the other machine will not do.
fn refuse_what_stays_here(body: &SpawnSessionRequest) -> Result<(), AppError> {
    if body.follows_merge() {
        return Err(AppError::BadRequest(
            "follow.merge cannot cross machines: the other machine pushes its branch; merge it \
             here once its <cadencr-reply> arrives"
                .into(),
        ));
    }
    if trimmed_optional(body.profile.as_deref()).is_some() {
        return Err(AppError::BadRequest(
            "profile names a profile of this machine: leave it out on another machine".into(),
        ));
    }
    if trimmed_optional(body.permission_mode.as_deref()).as_deref() == Some(INHERIT) {
        return Err(AppError::coded(
            StatusCode::BAD_REQUEST,
            "MESH_PERMISSION_INHERIT",
            "permission_mode \"inherit\" cannot cross machines: name the mode",
        ));
    }
    Ok(())
}

/// Where the session works on the other machine. Its own worktree cannot
/// be this conversation's: it works on the pushed branch instead.
pub(super) fn peer_branch(branch: Option<&SpawnBranch>) -> Result<PeerBranch, AppError> {
    if let Some(branch) = branch.filter(|branch| branch.mode.as_deref() == Some("pushed_branch")) {
        let pushed = trimmed_optional(branch.reuse_branch.as_deref()).ok_or_else(|| {
            AppError::BadRequest("branch.reuse_branch is required for pushed_branch".into())
        })?;
        return Ok(PeerBranch::PushedBranch { branch: pushed });
    }
    // Every other mode reads as a local spawn reads it.
    let (mode, _, base) = branch_worktree_settings(branch)?;
    match mode.as_str() {
        "skip" => Ok(PeerBranch::None),
        "new" => base
            .map(|base| PeerBranch::NewWorktree { base: Some(base) })
            .ok_or_else(|| {
                AppError::BadRequest(
                    "branch.base is required for a new worktree on another machine: name the \
                 pushed branch to fork from"
                        .into(),
                )
            }),
        _ => Err(AppError::coded(
            StatusCode::BAD_REQUEST,
            "MESH_SAME_WORKTREE_IMPOSSIBLE",
            "Another machine cannot share this worktree: push the branch and use \
             { \"mode\": \"pushed_branch\", \"reuse_branch\": \"<branch>\" }",
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn branch(json: serde_json::Value) -> SpawnBranch {
        serde_json::from_value(json).unwrap()
    }

    fn request(extra: serde_json::Value) -> SpawnSessionRequest {
        let mut body = serde_json::json!({ "source_feature_id": 1, "source_session_id": 2 });
        if let (Some(body), Some(extra)) = (body.as_object_mut(), extra.as_object()) {
            body.extend(extra.clone());
        }
        serde_json::from_value(body).unwrap()
    }

    #[test]
    fn what_only_means_something_here_is_refused_on_another_machine() {
        assert!(refuse_what_stays_here(&request(serde_json::json!({}))).is_ok());
        // Gates and completion are followed across machines; a merge is not.
        for followed in [
            serde_json::json!({ "follow": { "gates": true } }),
            serde_json::json!({ "follow": { "completion": true } }),
            serde_json::json!({ "await_result": true }),
        ] {
            assert!(
                refuse_what_stays_here(&request(followed.clone())).is_ok(),
                "{followed}"
            );
        }
        for refused in [
            serde_json::json!({ "follow": { "merge": true } }),
            serde_json::json!({ "profile": "work" }),
        ] {
            let error = refuse_what_stays_here(&request(refused.clone())).unwrap_err();
            assert!(matches!(error, AppError::BadRequest(_)), "{refused}");
        }
        assert!(refuse_what_stays_here(&request(serde_json::json!({ "profile": "  " }))).is_ok());
        let inherit = request(serde_json::json!({ "permission_mode": "inherit" }));
        assert_eq!(
            refuse_what_stays_here(&inherit).unwrap_err().code(),
            "MESH_PERMISSION_INHERIT"
        );
    }

    #[test]
    fn the_same_worktree_becomes_an_error_and_the_pushed_branch_travels() {
        let pushed =
            branch(serde_json::json!({ "mode": "pushed_branch", "reuse_branch": "feat/x" }));
        assert_eq!(
            peer_branch(Some(&pushed)).unwrap(),
            PeerBranch::PushedBranch {
                branch: "feat/x".into()
            }
        );
        let same =
            branch(serde_json::json!({ "mode": "reuse_worktree", "reuse_branch": "feat/x" }));
        assert_eq!(
            peer_branch(Some(&same)).unwrap_err().code(),
            "MESH_SAME_WORKTREE_IMPOSSIBLE"
        );
        let new = branch(serde_json::json!({ "mode": "new_worktree", "base": "feat/x" }));
        assert!(matches!(
            peer_branch(Some(&new)).unwrap(),
            PeerBranch::NewWorktree { .. }
        ));
        // The local spawn's aliases read the same here.
        let alias = branch(serde_json::json!({ "mode": "new_project_branch", "base": "main" }));
        assert_eq!(
            peer_branch(Some(&alias)).unwrap(),
            PeerBranch::NewWorktree {
                base: Some("main".into())
            }
        );
        let baseless = branch(serde_json::json!({ "mode": "new" }));
        assert!(peer_branch(Some(&baseless)).is_err());
        assert_eq!(peer_branch(None).unwrap(), PeerBranch::None);
        let missing = branch(serde_json::json!({ "mode": "pushed_branch" }));
        assert!(peer_branch(Some(&missing)).is_err());
    }
}
