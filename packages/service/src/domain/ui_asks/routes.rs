//! The desktop's side of an ask: list a conversation's pending asks and
//! answer one.

use axum::extract::rejection::JsonRejection;
use axum::extract::{Json, Path, State};
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::Router;

use super::model::{UiAskAnswerRequest, UiAskDto};
use super::validate::answer_result;
use crate::domain::conversations::state::ConversationsContext;
use crate::error::AppError;

const UI_ASK_NOT_FOUND: &str = "UI_ASK_NOT_FOUND";
const INVALID_UI_ASK_ANSWER: &str = "INVALID_UI_ASK_ANSWER";

/// The interactive UI asks waiting on the user in this conversation, oldest
/// first.
#[utoipa::path(get, path = "/api/features/{feature_id}/ui-asks",
    params(("feature_id" = i64, Path,)),
    responses((status = 200, body = Vec<UiAskDto>)))]
pub async fn list_feature_ui_asks(
    State(state): State<ConversationsContext>,
    Path(feature_id): Path<i64>,
) -> Json<Vec<UiAskDto>> {
    Json(state.ui_asks.pending_for_feature(feature_id))
}

/// Answer (or dismiss) a pending ask; the waiting agent's tool call returns
/// with it.
#[utoipa::path(post, path = "/api/features/{feature_id}/ui-asks/{request_id}",
    params(("feature_id" = i64, Path,), ("request_id" = String, Path,)),
    request_body = UiAskAnswerRequest,
    responses(
        (status = 204, description = "Answer delivered to the waiting agent"),
        (status = 400, description = "INVALID_UI_ASK_ANSWER"),
        (status = 404, description = "UI_ASK_NOT_FOUND")
    ))]
pub async fn answer_feature_ui_ask(
    State(state): State<ConversationsContext>,
    Path((feature_id, request_id)): Path<(i64, String)>,
    payload: Result<Json<UiAskAnswerRequest>, JsonRejection>,
) -> Result<StatusCode, AppError> {
    let Json(answer) = payload.map_err(|rejection| invalid_answer(rejection.body_text()))?;
    let result = answer_result(answer).map_err(invalid_answer)?;
    state
        .ui_asks
        .answer(feature_id, &request_id, result)
        .map_err(|_| {
            AppError::coded(
                StatusCode::NOT_FOUND,
                UI_ASK_NOT_FOUND,
                "This question is no longer waiting for an answer.",
            )
        })?;
    Ok(StatusCode::NO_CONTENT)
}

fn invalid_answer(message: String) -> AppError {
    AppError::coded(StatusCode::BAD_REQUEST, INVALID_UI_ASK_ANSWER, message)
}

pub fn ui_asks_router() -> Router<ConversationsContext> {
    Router::new()
        .route(
            "/api/features/{feature_id}/ui-asks",
            get(list_feature_ui_asks),
        )
        .route(
            "/api/features/{feature_id}/ui-asks/{request_id}",
            post(answer_feature_ui_ask),
        )
}

#[cfg(test)]
mod tests {
    use axum::body::Body;
    use axum::http::Request;
    use serde_json::{json, Value};
    use tower::ServiceExt;

    use super::*;
    use crate::domain::ui_asks::{NewUiAsk, UiAskResult};

    async fn state() -> ConversationsContext {
        let pool = sqlx::SqlitePool::connect("sqlite::memory:").await.unwrap();
        ConversationsContext::quiet(pool)
    }

    async fn call(
        state: &ConversationsContext,
        method: &str,
        uri: &str,
        body: Option<Value>,
    ) -> (StatusCode, Value) {
        let request = Request::builder()
            .method(method)
            .uri(uri)
            .header("content-type", "application/json")
            .body(body.map_or_else(Body::empty, |body| Body::from(body.to_string())))
            .unwrap();
        let response = ui_asks_router()
            .with_state(state.clone())
            .oneshot(request)
            .await
            .unwrap();
        let status = response.status();
        let bytes = axum::body::to_bytes(response.into_body(), usize::MAX)
            .await
            .unwrap();
        let body = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        (status, body)
    }

    fn ask() -> NewUiAsk {
        NewUiAsk {
            session_id: 7,
            feature_id: 1,
            title: Some("Pick".into()),
            spec: json!({ "root": "main", "elements": {} }),
        }
    }

    #[tokio::test]
    async fn the_desktop_lists_and_answers_a_pending_ask() {
        let state = state().await;
        let (ticket, receiver) = state.ui_asks.register(ask());
        let request_id = ticket.request_id().to_string();

        let (status, listed) = call(&state, "GET", "/api/features/1/ui-asks", None).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(listed[0]["request_id"], request_id.as_str());
        assert_eq!(listed[0]["session_id"], 7);
        assert_eq!(listed[0]["title"], "Pick");
        assert_eq!(listed[0]["spec"]["root"], "main");

        let uri = format!("/api/features/1/ui-asks/{request_id}");
        let answer = json!({ "outcome": "submitted", "button": "approve", "values": { "engine": "sqlite" } });
        let (status, _) = call(&state, "POST", &uri, Some(answer.clone())).await;
        assert_eq!(status, StatusCode::NO_CONTENT);
        assert_eq!(
            receiver.await.unwrap(),
            UiAskResult::Submitted {
                button: Some("approve".into()),
                values: Some(json!({ "engine": "sqlite" })),
            }
        );

        let (status, body) = call(&state, "POST", &uri, Some(answer)).await;
        assert_eq!(status, StatusCode::NOT_FOUND);
        assert_eq!(body["code"], UI_ASK_NOT_FOUND);
    }

    #[tokio::test]
    async fn another_conversation_gets_not_found() {
        let state = state().await;
        let (ticket, _receiver) = state.ui_asks.register(ask());
        let uri = format!("/api/features/2/ui-asks/{}", ticket.request_id());

        let (status, body) = call(
            &state,
            "POST",
            &uri,
            Some(json!({ "outcome": "cancelled" })),
        )
        .await;

        assert_eq!(status, StatusCode::NOT_FOUND);
        assert_eq!(body["code"], UI_ASK_NOT_FOUND);
        let (_, listed) = call(&state, "GET", "/api/features/2/ui-asks", None).await;
        assert_eq!(listed, json!([]));
    }

    #[tokio::test]
    async fn malformed_answers_are_invalid() {
        let state = state().await;
        let (ticket, _receiver) = state.ui_asks.register(ask());
        let uri = format!("/api/features/1/ui-asks/{}", ticket.request_id());

        for answer in [
            json!({ "outcome": "maybe" }),
            json!({ "button": "approve" }),
            json!({ "outcome": "submitted", "values": [1, 2] }),
            json!({ "outcome": "submitted", "button": "x".repeat(101) }),
            json!({ "outcome": "submitted", "button": 3 }),
        ] {
            let (status, body) = call(&state, "POST", &uri, Some(answer.clone())).await;
            assert_eq!(status, StatusCode::BAD_REQUEST, "{answer}");
            assert_eq!(body["code"], INVALID_UI_ASK_ANSWER, "{answer}");
        }
        // Still pending after the refused answers.
        assert_eq!(state.ui_asks.pending_for_feature(1).len(), 1);
    }
}
