//! The routes of conversations not started yet.

use axum::extract::{Json, Path, State};
use axum::routing::{get, post, put};
use axum::Router;
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use super::drafts::FeatureDraft;
use super::{cleanup, drafts, project};
use crate::error::AppError;
use crate::features::models::SuccessResponse;
use crate::state::{ProjectsContext, ProjectsState};

#[derive(Debug, Deserialize, ToSchema)]
pub struct ChangeFeatureProjectRequest {
    pub project_id: i64,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct DiscardEmptyFeatureResponse {
    /// `false` when it was kept: it holds something, it started, or another
    /// device has it open.
    pub discarded: bool,
}

/// The conversations not started yet whose composer holds something.
#[utoipa::path(get, path = "/api/features/drafts",
    responses((status = 200, body = Vec<FeatureDraft>)))]
pub async fn list_feature_drafts_handler(
    State(state): State<ProjectsState>,
) -> Result<Json<Vec<FeatureDraft>>, AppError> {
    Ok(Json(drafts::list(&state.read_pool).await?))
}

/// Change the project of a conversation not started yet. Runs in its own task:
/// a client that goes away must not leave the old project's agent running.
#[utoipa::path(put, path = "/api/features/{id}/project",
    params(("id" = i64, Path,)),
    request_body = ChangeFeatureProjectRequest,
    responses(
        (status = 200, body = SuccessResponse),
        (status = 404, description = "Conversation or project not found"),
        (status = 409, description = "FEATURE_PROJECT_FIXED: its first prompt was sent"),
    ))]
pub async fn change_feature_project_handler(
    State(state): State<ProjectsContext>,
    Path(id): Path<i64>,
    Json(body): Json<ChangeFeatureProjectRequest>,
) -> Result<Json<SuccessResponse>, AppError> {
    tokio::spawn(async move { project::change_project(&state, id, body.project_id).await })
        .await
        .map_err(|error| AppError::internal(format!("project change task failed: {error}")))??;
    Ok(Json(SuccessResponse { success: true }))
}

/// The client leaves a new conversation it put nothing in: delete it unless it
/// holds something after all, or another device has it open.
#[utoipa::path(post, path = "/api/features/{id}/discard-empty",
    params(("id" = i64, Path,)),
    responses((status = 200, body = DiscardEmptyFeatureResponse)))]
pub async fn discard_empty_feature_handler(
    State(state): State<ProjectsContext>,
    Path(id): Path<i64>,
) -> Result<Json<DiscardEmptyFeatureResponse>, AppError> {
    // The client leaving it is still one of them.
    let discarded = cleanup::discard_if_empty(&state, id, 1).await?;
    Ok(Json(DiscardEmptyFeatureResponse { discarded }))
}

pub fn provisional_routes() -> Router<ProjectsContext> {
    Router::new()
        .route("/api/features/drafts", get(list_feature_drafts_handler))
        .route(
            "/api/features/{id}/project",
            put(change_feature_project_handler),
        )
        .route(
            "/api/features/{id}/discard-empty",
            post(discard_empty_feature_handler),
        )
}
