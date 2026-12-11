//! `project_read_session` with `node` + `session_uuid`: read a conversation
//! by its cross-machine id on another machine of the mesh (through its
//! `POST /api/mesh/sessions/{session_uuid}/read`, `sessions.read`). This
//! machine's own conversations are read with `session_id`, under the
//! project scope of the tool.

use axum::http::StatusCode;
use axum::{extract::State, Json};
use serde::Deserialize;
use serde_json::json;

use super::scope::resolve_session_scope;
use crate::app_state::AppState;
use crate::domain::mcp::context::McpContext;
use crate::domain::mesh::peer_api::PeerApi;
use crate::domain::mesh::session_routes::read_path;
use crate::domain::mesh::MeshPools;
use crate::error::AppError;
use crate::shared::cross_machine_id::require_canonical_uuid;

#[derive(Debug, Deserialize)]
pub(super) struct ReadPeerSessionRequest {
    source_session_id: i64,
    node: String,
    session_uuid: String,
    /// The tool's other arguments (cursor, filters, query), as the agent sent them.
    #[serde(default)]
    args: serde_json::Value,
}

pub(super) async fn read_peer_session_handler(
    State(state): State<AppState>,
    Json(body): Json<ReadPeerSessionRequest>,
) -> Result<Json<serde_json::Value>, AppError> {
    resolve_session_scope(&state.write_pool, body.source_session_id).await?;
    let args = match body.args {
        serde_json::Value::Null => json!({}),
        args => args,
    };
    require_canonical_uuid(&body.session_uuid, "session_uuid")?;
    let self_id = state.mesh.self_id(&MeshPools::from(&state)).await?;
    if body.node == self_id {
        return Err(AppError::coded(
            StatusCode::BAD_REQUEST,
            "MESH_NODE_IS_SELF",
            "`node` names this machine: read its conversations with `session_id` instead",
        ));
    }
    let peer = PeerApi::connect(&state, &body.node).await?;
    let mut answer: serde_json::Value = peer
        .post(&read_path(&body.session_uuid), &args, None)
        .await?;
    let machine = json!({ "id": peer.id(), "name": peer.name(), "is_self": false });
    answer["machine"] = machine;
    Ok(Json(answer))
}

/// The conversation `session_uuid` of this machine, read as
/// `project_read_session` reads it (`args` without `session_id`).
pub(crate) async fn read_session_by_uuid(
    state: &AppState,
    session_uuid: &str,
    mut args: serde_json::Value,
) -> Result<serde_json::Value, AppError> {
    require_canonical_uuid(session_uuid, "session_uuid")?;
    let row: Option<(i64, i64)> =
        sqlx::query_as("SELECT id, feature_id FROM agent_sessions WHERE uuid = ?")
            .bind(session_uuid)
            .fetch_optional(&state.read_pool)
            .await?;
    let (session_id, feature_id) = row.ok_or_else(|| {
        AppError::coded(
            StatusCode::NOT_FOUND,
            "SESSION_NOT_FOUND",
            format!("No conversation on this machine has uuid {session_uuid}"),
        )
    })?;
    if !args.is_object() {
        return Err(AppError::BadRequest("arguments must be an object".into()));
    }
    args["session_id"] = json!(session_id);
    // Read as from inside that conversation's own project.
    let ctx = McpContext::builder()
        .read_pool(state.read_pool.clone())
        .feature_id(feature_id)
        .build();
    let mut answer = crate::domain::mcp::tools::project::read_session(&ctx, &args)
        .await
        .map_err(AppError::BadRequest)?;
    answer["session"]["uuid"] = json!(session_uuid);
    Ok(answer)
}
