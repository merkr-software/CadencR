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
use crate::control::audit::{audit_outcome, elapsed_ms, record_tool_audit, ToolAudit};
use crate::control::remote_links;
use crate::control::scope::{resolve_session_scope, SessionScope};
use crate::control::send_message::ensure_peer_send_budget;
use crate::control::send_message_modes::{delivery_mode, reply_mode, DeliveryMode, ReplyMode};
use crate::error::AppError;
use crate::shared::cross_machine_id::{require_canonical_uuid, session_uuid};
use crate::state::McpControlContext;
use cadencr_mesh::follow_wire::{
    follow_path, gate_respond_path, messages_path, FollowRequest, FollowSnapshot, PeerGateAnswer,
    PeerMessageRequest, PeerMessageResponse,
};
use cadencr_mesh::peer_api::PeerApi;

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

/// Whether `source_session_id` spawned `(node, session_uuid)` on that peer.
/// Only `project_spawn_session` writes a `spawned` remote link; messaging an
/// unrelated session or declaring a link via `link_sessions` never grants gate
/// authority.
async fn is_spawned_child(
    state: &McpControlContext,
    source_session_id: i64,
    node: &str,
    session_uuid: &str,
) -> Result<bool, AppError> {
    Ok(sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM agent_session_remote_links
                        WHERE source_session_id = ?1 AND target_node_id = ?2
                          AND target_session_uuid = ?3 AND link_type = ?4)",
    )
    .bind(source_session_id)
    .bind(node)
    .bind(session_uuid)
    .bind(remote_links::SPAWNED)
    .fetch_one(&state.read_pool)
    .await?)
}

/// Only the conversation that spawned that remote session may answer or
/// inspect its gates. A link the agent declared itself (`handoff`) or a
/// follow opened by messaging an unrelated session authorizes nothing.
async fn require_linked(
    state: &McpControlContext,
    source_session_id: i64,
    node: &str,
    session_uuid: &str,
) -> Result<(), AppError> {
    if is_spawned_child(state, source_session_id, node, session_uuid).await? {
        return Ok(());
    }
    Err(AppError::BadRequest(
        "only the conversation that spawned that session may answer its gates".into(),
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
/// there, and this conversation follows that turn's end with
/// `reply: "on_turn_end"` (and its gates only when it spawned that session).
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
    let spawned = is_spawned_child(
        state,
        source.session_id,
        peer.id(),
        &body.target_session_uuid,
    )
    .await?;
    ensure_peer_send_budget(state, source, spawned).await?;
    let source_origin_identity: Option<String> =
        sqlx::query_scalar("SELECT origin_identity FROM projects WHERE id = ?")
            .bind(source.project_id)
            .fetch_optional(&state.read_pool)
            .await?
            .flatten();
    if source_origin_identity.is_none() && !spawned {
        return Err(AppError::BadRequest(
            "current project has no remote origin identity to scope cross-machine messages".into(),
        ));
    }
    let request = PeerMessageRequest {
        message: body.message.clone(),
        message_uuid: body
            .message_uuid
            .clone()
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string()),
        // Keep the turn followed while it runs when this conversation spawned
        // it (gates) or asked for its turn end (`on_turn_end`).
        await_reply: spawned || wants_reply,
        deliver_reply: wants_reply,
        source_session_uuid: session_uuid(&state.read_pool, source.session_id).await?,
        source_origin_identity,
    };
    let path = messages_path(&body.target_session_uuid);
    let answer: PeerMessageResponse = peer.post(&path, &request, None).await?;
    // A machine without waits cannot report the turn's end.
    let followed = answer.reply_wait_id.is_some();
    if followed {
        let wants = FollowWants {
            gates: spawned,
            completion: wants_reply,
        };
        if wants.gates || wants.completion {
            follower::begin(state, source, peer.id(), &body.target_session_uuid, wants).await?;
        }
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
    #[serde(default)]
    require_linked: bool,
}

/// `project_get_session_status` and `project_list_pending_gates` with
/// `node`: the conversation's state and, when spawned by this conversation,
/// its pending gates.
pub(crate) async fn peer_session_status_handler(
    State(state): State<McpControlContext>,
    Json(body): Json<PeerStatusRequest>,
) -> Result<Json<serde_json::Value>, AppError> {
    resolve_session_scope(&state.write_pool, body.source_session_id).await?;
    require_canonical_uuid(&body.session_uuid, "session_uuid")?;
    let linked = is_spawned_child(
        &state,
        body.source_session_id,
        &body.node,
        &body.session_uuid,
    )
    .await?;
    if body.require_linked && !linked {
        return Err(AppError::BadRequest(
            "only the conversation that spawned that session may inspect its pending gates".into(),
        ));
    }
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
        "gates": if linked { snapshot.gates } else { Vec::new() },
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
