use axum::extract::{Json, State};
use axum::routing::get;
use axum::Router;

use crate::domain::resources::models::FeatureResources;
use crate::domain::resources::service;
use crate::domain::terminal::state::TerminalState;
use crate::error::AppError;

/// CPU and memory of every live process, by conversation. Global rather than
/// project-scoped, so a client can tell which conversation weighs most.
#[utoipa::path(get, path = "/api/features/resources",
    responses((status = 200, body = Vec<FeatureResources>)))]
pub async fn list_feature_resources_handler(
    State(state): State<TerminalState>,
) -> Result<Json<Vec<FeatureResources>>, AppError> {
    Ok(Json(service::feature_resources(&state).await?))
}

pub fn resources_router() -> Router<TerminalState> {
    Router::new().route(
        "/api/features/resources",
        get(list_feature_resources_handler),
    )
}
