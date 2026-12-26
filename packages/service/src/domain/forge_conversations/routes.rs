//! The app's side: say what a conversation it just created is about.

use axum::extract::{Json, State};
use axum::http::StatusCode;
use axum::routing::post;
use axum::Router;

use super::model::ForgeConversationLink;
use super::store;
use crate::domain::conversations::state::ConversationsContext;
use crate::error::AppError;

const MAX_REPOSITORY_CHARS: usize = 500;

#[utoipa::path(
    post,
    path = "/api/forge-conversations",
    request_body = ForgeConversationLink,
    responses((status = 204, description = "Linked"))
)]
pub async fn link_forge_conversation_handler(
    State(state): State<ConversationsContext>,
    Json(link): Json<ForgeConversationLink>,
) -> Result<StatusCode, AppError> {
    let address = link.repository.trim();
    if !address.starts_with("https://") || address.len() > MAX_REPOSITORY_CHARS || link.number < 1 {
        return Err(AppError::BadRequest(
            "a conversation is about a numbered item of a repository's web address".into(),
        ));
    }
    store::link(&state.write_pool, &link).await?;
    Ok(StatusCode::NO_CONTENT)
}

pub fn forge_conversations_router() -> Router<ConversationsContext> {
    Router::new().route(
        "/api/forge-conversations",
        post(link_forge_conversation_handler),
    )
}
