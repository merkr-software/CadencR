//! `/api/git/worktree*`: the worktree of a conversation, created and removed.
//!
//! Removals run the project's destroy script first, which can take
//! minutes: each runs in a task of its own, so a client that reloads or loses
//! its connection drops only its wait for the answer, never a script midway.

use axum::extract::{Json, Query, State};
use axum::routing::{delete, get, post};
use axum::Router;
use utoipa::OpenApi;

use crate::domain::git::models::*;
use crate::domain::git::routes::detached;
use crate::domain::projects::state::ProjectsContext;
use crate::error::AppError;

use crate::domain::workflow::worktree_lifecycle as service;

pub fn router() -> Router<ProjectsContext> {
    Router::new()
        .route("/api/git/worktree/info", get(get_worktree_info_handler))
        .route(
            "/api/git/worktree",
            post(create_worktree_handler).delete(remove_worktree_handler),
        )
        .route("/api/git/worktree/safe", delete(delete_worktree_handler))
        .route(
            "/api/git/worktree/retry",
            post(retry_worktree_setup_handler),
        )
        .route(
            "/api/git/worktree/orphan",
            delete(remove_orphan_worktree_handler),
        )
}

#[derive(OpenApi)]
#[openapi(paths(
    get_worktree_info_handler,
    create_worktree_handler,
    remove_worktree_handler,
    delete_worktree_handler,
    retry_worktree_setup_handler,
    remove_orphan_worktree_handler,
))]
struct WorktreeApiDoc;

pub fn api_doc() -> utoipa::openapi::OpenApi {
    WorktreeApiDoc::openapi()
}

#[utoipa::path(get, path = "/api/git/worktree/info", params(("project_id" = i64, Query,), ("feature_id" = i64, Query,)), responses((status = 200, body = Option<WorktreeInfo>)))]
pub async fn get_worktree_info_handler(
    State(state): State<ProjectsContext>,
    Query(params): Query<WorktreeInfoParams>,
) -> Result<Json<Option<WorktreeInfo>>, AppError> {
    Ok(Json(service::get_worktree_info(&state, params).await?))
}

#[utoipa::path(post, path = "/api/git/worktree", request_body = CreateWorktreeBody, responses((status = 200, body = CreateWorktreeResponse)))]
pub async fn create_worktree_handler(
    State(state): State<ProjectsContext>,
    Json(body): Json<CreateWorktreeBody>,
) -> Result<Json<CreateWorktreeResponse>, AppError> {
    Ok(Json(service::create_worktree(&state, body).await?))
}

#[utoipa::path(post, path = "/api/git/worktree/retry", request_body = RetryWorktreeBody, responses((status = 200, body = SuccessResponse)))]
pub async fn retry_worktree_setup_handler(
    State(state): State<ProjectsContext>,
    Json(body): Json<RetryWorktreeBody>,
) -> Result<Json<SuccessResponse>, AppError> {
    Ok(Json(service::retry_worktree_setup(&state, body).await?))
}

/// Remove the conversation's worktree whatever its changes. The project's
/// destroy commands still run first; when they fail the worktree is kept, and
/// only `DELETE /api/git/worktree/safe` with `skip_destroy_commands` goes past.
#[utoipa::path(delete, path = "/api/git/worktree", params(("project_id" = i64, Query,), ("feature_id" = i64, Query,)), responses((status = 200, body = SuccessResponse)))]
pub async fn remove_worktree_handler(
    State(state): State<ProjectsContext>,
    Query(params): Query<RemoveWorktreeParams>,
) -> Result<Json<SuccessResponse>, AppError> {
    detached(async move { service::remove_worktree(&state, params).await }).await
}

#[utoipa::path(delete, path = "/api/git/worktree/safe", params(("project_id" = i64, Query,), ("feature_id" = i64, Query,), ("force" = Option<bool>, Query,), ("skip_destroy_commands" = Option<bool>, Query,)), responses((status = 200, body = SuccessResponse)))]
pub async fn delete_worktree_handler(
    State(state): State<ProjectsContext>,
    Query(params): Query<DeleteWorktreeParams>,
) -> Result<Json<SuccessResponse>, AppError> {
    detached(async move { service::delete_worktree(&state, params).await }).await
}

#[utoipa::path(delete, path = "/api/git/worktree/orphan", request_body = RemoveOrphanWorktreeBody, responses((status = 200, body = SuccessResponse)))]
pub async fn remove_orphan_worktree_handler(
    State(state): State<ProjectsContext>,
    Json(body): Json<RemoveOrphanWorktreeBody>,
) -> Result<Json<SuccessResponse>, AppError> {
    detached(async move { service::remove_orphan_worktree(&state, body).await }).await
}
