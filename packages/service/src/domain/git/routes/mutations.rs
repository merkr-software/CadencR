use std::future::Future;

use axum::extract::{Json, State};

use crate::domain::git::models::{
    FileMutationBody, GitOperationControlBody, GitOperationResponse, PushBody, PushInputBody,
    StashMutationBody, StashPushBody, SuccessResponse, UpdateBranchBody,
};
use crate::domain::git::state::GitState;
use crate::domain::git::{service, workflow_service};
use crate::error::AppError;

#[utoipa::path(
    post,
    path = "/api/git/index/stage",
    request_body = FileMutationBody,
    responses((status = 200, body = SuccessResponse))
)]
pub async fn stage_file_handler(
    State(state): State<GitState>,
    Json(body): Json<FileMutationBody>,
) -> Result<Json<SuccessResponse>, AppError> {
    Ok(Json(
        workflow_service::index::stage_file(&state, body).await?,
    ))
}

#[utoipa::path(
    post,
    path = "/api/git/index/reset",
    request_body = FileMutationBody,
    responses((status = 200, body = SuccessResponse))
)]
pub async fn reset_file_handler(
    State(state): State<GitState>,
    Json(body): Json<FileMutationBody>,
) -> Result<Json<SuccessResponse>, AppError> {
    Ok(Json(
        workflow_service::index::reset_file(&state, body).await?,
    ))
}

#[utoipa::path(
    post,
    path = "/api/git/stashes/push",
    request_body = StashPushBody,
    responses((status = 200, body = GitOperationResponse))
)]
pub async fn push_stash_handler(
    State(state): State<GitState>,
    Json(body): Json<StashPushBody>,
) -> Result<Json<GitOperationResponse>, AppError> {
    Ok(Json(service::push_stash(&state, body).await?))
}

#[utoipa::path(
    post,
    path = "/api/git/stashes/apply",
    request_body = StashMutationBody,
    responses((status = 200, body = GitOperationResponse))
)]
pub async fn apply_stash_handler(
    State(state): State<GitState>,
    Json(body): Json<StashMutationBody>,
) -> Result<Json<GitOperationResponse>, AppError> {
    Ok(Json(service::apply_stash(&state, body).await?))
}

#[utoipa::path(
    post,
    path = "/api/git/stashes/pop",
    request_body = StashMutationBody,
    responses((status = 200, body = GitOperationResponse))
)]
pub async fn pop_stash_handler(
    State(state): State<GitState>,
    Json(body): Json<StashMutationBody>,
) -> Result<Json<GitOperationResponse>, AppError> {
    Ok(Json(service::pop_stash(&state, body).await?))
}

#[utoipa::path(
    post,
    path = "/api/git/stashes/drop",
    request_body = StashMutationBody,
    responses((status = 200, body = GitOperationResponse))
)]
pub async fn drop_stash_handler(
    State(state): State<GitState>,
    Json(body): Json<StashMutationBody>,
) -> Result<Json<GitOperationResponse>, AppError> {
    Ok(Json(service::drop_stash(&state, body).await?))
}

#[utoipa::path(
    post,
    path = "/api/git/update-branch",
    request_body = UpdateBranchBody,
    responses((status = 200, body = GitOperationResponse))
)]
pub async fn update_branch_handler(
    State(state): State<GitState>,
    Json(body): Json<UpdateBranchBody>,
) -> Result<Json<GitOperationResponse>, AppError> {
    Ok(Json(workflow_service::update_branch(&state, body).await?))
}

#[utoipa::path(
    post,
    path = "/api/git/update-branch/continue",
    request_body = GitOperationControlBody,
    responses((status = 200, body = GitOperationResponse))
)]
pub async fn continue_update_branch_handler(
    State(state): State<GitState>,
    Json(body): Json<GitOperationControlBody>,
) -> Result<Json<GitOperationResponse>, AppError> {
    Ok(Json(
        workflow_service::continue_update_branch(&state, body).await?,
    ))
}

#[utoipa::path(
    post,
    path = "/api/git/update-branch/abort",
    request_body = GitOperationControlBody,
    responses((status = 200, body = GitOperationResponse))
)]
pub async fn abort_update_branch_handler(
    State(state): State<GitState>,
    Json(body): Json<GitOperationControlBody>,
) -> Result<Json<GitOperationResponse>, AppError> {
    Ok(Json(
        workflow_service::abort_update_branch(&state, body).await?,
    ))
}

#[utoipa::path(
    post,
    path = "/api/git/commit",
    request_body = crate::domain::git::models::CommitBody,
    responses((status = 200, body = SuccessResponse))
)]
pub async fn commit_handler(
    State(state): State<GitState>,
    Json(body): Json<crate::domain::git::models::CommitBody>,
) -> Result<Json<SuccessResponse>, AppError> {
    detached(async move { workflow_service::commit(&state, body).await }).await
}

/// Run `operation` in a task of its own: a client that reloads or loses its
/// connection drops only its wait for the answer, never an operation midway. A
/// commit whose hooks refuse it still has to put the index back.
pub(crate) async fn detached(
    operation: impl Future<Output = Result<SuccessResponse, AppError>> + Send + 'static,
) -> Result<Json<SuccessResponse>, AppError> {
    tokio::spawn(operation)
        .await
        .map_err(|error| AppError::internal(format!("The Git operation stopped: {error}")))?
        .map(Json)
}

#[utoipa::path(
    post,
    path = "/api/git/push",
    request_body = PushBody,
    responses((status = 200, body = SuccessResponse))
)]
pub async fn push_handler(
    State(state): State<GitState>,
    Json(body): Json<PushBody>,
) -> Result<Json<SuccessResponse>, AppError> {
    Ok(Json(workflow_service::push(&state, body).await?))
}

#[utoipa::path(
    post,
    path = "/api/git/push-input",
    request_body = PushInputBody,
    responses((status = 200, body = SuccessResponse))
)]
pub async fn push_input_handler(
    State(state): State<GitState>,
    Json(body): Json<PushInputBody>,
) -> Result<Json<SuccessResponse>, AppError> {
    Ok(Json(workflow_service::push_input(&state, body).await?))
}

#[cfg(test)]
mod tests {
    use axum::body::Body;
    use axum::http::{Request, StatusCode};
    use tower::ServiceExt;

    use super::*;

    #[tokio::test]
    async fn an_operation_outlives_the_request_that_started_it() {
        let (started, has_started) = tokio::sync::oneshot::channel();
        let (resume, resumed) = tokio::sync::oneshot::channel::<()>();
        let (finished, has_finished) = tokio::sync::oneshot::channel();
        let request = tokio::spawn(detached(async move {
            started.send(()).unwrap();
            resumed.await.unwrap();
            finished.send(()).unwrap();
            Err(AppError::internal("nobody reads this"))
        }));
        has_started.await.unwrap();
        request.abort();
        assert!(request.await.unwrap_err().is_cancelled());
        resume.send(()).unwrap();
        has_finished.await.unwrap();
    }

    #[tokio::test]
    async fn mutation_routes_are_registered_as_post_endpoints() {
        let pool = sqlx::SqlitePool::connect("sqlite::memory:").await.unwrap();
        let app = super::super::git_router().with_state(GitState::with_pool(pool));
        for path in [
            "/api/git/index/stage",
            "/api/git/index/reset",
            "/api/git/stashes/push",
            "/api/git/stashes/apply",
            "/api/git/stashes/pop",
            "/api/git/stashes/drop",
            "/api/git/update-branch",
            "/api/git/update-branch/continue",
            "/api/git/update-branch/abort",
        ] {
            let request = Request::builder()
                .method("POST")
                .uri(path)
                .header("content-type", "application/json")
                .body(Body::from("{}"))
                .unwrap();
            let response = app.clone().oneshot(request).await.unwrap();
            assert_eq!(
                response.status(),
                StatusCode::UNPROCESSABLE_ENTITY,
                "{path}"
            );
        }
    }
}
