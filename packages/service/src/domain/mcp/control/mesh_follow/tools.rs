//! The project MCP tools with `node` + a session uuid: answer a gate of a
//! followed conversation on another machine, message one, read its status
//! and pending gates. The service calls that machine with its node token.

use axum::extract::State;
use axum::http::StatusCode;
use axum::Json;
use serde::Deserialize;
use serde_json::json;

use super::follower;
use super::follows::FollowWants;
use crate::domain::mcp::control::audit::{audit_outcome, elapsed_ms, record_tool_audit, ToolAudit};
use crate::domain::mcp::control::remote_links;
use crate::domain::mcp::control::scope::{resolve_session_scope, SessionScope};
use crate::domain::mcp::control::send_message_modes::{
    delivery_mode, reply_mode, DeliveryMode, ReplyMode,
};
use crate::domain::mcp::state::McpControlContext;
use crate::domain::mesh::follow_wire::{
    follow_path, gate_respond_path, messages_path, FollowRequest, FollowSnapshot, PeerGateAnswer,
    PeerMessageRequest, PeerMessageResponse,
};
use crate::domain::mesh::peer_api::PeerApi;
use crate::error::AppError;
use crate::shared::cross_machine_id::{require_canonical_uuid, session_uuid};

/// The other machine `node` names; this machine's own id is refused.
async fn connect<'a>(state: &'a McpControlContext, node: &str) -> Result<PeerApi<'a>, AppError> {
    if node == state.mesh.node.self_id(&state.mesh.pools()).await? {
        return Err(AppError::coded(
            StatusCode::BAD_REQUEST,
            "MESH_NODE_IS_SELF",
            "`node` names this machine: use `session_id` for its conversations",
        ));
    }
    PeerApi::connect(&state.mesh, node).await
}

#[derive(Debug, Deserialize)]
pub(crate) struct PeerGateRequest {
    source_session_id: i64,
    node: String,
    session_uuid: String,
    request_id: String,
    decision: serde_json::Value,
}

/// `project_respond_gate` with `node`: only a conversation that follows that
/// conversation, or spawned it there, may answer its gates.
pub(crate) async fn respond_peer_gate_handler(
    State(state): State<McpControlContext>,
    Json(body): Json<PeerGateRequest>,
) -> Result<Json<serde_json::Value>, AppError> {
    let started_at = std::time::Instant::now();
    let source = resolve_session_scope(&state.write_pool, body.source_session_id).await?;
    let result = respond(&state, &body).await;
    audit(&state, &source, "project_respond_gate", &result, started_at).await?;
    result.map(Json)
}

async fn respond(
    state: &McpControlContext,
    body: &PeerGateRequest,
) -> Result<serde_json::Value, AppError> {
    require_canonical_uuid(&body.session_uuid, "session_uuid")?;
    require_linked(
        state,
        body.source_session_id,
        &body.node,
        &body.session_uuid,
    )
    .await?;
    let peer = connect(state, &body.node).await?;
    let answer = PeerGateAnswer {
        request_id: body.request_id.clone(),
        decision: body.decision.clone(),
    };
    peer.post(&gate_respond_path(&body.session_uuid), &answer, None)
        .await
}

/// A relationship the other machine confirmed: a spawn's link, or a follow
/// begun when it accepted a spawn or a message from this conversation (whose
/// turn the sender then steers). A link the agent declared itself (`handoff`)
/// names any uuid and authorizes nothing.
async fn require_linked(
    state: &McpControlContext,
    source_session_id: i64,
    node: &str,
    session_uuid: &str,
) -> Result<(), AppError> {
    let linked: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM agent_session_remote_follows
                        WHERE source_session_id = ?1 AND node_id = ?2 AND session_uuid = ?3)
             OR EXISTS (SELECT 1 FROM agent_session_remote_links
                        WHERE source_session_id = ?1 AND target_node_id = ?2
                          AND target_session_uuid = ?3 AND link_type = ?4)",
    )
    .bind(source_session_id)
    .bind(node)
    .bind(session_uuid)
    .bind(remote_links::SPAWNED)
    .fetch_one(&state.read_pool)
    .await?;
    if linked {
        return Ok(());
    }
    Err(AppError::BadRequest(
        "only the conversation that spawned or follows that session may answer its gates".into(),
    ))
}

#[derive(Debug, Deserialize)]
pub(crate) struct PeerMessageToolRequest {
    source_session_id: i64,
    node: String,
    target_session_uuid: String,
    message: String,
    message_uuid: Option<String>,
    delivery: Option<String>,
    reply: Option<String>,
}

/// `project_send_session_message` with `node`: the message steers the turn
/// there, and this conversation follows that turn (its gates, and its end
/// with `reply: "on_turn_end"`).
pub(crate) async fn send_peer_message_handler(
    State(state): State<McpControlContext>,
    Json(body): Json<PeerMessageToolRequest>,
) -> Result<Json<serde_json::Value>, AppError> {
    let started_at = std::time::Instant::now();
    let source = resolve_session_scope(&state.write_pool, body.source_session_id).await?;
    let result = send(&state, &source, &body).await;
    audit(
        &state,
        &source,
        "project_send_session_message",
        &result,
        started_at,
    )
    .await?;
    result.map(Json)
}

async fn send(
    state: &McpControlContext,
    source: &SessionScope,
    body: &PeerMessageToolRequest,
) -> Result<serde_json::Value, AppError> {
    require_canonical_uuid(&body.target_session_uuid, "target_session_uuid")?;
    if !matches!(
        delivery_mode(body.delivery.as_deref()).map_err(AppError::BadRequest)?,
        DeliveryMode::SteerCurrentTurn
    ) {
        return Err(AppError::BadRequest(
            "on another machine a message steers the current turn: leave `delivery` out".into(),
        ));
    }
    let wants_reply = reply_mode(body.reply.as_deref())? == ReplyMode::OnTurnEnd;
    let peer = connect(state, &body.node).await?;
    let request = PeerMessageRequest {
        message: body.message.clone(),
        message_uuid: body
            .message_uuid
            .clone()
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string()),
        // Always: the wait keeps the turn followed until it ends, even when
        // only its gates come back here. Its end comes back only when asked:
        // an earlier message's `on_turn_end` does not ask it for this one.
        await_reply: true,
        deliver_reply: wants_reply,
        source_session_uuid: session_uuid(&state.read_pool, source.session_id).await?,
    };
    let path = messages_path(&body.target_session_uuid);
    let answer: PeerMessageResponse = peer.post(&path, &request, None).await?;
    // A machine without waits cannot report the turn's end.
    let followed = answer.reply_wait_id.is_some();
    if followed {
        let wants = FollowWants {
            gates: true,
            completion: wants_reply,
        };
        follower::begin(state, source, peer.id(), &body.target_session_uuid, wants).await?;
    }
    Ok(json!({
        "node_id": peer.id(),
        "machine_name": peer.name(),
        "session_uuid": answer.session_uuid,
        "message_uuid": answer.message_uuid,
        "reply": if followed && wants_reply { "on_turn_end" } else { "none" },
        "dispatchError": answer.dispatch_error,
        "dispatchPending": answer.dispatch_pending,
    }))
}

#[derive(Debug, Deserialize)]
pub(crate) struct PeerStatusRequest {
    source_session_id: i64,
    node: String,
    session_uuid: String,
}

/// `project_get_session_status` and `project_list_pending_gates` with
/// `node`: the conversation's state and pending gates there, read now.
pub(crate) async fn peer_session_status_handler(
    State(state): State<McpControlContext>,
    Json(body): Json<PeerStatusRequest>,
) -> Result<Json<serde_json::Value>, AppError> {
    resolve_session_scope(&state.write_pool, body.source_session_id).await?;
    require_canonical_uuid(&body.session_uuid, "session_uuid")?;
    let peer = connect(&state, &body.node).await?;
    // Turn ends are delivered by the follow loop, not read here.
    let request = FollowRequest {
        replies_after: i64::MAX,
        source_session_uuid: session_uuid(&state.read_pool, body.source_session_id).await?,
        ..FollowRequest::default()
    };
    let snapshot: FollowSnapshot = peer
        .post(&follow_path(&body.session_uuid), &request, None)
        .await?;
    Ok(Json(json!({
        "node_id": peer.id(),
        "machine_name": peer.name(),
        "session_uuid": snapshot.session_uuid,
        "conversation_uuid": snapshot.conversation_uuid,
        "title": snapshot.title,
        "state": snapshot.state,
        "archived": snapshot.archived,
        "gates": snapshot.gates,
        "polling_guidance": "Recovery snapshot only. Followed gates and awaited replies are delivered automatically; do not poll status.",
    })))
}

async fn audit(
    state: &McpControlContext,
    source: &SessionScope,
    tool_name: &'static str,
    result: &Result<serde_json::Value, AppError>,
    started_at: std::time::Instant,
) -> Result<(), AppError> {
    let (status, error, size) = audit_outcome(result);
    record_tool_audit(
        &state.write_pool,
        ToolAudit {
            server_name: "cadencr-project",
            tool_name,
            source_session_id: Some(source.session_id),
            source_feature_id: Some(source.feature_id),
            source_project_id: Some(source.project_id),
            target_session_id: None,
            target_feature_id: None,
            target_project_id: None,
            status,
            result_size_bytes: size,
            latency_ms: elapsed_ms(started_at),
            error: error.as_deref(),
        },
    )
    .await
}
