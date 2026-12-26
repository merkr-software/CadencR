//! The desktop's side of a visual: fetch the version a tool call produced.

use axum::extract::{Json, Path, State};
use axum::routing::get;
use axum::Router;

use super::model::VisualVersionDto;
use super::{store, version_not_found};
use crate::domain::conversations::state::ConversationsContext;
use crate::error::AppError;

/// One version of an agent's HTML visual: the conversation renders the
/// `project_visual_create` / `project_visual_edit` call that produced it.
#[utoipa::path(get, path = "/api/visuals/{visual_id}/versions/{version}",
    params(("visual_id" = i64, Path,), ("version" = i64, Path,)),
    responses(
        (status = 200, body = VisualVersionDto),
        (status = 404, description = "VISUAL_VERSION_NOT_FOUND")
    ))]
pub async fn get_visual_version(
    State(state): State<ConversationsContext>,
    Path((visual_id, version)): Path<(i64, i64)>,
) -> Result<Json<VisualVersionDto>, AppError> {
    store::version(&state.read_pool, visual_id, version)
        .await?
        .map(Json)
        .ok_or_else(|| version_not_found(visual_id, version, None))
}

pub fn visuals_router() -> Router<ConversationsContext> {
    Router::new().route(
        "/api/visuals/{visual_id}/versions/{version}",
        get(get_visual_version),
    )
}

#[cfg(test)]
mod tests {
    use axum::body::Body;
    use axum::http::{Request, StatusCode};
    use serde_json::Value;
    use tower::ServiceExt;

    use super::*;
    use crate::domain::visual_artifacts::store::test_support::visual_pool;

    async fn get(state: &ConversationsContext, uri: &str) -> (StatusCode, Value) {
        let request = Request::builder().uri(uri).body(Body::empty()).unwrap();
        let response = visuals_router()
            .with_state(state.clone())
            .oneshot(request)
            .await
            .unwrap();
        let status = response.status();
        let bytes = axum::body::to_bytes(response.into_body(), usize::MAX)
            .await
            .unwrap();
        (
            status,
            serde_json::from_slice(&bytes).unwrap_or(Value::Null),
        )
    }

    #[tokio::test]
    async fn the_desktop_fetches_a_stored_version_or_gets_a_coded_404() {
        let pool = visual_pool().await;
        let visual_id = store::create_visual()
            .pool(&pool)
            .feature_id(42)
            .session_id(777)
            .title("Build times")
            .html("<p>v1</p>")
            .call()
            .await
            .unwrap();
        let state = ConversationsContext::quiet(pool);

        let (status, body) = get(&state, &format!("/api/visuals/{visual_id}/versions/1")).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body["visual_id"], visual_id);
        assert_eq!(body["version"], 1);
        assert_eq!(body["title"], "Build times");
        assert_eq!(body["html"], "<p>v1</p>");
        assert!(body["created_at"].as_str().is_some_and(|at| !at.is_empty()));

        for uri in [
            format!("/api/visuals/{visual_id}/versions/2"),
            "/api/visuals/999/versions/1".to_string(),
        ] {
            let (status, body) = get(&state, &uri).await;
            assert_eq!(status, StatusCode::NOT_FOUND, "{uri}");
            assert_eq!(body["code"], "VISUAL_VERSION_NOT_FOUND", "{uri}");
        }
    }
}
