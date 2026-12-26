use axum::extract::{Json, Path, Query, State};
use axum::routing::{get, post};
use axum::Router;
use serde::Deserialize;
use std::collections::HashMap;

use crate::domain::conversations::state::ConversationsContext;
use crate::domain::sessions::activity_digest::{
    load_activity_digest, parse_feature_ids, ActivityDigestParams, AgentActivityDigestResponse,
};
use crate::domain::sessions::agent_image_sizes;
use crate::domain::sessions::agent_images::get_agent_image_handler;
use crate::domain::sessions::limits::normalize_agent_message_limit;
use crate::domain::sessions::models::*;
use crate::domain::sessions::prompt_index::{
    latest_user_excerpt, list_session_prompts, SessionPromptsResponse,
};
use crate::domain::sessions::repository;
use crate::domain::sessions::todo_models::FeatureRowDetailsResponse;
use crate::domain::sessions::unified_agents::{list_unified_agents, UnifiedAgentsQuery};
use crate::error::AppError;

#[derive(Debug, Deserialize, utoipa::IntoParams)]
pub struct AgentStateParams {
    /// JSON-encoded map of session_id -> last_message_id for incremental fetching
    pub after: Option<String>,
    /// JSON-encoded map of session_id -> last observed mutable-content revision.
    pub after_revisions: Option<String>,
    /// Max number of messages per session for full loads (default: 100, max: 200)
    pub limit: Option<i64>,
    /// JSON-encoded map of session_id -> before_message_id for loading older messages
    pub before: Option<String>,
    /// JSON-encoded map of session_id -> exclusive upper bound for an `after`
    /// page: it stops before this message id (a gap in the client's history).
    pub until: Option<String>,
    /// JSON-encoded map of session_id -> exclusive lower bound for a `before`
    /// page: it stops after this message id (a gap in the client's history).
    pub since: Option<String>,
    /// Only this session of the feature (a history page for one conversation
    /// needs no other session's latest page).
    pub session: Option<i64>,
}

#[derive(Debug, Deserialize, utoipa::IntoParams)]
pub struct UnifiedAgentsParams {
    pub mode: Option<UnifiedAgentsMode>,
    pub fresh_minutes: Option<i64>,
    pub project_id: Option<i64>,
    pub message_limit: Option<i64>,
}

#[derive(Debug, Deserialize, utoipa::IntoParams)]
pub struct ConversationReferenceParams {
    pub current_feature_id: i64,
    pub query: Option<String>,
    pub limit: Option<i64>,
}

#[utoipa::path(get, path = "/api/sessions/conversation-references",
    params(ConversationReferenceParams),
    responses((status = 200, body = Vec<ConversationReferenceCandidate>)))]
pub async fn list_conversation_references_handler(
    State(state): State<ConversationsContext>,
    Query(params): Query<ConversationReferenceParams>,
) -> Result<Json<Vec<ConversationReferenceCandidate>>, AppError> {
    Ok(Json(
        repository::list_conversation_references(
            &state.read_pool,
            params.current_feature_id,
            params.query.as_deref(),
            params.limit,
        )
        .await?,
    ))
}

#[utoipa::path(get, path = "/api/features/{feature_id}/sessions",
    params(("feature_id" = i64, Path,)),
    responses((status = 200, body = Vec<AgentSessionRow>)))]
pub async fn get_sessions_handler(
    State(state): State<ConversationsContext>,
    Path(feature_id): Path<i64>,
) -> Result<Json<Vec<AgentSessionRow>>, AppError> {
    Ok(Json(
        repository::get_sessions(&state.read_pool, feature_id).await?,
    ))
}

/// A per-session id map (`after`, `before`, `until`…): absent is none;
/// malformed is refused, as a cursor or bound silently dropped would page from
/// the wrong place or repeat history.
fn parse_session_map(name: &str, raw: Option<&str>) -> Result<Option<HashMap<i64, i64>>, AppError> {
    raw.map(|raw| {
        serde_json::from_str(raw).map_err(|error| {
            AppError::BadRequest(format!("`{name}` is not a session id map: {error}"))
        })
    })
    .transpose()
}

#[utoipa::path(get, path = "/api/features/{feature_id}/agent-state",
    params(("feature_id" = i64, Path,), AgentStateParams),
    responses((status = 200, body = FeatureAgentStateResponse)))]
pub async fn get_feature_agent_state_handler(
    State(state): State<ConversationsContext>,
    Path(feature_id): Path<i64>,
    Query(params): Query<AgentStateParams>,
) -> Result<Json<FeatureAgentStateResponse>, AppError> {
    let limit = normalize_agent_message_limit(params.limit);
    let request = repository::AgentStateRequest::builder()
        .maybe_after_message_ids(parse_session_map("after", params.after.as_deref())?)
        .maybe_after_content_revisions(parse_session_map(
            "after_revisions",
            params.after_revisions.as_deref(),
        )?)
        .limit(limit)
        .maybe_before_message_ids(parse_session_map("before", params.before.as_deref())?)
        .until_message_ids(parse_session_map("until", params.until.as_deref())?.unwrap_or_default())
        .since_message_ids(parse_session_map("since", params.since.as_deref())?.unwrap_or_default())
        .maybe_session_id(params.session)
        .build();
    let mut response =
        repository::load_feature_agent_state(&state.read_pool, feature_id, request).await?;
    response.image_sizes =
        agent_image_sizes::shown_image_sizes(&state.read_pool, feature_id, &response.sessions)
            .await;
    Ok(Json(response))
}

#[utoipa::path(get, path = "/api/agents/unified",
    params(UnifiedAgentsParams),
    responses((status = 200, body = UnifiedAgentsResponse)))]
pub async fn get_unified_agents_handler(
    State(state): State<ConversationsContext>,
    Query(params): Query<UnifiedAgentsParams>,
) -> Result<Json<UnifiedAgentsResponse>, AppError> {
    Ok(Json(
        list_unified_agents(
            &state.read_pool,
            UnifiedAgentsQuery {
                mode: params.mode.unwrap_or_default(),
                fresh_minutes: params.fresh_minutes.unwrap_or(5).max(1),
                project_id: params.project_id,
                message_limit: normalize_agent_message_limit(params.message_limit),
            },
        )
        .await?,
    ))
}

#[utoipa::path(get, path = "/api/agents/activity-digest",
    params(ActivityDigestParams),
    responses(
        (status = 200, body = AgentActivityDigestResponse),
        (status = 400, description = "Malformed or too many feature ids")
    ))]
pub async fn get_agent_activity_digest_handler(
    State(state): State<ConversationsContext>,
    Query(params): Query<ActivityDigestParams>,
) -> Result<Json<AgentActivityDigestResponse>, AppError> {
    let feature_ids = parse_feature_ids(&params.feature_ids)?;
    Ok(Json(
        load_activity_digest(&state.read_pool, &feature_ids).await?,
    ))
}

#[utoipa::path(get, path = "/api/sessions/{session_id}/draft",
    params(("session_id" = i64, Path,)),
    responses((status = 200, body = DraftResponse)))]
pub async fn get_draft_handler(
    State(state): State<ConversationsContext>,
    Path(session_id): Path<i64>,
) -> Result<Json<DraftResponse>, AppError> {
    let draft_prompt = repository::get_draft(&state.read_pool, session_id).await?;
    Ok(Json(DraftResponse { draft_prompt }))
}

#[utoipa::path(put, path = "/api/sessions/{session_id}/draft",
    params(("session_id" = i64, Path,)),
    request_body = SaveDraftRequest,
    responses((status = 200, body = SaveDraftResponse)))]
pub async fn save_draft_handler(
    State(state): State<ConversationsContext>,
    Path(session_id): Path<i64>,
    Json(body): Json<SaveDraftRequest>,
) -> Result<Json<SaveDraftResponse>, AppError> {
    repository::save_draft(&state.write_pool, session_id, body.draft.as_deref()).await?;
    Ok(Json(SaveDraftResponse { success: true }))
}

#[utoipa::path(get, path = "/api/sessions/messages/{message_id}/full",
    params(("message_id" = i64, Path,)),
    responses(
        (status = 200, body = MessageFullContentResponse),
        (status = 404, description = "Message not found")
    ))]
pub async fn get_message_full_content_handler(
    State(state): State<ConversationsContext>,
    Path(message_id): Path<i64>,
) -> Result<Json<MessageFullContentResponse>, AppError> {
    let content = repository::get_message_content(&state.read_pool, message_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("agent_message {message_id}")))?;
    Ok(Json(MessageFullContentResponse { content }))
}

#[utoipa::path(post, path = "/api/features/{feature_id}/refresh",
    params(("feature_id" = i64, Path,)),
    responses(
        (status = 200, body = RefreshSessionResponse),
        (status = 400, description = "No syncable session, it is running, or its provider can't be synced")
    ))]
pub async fn refresh_session_handler(
    State(state): State<ConversationsContext>,
    Path(feature_id): Path<i64>,
) -> Result<Json<RefreshSessionResponse>, AppError> {
    let outcome = crate::domain::imports::refresh::refresh_feature_from_provider(
        &state.read_pool,
        &state.write_pool,
        feature_id,
    )
    .await?;
    Ok(Json(RefreshSessionResponse {
        added: outcome.added,
        session_db_id: outcome.session_db_id,
        cursor: outcome.cursor,
    }))
}

#[utoipa::path(get, path = "/api/features/{feature_id}/message-preview",
    params(("feature_id" = i64, Path,)),
    responses((status = 200, body = MessagePreviewResponse)))]
pub async fn get_message_preview_handler(
    State(state): State<ConversationsContext>,
    Path(feature_id): Path<i64>,
) -> Result<Json<MessagePreviewResponse>, AppError> {
    let preview = repository::latest_assistant_preview(&state.read_pool, feature_id).await?;
    Ok(Json(MessagePreviewResponse { preview }))
}

#[utoipa::path(get, path = "/api/sessions/{session_id}/prompts",
    params(("session_id" = i64, Path,)),
    responses((status = 200, body = SessionPromptsResponse), (status = 404)))]
pub async fn list_session_prompts_handler(
    State(state): State<ConversationsContext>,
    Path(session_id): Path<i64>,
) -> Result<Json<SessionPromptsResponse>, AppError> {
    Ok(Json(
        list_session_prompts(&state.read_pool, session_id).await?,
    ))
}

/// What the sidebar row previews: the last agent reply and the todo progress.
#[utoipa::path(get, path = "/api/features/{feature_id}/row-summary",
    params(("feature_id" = i64, Path,)),
    responses((status = 200, body = FeatureRowSummaryResponse)))]
pub async fn get_feature_row_summary_handler(
    State(state): State<ConversationsContext>,
    Path(feature_id): Path<i64>,
) -> Result<Json<FeatureRowSummaryResponse>, AppError> {
    let (preview, todos) = tokio::try_join!(
        repository::latest_assistant_preview(&state.read_pool, feature_id),
        repository::latest_todo_progress(&state.read_pool, feature_id),
    )?;
    Ok(Json(FeatureRowSummaryResponse { preview, todos }))
}

/// What a sidebar row had no room for: the todo list and both sides' last message.
#[utoipa::path(get, path = "/api/features/{feature_id}/row-details",
    params(("feature_id" = i64, Path,)),
    responses((status = 200, body = FeatureRowDetailsResponse)))]
pub async fn get_feature_row_details_handler(
    State(state): State<ConversationsContext>,
    Path(feature_id): Path<i64>,
) -> Result<Json<FeatureRowDetailsResponse>, AppError> {
    let (agent_message, user_message, todos) = tokio::try_join!(
        repository::latest_assistant_excerpt(&state.read_pool, feature_id),
        latest_user_excerpt(&state.read_pool, feature_id),
        repository::latest_feature_todos(&state.read_pool, feature_id),
    )?;
    Ok(Json(FeatureRowDetailsResponse {
        agent_message,
        user_message,
        todos: todos.unwrap_or_default(),
    }))
}

pub fn sessions_router() -> Router<ConversationsContext> {
    Router::new()
        .route(
            "/api/features/{feature_id}/sessions",
            get(get_sessions_handler),
        )
        .route(
            "/api/features/{feature_id}/message-preview",
            get(get_message_preview_handler),
        )
        .route(
            "/api/features/{feature_id}/row-summary",
            get(get_feature_row_summary_handler),
        )
        .route(
            "/api/features/{feature_id}/row-details",
            get(get_feature_row_details_handler),
        )
        .route(
            "/api/features/{feature_id}/agent-image",
            get(get_agent_image_handler),
        )
        .route(
            "/api/features/{feature_id}/agent-state",
            get(get_feature_agent_state_handler),
        )
        .route("/api/agents/unified", get(get_unified_agents_handler))
        .route(
            "/api/agents/activity-digest",
            get(get_agent_activity_digest_handler),
        )
        .route(
            "/api/sessions/conversation-references",
            get(list_conversation_references_handler),
        )
        .route(
            "/api/sessions/{session_id}/prompts",
            get(list_session_prompts_handler),
        )
        .route(
            "/api/sessions/{session_id}/draft",
            get(get_draft_handler).put(save_draft_handler),
        )
        .route(
            "/api/features/{feature_id}/refresh",
            post(refresh_session_handler),
        )
        .route(
            "/api/sessions/messages/{message_id}/full",
            get(get_message_full_content_handler),
        )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn session_maps_are_optional_but_never_silently_dropped() {
        assert_eq!(parse_session_map("after", None).unwrap(), None);
        assert_eq!(
            parse_session_map("after", Some(r#"{"42":7}"#)).unwrap(),
            Some(HashMap::from([(42, 7)]))
        );
        for raw in ["", "42", r#"{"42":"7"}"#, r#"{"x":7}"#] {
            let error = parse_session_map("before", Some(raw)).unwrap_err();
            assert!(
                matches!(&error, AppError::BadRequest(message) if message.starts_with("`before`")),
                "{raw:?} gave {error:?}"
            );
        }
    }
}
