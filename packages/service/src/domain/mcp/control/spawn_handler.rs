//! The `project_spawn_session` route: check the source, resolve the target
//! project, then start the session here or hand it to another machine of the
//! mesh. Apart from the local path, so `spawn_session` need not import
//! `peer_handoff`.

use axum::{extract::State, Json};
use serde::Serialize;

use super::peer_handoff::{peer_node, spawn_on_peer, PeerSpawnOutcome};
use super::scope::resolve_session_scope;
use super::spawn_resolve::resolve_target_project;
use super::spawn_session::{
    audit_spawn_error, spawn_into_target, SpawnSessionRequest, SpawnSessionResponse,
};
use crate::domain::mcp::state::McpControlContext;
use crate::error::AppError;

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

pub(super) async fn spawn_session_handler(
    State(state): State<McpControlContext>,
    Json(body): Json<SpawnSessionRequest>,
) -> Result<Json<SpawnOutcome>, AppError> {
    let started_at = std::time::Instant::now();
    let source = resolve_session_scope(&state.write_pool, body.source_session_id).await?;
    if source.feature_id != body.source_feature_id {
        let message = "source_session_id does not belong to source_feature_id".to_string();
        // Target not resolved yet; attribute to the requested id when one was supplied.
        audit_spawn_error(
            &state,
            &source,
            body.target_project_id,
            &message,
            started_at,
        )
        .await?;
        return Err(AppError::BadRequest(message));
    }

    let target_project = match resolve_target_project(
        &state.write_pool,
        source.project_id,
        body.target_project_id,
        body.target_project_path.as_deref(),
    )
    .await
    {
        Ok(project) => project,
        Err(error) => {
            audit_spawn_error(
                &state,
                &source,
                body.target_project_id,
                &error.to_string(),
                started_at,
            )
            .await?;
            return Err(error);
        }
    };

    // Everything past target resolution is audited against the resolved target, so the
    // pipeline uses `?` and a single failure-audit site instead of repeating the dance.
    let outcome = match peer_node(&state, body.node.as_deref()).await {
        Ok(Some(node)) => spawn_on_peer(&state, &source, &target_project, &body, &node, started_at)
            .await
            .map(SpawnOutcome::Peer),
        Ok(None) => spawn_into_target(&state, &source, &target_project, &body, started_at)
            .await
            .map(SpawnOutcome::Here),
        Err(error) => Err(error),
    };
    match outcome {
        Ok(outcome) => Ok(Json(outcome)),
        Err(error) => {
            audit_spawn_error(
                &state,
                &source,
                Some(target_project.id),
                &error.to_string(),
                started_at,
            )
            .await?;
            Err(error)
        }
    }
}
