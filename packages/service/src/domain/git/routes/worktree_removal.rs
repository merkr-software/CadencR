//! Worktree removals run the project's destroy script first, which can take
//! minutes: each runs in a task of its own, so a client that reloads or loses
//! its connection drops only its wait for the answer, never a script midway.

use std::future::Future;

use axum::extract::{Json, Query, State};

use crate::app_state::AppState;
use crate::domain::git::models::*;
use crate::domain::git::service;
use crate::error::AppError;

/// Remove the conversation's worktree whatever its changes. The project's
/// destroy commands still run first; when they fail the worktree is kept, and
/// only `DELETE /api/git/worktree/safe` with `skip_destroy_commands` goes past.
#[utoipa::path(delete, path = "/api/git/worktree", params(("project_id" = i64, Query,), ("feature_id" = i64, Query,)), responses((status = 200, body = SuccessResponse)))]
pub async fn remove_worktree_handler(
    State(state): State<AppState>,
    Query(params): Query<RemoveWorktreeParams>,
) -> Result<Json<SuccessResponse>, AppError> {
    detached(async move { service::remove_worktree(&state, params).await }).await
}

#[utoipa::path(delete, path = "/api/git/worktree/safe", params(("project_id" = i64, Query,), ("feature_id" = i64, Query,), ("force" = Option<bool>, Query,), ("skip_destroy_commands" = Option<bool>, Query,)), responses((status = 200, body = SuccessResponse)))]
pub async fn delete_worktree_handler(
    State(state): State<AppState>,
    Query(params): Query<DeleteWorktreeParams>,
) -> Result<Json<SuccessResponse>, AppError> {
    detached(async move { service::delete_worktree(&state, params).await }).await
}

#[utoipa::path(delete, path = "/api/git/worktree/orphan", request_body = RemoveOrphanWorktreeBody, responses((status = 200, body = SuccessResponse)))]
pub async fn remove_orphan_worktree_handler(
    State(state): State<AppState>,
    Json(body): Json<RemoveOrphanWorktreeBody>,
) -> Result<Json<SuccessResponse>, AppError> {
    detached(async move { service::remove_orphan_worktree(&state, body).await }).await
}

async fn detached(
    removal: impl Future<Output = Result<SuccessResponse, AppError>> + Send + 'static,
) -> Result<Json<SuccessResponse>, AppError> {
    tokio::spawn(removal)
        .await
        .map_err(|error| AppError::internal(format!("The worktree removal stopped: {error}")))?
        .map(Json)
}
