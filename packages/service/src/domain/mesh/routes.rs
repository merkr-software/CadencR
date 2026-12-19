//! `/api/mesh/self`: this machine as other CadencR machines and devices see it.

use axum::extract::State;
use axum::routing::{get, post};
use axum::{Json, Router};

use super::models::{NodeInfo, UpdateSelfNodeRequest};
use super::MeshPools;
use crate::app_state::AppState;
use crate::error::AppError;

pub fn mesh_router() -> Router<AppState> {
    Router::new()
        .route("/api/mesh/self", get(get_self_node).patch(update_self_node))
        .route(
            "/api/mesh/self/capabilities/refresh",
            post(refresh_self_capabilities),
        )
}

/// This machine: identity, platform and its last capabilities (`null` while
/// the startup probe runs; `POST …/capabilities/refresh` waits for one).
#[utoipa::path(
    get,
    path = "/api/mesh/self",
    tag = "mesh",
    responses((status = 200, body = NodeInfo))
)]
pub async fn get_self_node(State(state): State<AppState>) -> Result<Json<NodeInfo>, AppError> {
    Ok(Json(state.mesh.info(&MeshPools::from(&state)).await?))
}

/// Rename this machine; a `null` or blank name restores its own name.
#[utoipa::path(
    patch,
    path = "/api/mesh/self",
    tag = "mesh",
    request_body = UpdateSelfNodeRequest,
    responses((status = 200, body = NodeInfo), (status = 400, description = "Invalid name"))
)]
pub async fn update_self_node(
    State(state): State<AppState>,
    Json(request): Json<UpdateSelfNodeRequest>,
) -> Result<Json<NodeInfo>, AppError> {
    Ok(Json(
        state
            .mesh
            .rename(&MeshPools::from(&state), request.name.as_deref())
            .await?,
    ))
}

/// Probe providers and Git again.
#[utoipa::path(
    post,
    path = "/api/mesh/self/capabilities/refresh",
    tag = "mesh",
    responses((status = 200, body = NodeInfo))
)]
pub async fn refresh_self_capabilities(
    State(state): State<AppState>,
) -> Result<Json<NodeInfo>, AppError> {
    Ok(Json(
        state
            .mesh
            .refresh_capabilities(&MeshPools::from(&state))
            .await?,
    ))
}
