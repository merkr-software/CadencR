//! `/api/git/worktree/*`: removing the worktree of a conversation.
//!
//! Removals run the project's destroy script first, which can take
//! minutes: each runs in a task of its own, so a client that reloads or loses
//! its connection drops only its wait for the answer, never a script midway.

use axum::extract::{Json, Query, State};
use axum::routing::delete;
use axum::Router;
use utoipa::OpenApi;

use crate::error::AppError;
use crate::state::ProjectsContext;
use cadencr_git::models::*;
use cadencr_git::routes::detached;

use crate::workflow::worktree_lifecycle as service;

pub fn router() -> Router<ProjectsContext> {
    Router::new()
        .route("/api/git/worktree/safe", delete(delete_worktree_handler))
        .route(
            "/api/git/worktree/orphan",
            delete(remove_orphan_worktree_handler),
        )
}

#[derive(OpenApi)]
#[openapi(paths(delete_worktree_handler, remove_orphan_worktree_handler,))]
struct WorktreeApiDoc;

pub fn api_doc() -> utoipa::openapi::OpenApi {
    WorktreeApiDoc::openapi()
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
