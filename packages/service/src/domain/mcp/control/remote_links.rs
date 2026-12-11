//! Links from a conversation here to one on another machine of the mesh
//! (`agent_session_remote_links`): recorded by a spawn there, and by
//! `project_link_sessions` with `node` + `target_session_uuid` for a handoff.
//! Every client is told the source conversation changed.

use axum::{extract::State, http::StatusCode, Json};
use serde::{Deserialize, Serialize};

use super::audit::{audit_outcome, elapsed_ms, record_tool_audit, ToolAudit};
use super::schedule_scope::require_conversation;
use super::scope::{resolve_session_scope, SessionScope};
use crate::app_state::AppState;
use crate::domain::feature_events::FeatureEventAction;
use crate::domain::mesh::directory;
use crate::error::AppError;
use crate::shared::cross_machine_id::require_canonical_uuid;

const LINK_TYPES: &[&str] = &["spawned", "handoff"];

/// A conversation on another machine, as a link names it.
#[derive(Debug, Clone, Copy)]
pub(super) struct RemoteTarget<'a> {
    pub(super) node_id: &'a str,
    pub(super) session_uuid: &'a str,
}

/// Record the link (once per type) and tell clients the source changed.
pub(super) async fn insert(
    state: &AppState,
    source: &SessionScope,
    target: &RemoteTarget<'_>,
    link_type: &str,
    note: Option<&str>,
) -> Result<i64, AppError> {
    let note = note.map(str::trim).filter(|note| !note.is_empty());
    let link_id: i64 = sqlx::query_scalar(
        "INSERT INTO agent_session_remote_links
             (source_session_id, target_node_id, target_session_uuid, link_type, note)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (source_session_id, target_node_id, target_session_uuid, link_type)
             DO UPDATE SET note = coalesce(excluded.note, note)
         RETURNING id",
    )
    .bind(source.session_id)
    .bind(target.node_id)
    .bind(target.session_uuid)
    .bind(link_type)
    .bind(note)
    .fetch_one(&state.write_pool)
    .await?;
    state.feature_events_tx.emit(
        source.feature_id,
        Some(source.project_id),
        FeatureEventAction::Updated,
    );
    Ok(link_id)
}

#[derive(Debug, Deserialize)]
pub(super) struct LinkRemoteRequest {
    source_feature_id: i64,
    source_session_id: i64,
    node: String,
    target_session_uuid: String,
    link_type: Option<String>,
    note: Option<String>,
}

#[derive(Debug, Serialize)]
pub(super) struct LinkRemoteResponse {
    link_id: i64,
    source_session_id: i64,
    node_id: String,
    machine_name: String,
    target_session_uuid: String,
    link_type: String,
}

/// `project_link_sessions` with `node`: the target lives on that machine.
pub(super) async fn link_remote_handler(
    State(state): State<AppState>,
    Json(body): Json<LinkRemoteRequest>,
) -> Result<Json<LinkRemoteResponse>, AppError> {
    let started_at = std::time::Instant::now();
    let source = resolve_session_scope(&state.write_pool, body.source_session_id).await?;
    let result = link_remote(&state, &source, &body).await;
    let (status, error, size) = audit_outcome(&result);
    record_tool_audit(
        &state.write_pool,
        ToolAudit {
            server_name: "cadencr-project",
            tool_name: "project_link_sessions",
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
    .await?;
    result.map(Json)
}

async fn link_remote(
    state: &AppState,
    source: &SessionScope,
    body: &LinkRemoteRequest,
) -> Result<LinkRemoteResponse, AppError> {
    require_conversation(source, body.source_feature_id)?;
    let link_type = body.link_type.as_deref().unwrap_or("handoff");
    if !LINK_TYPES.contains(&link_type) {
        return Err(AppError::BadRequest(format!(
            "link_type '{link_type}' cannot name a session on another machine: use spawned or handoff"
        )));
    }
    require_canonical_uuid(&body.target_session_uuid, "target_session_uuid")?;
    let machines = directory::known_machines(&state.read_pool).await?;
    let machine = directory::find(&machines, &body.node)?;
    if machine.is_self {
        return Err(AppError::coded(
            StatusCode::BAD_REQUEST,
            "MESH_NODE_IS_SELF",
            "`node` names this machine: link its session with `target_session_id` instead",
        ));
    }
    let target = RemoteTarget {
        node_id: &machine.id,
        session_uuid: &body.target_session_uuid,
    };
    let link_id = insert(state, source, &target, link_type, body.note.as_deref()).await?;
    Ok(LinkRemoteResponse {
        link_id,
        source_session_id: source.session_id,
        node_id: machine.id.clone(),
        machine_name: machine.name.clone(),
        target_session_uuid: body.target_session_uuid.clone(),
        link_type: link_type.to_string(),
    })
}
