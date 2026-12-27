//! Conversations another machine of the mesh hands to this one, or reads
//! here. Remote listener only, node token required (`scopes::NODE_ROUTES`):
//! `sessions.spawn` to hand a conversation over, message it or answer its
//! gates; `sessions.read` to read or follow one.

use axum::extract::{DefaultBodyLimit, Path, State};
use axum::routing::post;
use axum::{Extension, Json, Router};

use super::mesh_follow::{accept_peer_gate_answer, accept_peer_message, follow_session};
use super::peer_read::read_session_by_uuid;
use super::peer_spawn::accept_peer_spawn;
use crate::domain::mcp::state::McpControlContext;
use crate::domain::mesh::follow_wire::{
    FollowRequest, FollowSnapshot, PeerGateAnswer, PeerMessageRequest, PeerMessageResponse,
};
use crate::domain::mesh::launch_queue::routes::MAX_LAUNCH_BODY_BYTES;
use crate::domain::mesh::node_tokens::NodeAuth;
use crate::domain::mesh::remote_routes::require;
use crate::domain::mesh::scopes::NodeScope;
use crate::domain::mesh::session_wire::{PeerSpawnRequest, PeerSpawnResponse, SPAWN_PATH};
use crate::error::AppError;

pub fn router() -> Router<McpControlContext> {
    Router::new()
        // A queued launch's first prompt may carry screenshots and files.
        .route(
            SPAWN_PATH,
            post(spawn).layer(DefaultBodyLimit::max(MAX_LAUNCH_BODY_BYTES)),
        )
        .route("/api/mesh/sessions/{session_uuid}/read", post(read))
        .route("/api/mesh/sessions/{session_uuid}/follow", post(follow))
        .route("/api/mesh/sessions/{session_uuid}/messages", post(message))
        .route(
            "/api/mesh/sessions/{session_uuid}/gates/respond",
            post(respond_gate),
        )
}

/// The conversation's state, pending gates and the caller's turn ends; a
/// long poll (`mesh_follow`).
async fn follow(
    State(state): State<McpControlContext>,
    auth: Option<Extension<NodeAuth>>,
    Path(session_uuid): Path<String>,
    Json(request): Json<FollowRequest>,
) -> Result<Json<FollowSnapshot>, AppError> {
    let auth = require(auth, NodeScope::SessionsRead)?;
    Ok(Json(
        follow_session(&state, &auth.node_id, &session_uuid, request).await?,
    ))
}

async fn message(
    State(state): State<McpControlContext>,
    auth: Option<Extension<NodeAuth>>,
    Path(session_uuid): Path<String>,
    Json(request): Json<PeerMessageRequest>,
) -> Result<Json<PeerMessageResponse>, AppError> {
    let auth = require(auth, NodeScope::SessionsSpawn)?;
    Ok(Json(
        accept_peer_message(&state, &auth.node_id, &session_uuid, request).await?,
    ))
}

async fn respond_gate(
    State(state): State<McpControlContext>,
    auth: Option<Extension<NodeAuth>>,
    Path(session_uuid): Path<String>,
    Json(answer): Json<PeerGateAnswer>,
) -> Result<Json<serde_json::Value>, AppError> {
    let auth = require(auth, NodeScope::SessionsSpawn)?;
    Ok(Json(
        accept_peer_gate_answer(&state, &auth.node_id, &session_uuid, answer).await?,
    ))
}

async fn spawn(
    State(state): State<McpControlContext>,
    auth: Option<Extension<NodeAuth>>,
    Json(request): Json<PeerSpawnRequest>,
) -> Result<Json<PeerSpawnResponse>, AppError> {
    let auth = require(auth, NodeScope::SessionsSpawn)?;
    Ok(Json(
        accept_peer_spawn(&state, &auth.node_id, request).await?,
    ))
}

/// `project_read_session`'s arguments (`session_id` aside), answered as that
/// tool answers them here.
async fn read(
    State(state): State<McpControlContext>,
    auth: Option<Extension<NodeAuth>>,
    Path(session_uuid): Path<String>,
    Json(args): Json<serde_json::Value>,
) -> Result<Json<serde_json::Value>, AppError> {
    require(auth, NodeScope::SessionsRead)?;
    Ok(Json(
        read_session_by_uuid(&state, &session_uuid, args).await?,
    ))
}
