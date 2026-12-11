//! What the machine following a conversation asks of the one running it:
//! deliver a message to it (`POST /api/mesh/sessions/{session_uuid}/messages`)
//! and answer one of its gates (`…/gates/respond`), both `sessions.spawn`.

use std::time::Duration;

use super::peer_waits::{self, Waiter};
use crate::app_state::AppState;
use crate::domain::mcp::control::gate_answer::answer_gate;
use crate::domain::mcp::control::gate_policy::GateDecision;
use crate::domain::mcp::control::generated_message::dispatch_generated_prompt;
use crate::domain::mesh::follow_wire::{PeerGateAnswer, PeerMessageRequest, PeerMessageResponse};
use crate::domain::remote::repo as remote_repo;
use crate::domain::sessions::user_messages::{
    persist_user_message, NewUserMessage, PersistedUserMessage,
};
use crate::domain::ws_session::runtime::prompt::publish_user_message;
use crate::error::AppError;
use crate::shared::cross_machine_id::{require_canonical_uuid, session_by_uuid};

/// How long an answer waits for the prompt's delivery (agent start) before
/// reporting it still running.
const DISPATCH_WAIT: Duration = Duration::from_secs(10);

pub(crate) async fn accept_peer_message(
    state: &AppState,
    from_node: &str,
    session_uuid: &str,
    request: PeerMessageRequest,
) -> Result<PeerMessageResponse, AppError> {
    let (session_id, feature_id) = session_by_uuid(&state.read_pool, session_uuid).await?;
    let message = request.message.trim();
    if message.is_empty() {
        return Err(AppError::BadRequest("message is required".into()));
    }
    require_canonical_uuid(&request.source_session_uuid, "source_session_uuid")?;
    let message_uuid = uuid::Uuid::parse_str(&request.message_uuid)
        .map_err(|_| AppError::BadRequest("message_uuid must be a UUID".into()))?;
    let persisted =
        persist_peer_prompt(state, feature_id, session_id, message, message_uuid).await?;
    let waiter = Waiter {
        node_id: from_node,
        source_session_uuid: &request.source_session_uuid,
    };
    let reply_wait_id = if request.await_reply {
        Some(wait_for(state, waiter, session_id, persisted.id).await?)
    } else {
        None
    };
    let (dispatch_error, dispatch_pending) = if persisted.inserted {
        let detail = format!(
            "message to session {session_uuid} from {from_node} (session {})",
            request.source_session_uuid
        );
        remote_repo::record_audit(
            &state.write_pool,
            "mesh_session_messaged",
            None,
            Some(&detail),
        )
        .await?;
        dispatch_peer_prompt(state, feature_id, session_id, persisted, reply_wait_id).await
    } else {
        // Sent again after a lost answer: delivered the first time.
        (None, false)
    };
    Ok(PeerMessageResponse {
        session_uuid: session_uuid.to_string(),
        message_uuid: message_uuid.to_string(),
        reply_wait_id,
        dispatch_error,
        dispatch_pending,
    })
}

/// The wait of `from_node` on that message: the one recorded the first
/// time when the message is sent again.
async fn wait_for(
    state: &AppState,
    waiter: Waiter<'_>,
    session_id: i64,
    message_id: i64,
) -> Result<i64, AppError> {
    let existing: Option<i64> = sqlx::query_scalar(
        "SELECT id FROM mesh_peer_reply_waits
         WHERE node_id = ? AND session_id = ? AND request_message_id = ?",
    )
    .bind(waiter.node_id)
    .bind(session_id)
    .bind(message_id)
    .fetch_optional(&state.write_pool)
    .await?;
    match existing {
        Some(id) => Ok(id),
        None => peer_waits::arm(&state.write_pool, waiter, session_id, message_id).await,
    }
}

pub(crate) async fn accept_peer_gate_answer(
    state: &AppState,
    from_node: &str,
    session_uuid: &str,
    answer: PeerGateAnswer,
) -> Result<serde_json::Value, AppError> {
    let (session_id, _) = session_by_uuid(&state.read_pool, session_uuid).await?;
    let decision: GateDecision = serde_json::from_value(answer.decision)
        .map_err(|error| AppError::BadRequest(format!("invalid decision: {error}")))?;
    let warnings = answer_gate(state, session_id, &answer.request_id, &decision).await?;
    state.mesh.net().follow.bump(session_id);
    let detail = format!(
        "gate {} of session {session_uuid} answered by {from_node}",
        answer.request_id
    );
    remote_repo::record_audit(&state.write_pool, "mesh_gate_answered", None, Some(&detail)).await?;
    let mut body = serde_json::json!({ "resolved": true, "requestId": answer.request_id });
    if !warnings.is_empty() {
        body["warnings"] = serde_json::json!(warnings);
    }
    Ok(body)
}

/// Record a prompt another machine sent, as the conversation's own user
/// message, and show it to every viewer.
pub(crate) async fn persist_peer_prompt(
    state: &AppState,
    feature_id: i64,
    session_id: i64,
    content: &str,
    message_uuid: uuid::Uuid,
) -> Result<PersistedUserMessage, AppError> {
    let mut tx = state.write_pool.begin().await?;
    let message = persist_user_message(
        &mut tx,
        NewUserMessage {
            session_id,
            content,
            message_uuid,
            delivery_state: None,
        },
    )
    .await?;
    tx.commit().await?;
    if message.inserted {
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
    }
    Ok(message)
}

/// Deliver a prompt another machine sent in the background; report its
/// outcome when it settles within [`DISPATCH_WAIT`], else that it is still
/// running. A failure ends `reply_wait` as failed, so the machine waiting
/// for that turn hears of it either way.
pub(crate) async fn dispatch_peer_prompt(
    state: &AppState,
    feature_id: i64,
    session_id: i64,
    message: PersistedUserMessage,
    reply_wait: Option<i64>,
) -> (Option<String>, bool) {
    let identity = match uuid::Uuid::parse_str(&message.message_uuid) {
        Ok(identity) => identity,
        Err(error) => return (Some(format!("invalid message UUID: {error}")), false),
    };
    let state = state.clone();
    let task = tokio::spawn(async move {
        let result =
            dispatch_generated_prompt(&state, feature_id, session_id, &message.content, identity)
                .await;
        if let (Err(error), Some(wait)) = (&result, reply_wait) {
            let reason = format!("The prompt could not be delivered: {error}");
            if let Err(cause) = peer_waits::fail(&state, session_id, wait, &reason).await {
                tracing::error!(session_id, wait, error = %cause, "failed to end a peer reply wait");
            }
        }
        result
    });
    match tokio::time::timeout(DISPATCH_WAIT, task).await {
        Ok(Ok(Ok(()))) => (None, false),
        Ok(Ok(Err(error))) => (Some(error.to_string()), false),
        Ok(Err(error)) => (Some(format!("delivery task failed: {error}")), false),
        Err(_) => (None, true),
    }
}
