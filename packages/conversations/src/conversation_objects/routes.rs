//! The desktop's side: list a conversation's objects.

use axum::extract::{Json, Path, State};
use axum::routing::get;
use axum::Router;

use super::list_conversation_objects;
use super::model::ConversationObjects;
use crate::error::AppError;
use crate::state::ConversationsContext;

/// What the conversation's agents drew or asked in it: visuals, interactive
/// widgets and questions, oldest first, with the widgets' answers.
#[utoipa::path(get, path = "/api/features/{feature_id}/objects",
    params(("feature_id" = i64, Path,)),
    responses((status = 200, body = ConversationObjects)))]
pub async fn list_feature_objects(
    State(state): State<ConversationsContext>,
    Path(feature_id): Path<i64>,
) -> Result<Json<ConversationObjects>, AppError> {
    let waiting = state.ui_asks.pending_for_feature(feature_id);
    Ok(Json(
        list_conversation_objects(&state.read_pool, feature_id, waiting).await?,
    ))
}

pub fn conversation_objects_router() -> Router<ConversationsContext> {
    Router::new().route(
        "/api/features/{feature_id}/objects",
        get(list_feature_objects),
    )
}

#[cfg(test)]
mod tests {
    use axum::body::Body;
    use axum::http::{Request, StatusCode};
    use serde_json::{json, Value};
    use tower::ServiceExt;

    use super::*;
    use crate::ui_asks::NewUiAsk;
    use crate::visual_artifacts::test_support::visual_pool;

    #[tokio::test]
    async fn lists_a_question_waiting_now_with_its_kind_and_status() {
        let state = ConversationsContext::quiet(visual_pool().await);
        let (_ticket, _answer) = state.ui_asks.register(NewUiAsk {
            session_id: 777,
            feature_id: 42,
            title: Some("Pick".into()),
            spec: json!({ "root": "main", "elements": {} }),
        });
        let request = Request::builder()
            .uri("/api/features/42/objects")
            .body(Body::empty())
            .unwrap();
        let response = conversation_objects_router()
            .with_state(state)
            .oneshot(request)
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let bytes = axum::body::to_bytes(response.into_body(), usize::MAX)
            .await
            .unwrap();
        let body: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(body["objects"][0]["kind"], "ask");
        assert_eq!(body["objects"][0]["status"], "waiting");
        assert_eq!(body["objects"][0]["title"], "Pick");
        assert_eq!(body["answers"], json!([]));
    }
}
