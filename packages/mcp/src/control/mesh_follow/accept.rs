//! What the machine following a conversation asks of the one running it:
//! deliver a message to it (`POST /api/mesh/sessions/{session_uuid}/messages`)
//! and answer one of its gates (`…/gates/respond`), both `sessions.spawn`.

use axum::http::StatusCode;

use super::peer_dispatch::{self, dispatch_peer_prompt};
use super::peer_waits::{self, Waiter};
use crate::control::gate_answer::answer_gate;
use crate::control::gate_policy::GateDecision;
use crate::error::AppError;
use crate::shared::cross_machine_id::{require_canonical_uuid, session_by_uuid};
use crate::state::McpControlContext;
use cadencr_conversations::sessions::user_messages::{
    persist_user_message, NewUserMessage, PersistedUserMessage,
};
use cadencr_conversations::ws_session::runtime::prompt::publish_user_message;
use cadencr_mesh::follow_wire::{PeerGateAnswer, PeerMessageRequest, PeerMessageResponse};
use cadencr_mesh::remote::repo as remote_repo;

/// Whether `from_node` spawned `feature_id` on this machine.
pub(super) async fn spawned_by_node(
    pool: &sqlx::SqlitePool,
    from_node: &str,
    feature_id: i64,
) -> Result<bool, AppError> {
    Ok(sqlx::query_scalar(
        "SELECT EXISTS (
             SELECT 1 FROM mesh_spawn_requests
             WHERE from_node_id = ?1 AND feature_id = ?2
         )",
    )
    .bind(from_node)
    .bind(feature_id)
    .fetch_one(pool)
    .await?)
}

/// The message, its hand-over and the caller's wait are recorded together:
/// sent again (its answer lost, or the service stopped before handing it
/// over), it is handed over if it never was and reports what became of it
/// otherwise.
pub(crate) async fn accept_peer_message(
    state: &McpControlContext,
    from_node: &str,
    session_uuid: &str,
    request: PeerMessageRequest,
) -> Result<PeerMessageResponse, AppError> {
    let (session_id, feature_id) = session_by_uuid(&state.read_pool, session_uuid).await?;
    if let Some(source_origin) = request.source_origin_identity.as_deref() {
        let target_origin: Option<String> = sqlx::query_scalar(
            "SELECT p.origin_identity
             FROM features f JOIN projects p ON p.id = f.project_id
             WHERE f.id = ?",
        )
        .bind(feature_id)
        .fetch_optional(&state.read_pool)
        .await?
        .flatten();
        if target_origin.as_deref() != Some(source_origin) {
            return Err(AppError::BadRequest(
                "target session does not belong to current project".into(),
            ));
        }
    }
    let message = request.message.trim();
    if message.is_empty() {
        return Err(AppError::BadRequest("message is required".into()));
    }
    require_canonical_uuid(&request.source_session_uuid, "source_session_uuid")?;
    let message_uuid = uuid::Uuid::parse_str(&request.message_uuid)
        .map_err(|_| AppError::BadRequest("message_uuid must be a UUID".into()))?;
    let waiter = Waiter {
        node_id: from_node,
        source_session_uuid: &request.source_session_uuid,
    };
    let peer_prompt = PeerPrompt {
        session_id,
        content: message,
        message_uuid,
        waiter: request.await_reply.then_some(waiter),
        deliver_reply: request.deliver_reply,
    };
    let (persisted, reply_wait_id) = peer_prompt.record(state).await?;
    if persisted.inserted {
        publish(state, feature_id, &persisted).await?;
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
    }
    let (dispatch_error, dispatch_pending) =
        dispatch_peer_prompt(state, feature_id, session_id, persisted, reply_wait_id).await;
    Ok(PeerMessageResponse {
        session_uuid: session_uuid.to_string(),
        message_uuid: message_uuid.to_string(),
        reply_wait_id,
        dispatch_error,
        dispatch_pending,
    })
}

pub(crate) async fn accept_peer_gate_answer(
    state: &McpControlContext,
    from_node: &str,
    session_uuid: &str,
    answer: PeerGateAnswer,
) -> Result<serde_json::Value, AppError> {
    let (session_id, feature_id) = session_by_uuid(&state.read_pool, session_uuid).await?;
    if !spawned_by_node(&state.read_pool, from_node, feature_id).await? {
        return Err(AppError::coded(
            StatusCode::FORBIDDEN,
            "MESH_GATE_NOT_AUTHORIZED",
            "only the machine that spawned this session may answer its gates",
        ));
    }
    let decision: GateDecision = serde_json::from_value(answer.decision)
        .map_err(|error| AppError::BadRequest(format!("invalid decision: {error}")))?;
    let warnings = answer_gate(state, session_id, &answer.request_id, &decision).await?;
    state.mesh.node.net().follow.bump(session_id);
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
/// message with its hand-over still to do, and the wait of `waiter` for its
/// turn, in one transaction (a stop leaves both or neither: startup hands
/// over a prompt recorded with its wait); then show it to every viewer.
/// Returns the message and its wait.
pub(crate) async fn persist_peer_prompt(
    state: &McpControlContext,
    feature_id: i64,
    session_id: i64,
    content: &str,
    message_uuid: uuid::Uuid,
    waiter: Option<Waiter<'_>>,
) -> Result<(PersistedUserMessage, Option<i64>), AppError> {
    let peer_prompt = PeerPrompt {
        session_id,
        content,
        message_uuid,
        waiter,
        deliver_reply: true,
    };
    let (message, wait) = peer_prompt.record(state).await?;
    if message.inserted {
        publish(state, feature_id, &message).await?;
    }
    Ok((message, wait))
}

/// A prompt another machine sent, and the wait it asks for.
struct PeerPrompt<'a> {
    session_id: i64,
    content: &'a str,
    message_uuid: uuid::Uuid,
    waiter: Option<Waiter<'a>>,
    /// Whether the wait's end goes back as a reply ([`peer_waits::arm_in`]).
    deliver_reply: bool,
}

impl PeerPrompt<'_> {
    /// The message, its hand-over to do (when new) and the wait, in one
    /// transaction; the existing ones when it was recorded already.
    async fn record(
        &self,
        state: &McpControlContext,
    ) -> Result<(PersistedUserMessage, Option<i64>), AppError> {
        let mut tx = state.write_pool.begin().await?;
        let message = persist_user_message(
            &mut tx,
            NewUserMessage {
                session_id: self.session_id,
                content: self.content,
                message_uuid: self.message_uuid,
                delivery_state: None,
            },
        )
        .await?;
        if message.inserted {
            peer_dispatch::record_intent(&mut tx, message.id).await?;
        }
        let wait = match self.waiter {
            Some(waiter) => {
                let wait = peer_waits::Armed {
                    session_id: self.session_id,
                    request_message_id: message.id,
                    deliver_reply: self.deliver_reply,
                };
                Some(peer_waits::arm_in(&mut tx, waiter, wait).await?)
            }
            None => None,
        };
        tx.commit().await?;
        Ok((message, wait))
    }
}

async fn publish(
    state: &McpControlContext,
    feature_id: i64,
    message: &PersistedUserMessage,
) -> Result<(), AppError> {
    publish_user_message(
        &state.conversations.ws_feature_senders,
        None,
        feature_id,
        message,
        None,
        false,
    )
    .await
    .map_err(|error| AppError::internal(error.to_string()))
}
