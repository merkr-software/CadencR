use axum::extract::{Json, Path, State};
use axum::routing::{get, patch, post};
use axum::Router;
use serde::{Deserialize, Serialize};

use crate::domain::conversations::state::ConversationsContext;
use crate::error::AppError;

use super::store::{self, QueuedPrompt};
use super::{acceptance, delivery};

#[derive(Debug, Deserialize, utoipa::ToSchema)]
pub struct EnqueuePromptRequest {
    pub content: String,
    /// Stable across retries of one user intent. Omit for a new legacy request.
    pub message_uuid: Option<String>,
}

#[derive(Debug, Deserialize, utoipa::ToSchema)]
pub struct QueuePromptRequest {
    pub content: String,
}

#[derive(Debug, Serialize, utoipa::ToSchema)]
pub struct PromptQueueOkResponse {
    pub ok: bool,
}

#[utoipa::path(get, path = "/api/sessions/{session_id}/prompt-queue",
    params(("session_id" = i64, Path,)),
    responses((status = 200, body = Vec<QueuedPrompt>)))]
pub async fn list_session_prompt_queue(
    State(state): State<ConversationsContext>,
    Path(session_id): Path<i64>,
) -> Result<Json<Vec<QueuedPrompt>>, AppError> {
    Ok(Json(store::list_open(&state.read_pool, session_id).await?))
}

#[utoipa::path(post, path = "/api/sessions/{session_id}/prompt-queue",
    params(("session_id" = i64, Path,)),
    request_body = EnqueuePromptRequest,
    responses((status = 200, body = QueuedPrompt)))]
pub async fn enqueue_session_prompt(
    State(state): State<ConversationsContext>,
    Path(session_id): Path<i64>,
    Json(body): Json<EnqueuePromptRequest>,
) -> Result<Json<QueuedPrompt>, AppError> {
    let prompt = acceptance::enqueue(
        &state,
        session_id,
        &body.content,
        body.message_uuid.as_deref(),
    )
    .await?;
    Ok(Json(prompt))
}

#[utoipa::path(patch, path = "/api/sessions/{session_id}/prompt-queue/{id}",
    params(("session_id" = i64, Path,), ("id" = i64, Path,)),
    request_body = QueuePromptRequest,
    responses((status = 200, body = QueuedPrompt)))]
pub async fn update_session_queued_prompt(
    State(state): State<ConversationsContext>,
    Path((session_id, id)): Path<(i64, i64)>,
    Json(body): Json<QueuePromptRequest>,
) -> Result<Json<QueuedPrompt>, AppError> {
    let row = store::update_content(
        &state.write_pool,
        session_id,
        id,
        acceptance::validated(&body.content)?,
    )
    .await?;
    super::notify_changed(&state, session_id);
    // An agent message waits only for the session to be free, and an edit
    // can make a failed one pending again.
    if row.origin_kind == store::QueueOrigin::Session {
        super::sweep::wake();
    }
    // Listed, it carries its sender's conversation; a row delivered since
    // the edit is no longer listed and answers as edited.
    let prompt = store::get_open(&state.read_pool, session_id, row.id)
        .await?
        .unwrap_or_else(|| row.into());
    Ok(Json(prompt))
}

#[utoipa::path(delete, path = "/api/sessions/{session_id}/prompt-queue/{id}",
    params(("session_id" = i64, Path,), ("id" = i64, Path,)),
    responses((status = 200, body = PromptQueueOkResponse)))]
pub async fn delete_session_queued_prompt(
    State(state): State<ConversationsContext>,
    Path((session_id, id)): Path<(i64, i64)>,
) -> Result<Json<PromptQueueOkResponse>, AppError> {
    store::cancel(&state.write_pool, session_id, id).await?;
    super::notify_changed(&state, session_id);
    Ok(Json(PromptQueueOkResponse { ok: true }))
}

#[utoipa::path(post, path = "/api/sessions/{session_id}/prompt-queue/{id}/send",
    params(("session_id" = i64, Path,), ("id" = i64, Path,)),
    responses((status = 200, body = PromptQueueOkResponse)))]
pub async fn send_session_queued_prompt_now(
    State(state): State<ConversationsContext>,
    Path((session_id, id)): Path<(i64, i64)>,
) -> Result<Json<PromptQueueOkResponse>, AppError> {
    delivery::send_now(&state, session_id, id).await?;
    Ok(Json(PromptQueueOkResponse { ok: true }))
}

pub fn prompt_queue_router() -> Router<ConversationsContext> {
    Router::new()
        .route(
            "/api/sessions/{session_id}/prompt-queue",
            get(list_session_prompt_queue).post(enqueue_session_prompt),
        )
        .route(
            "/api/sessions/{session_id}/prompt-queue/{id}",
            patch(update_session_queued_prompt).delete(delete_session_queued_prompt),
        )
        .route(
            "/api/sessions/{session_id}/prompt-queue/{id}/send",
            post(send_session_queued_prompt_now),
        )
}
