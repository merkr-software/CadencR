use serde_json::{json, Value};

use super::{source_request, McpContext, McpControlClient};
use crate::domain::mcp::control::ASK_UI_ENDPOINT;
use crate::domain::ui_asks::{normalize_title, validate_spec};

const TOOL_NAME: &str = "project_ask_ui";

const NO_CONVERSATION: &str = "project_ask_ui only works inside a CadencR conversation: this \
     MCP server has no source session to show the question in.";

/// Relay `project_ask_ui` to the service and wait, with no timeout, for the
/// user's answer: the service ends the wait itself (answer, Stop, timeout).
pub(crate) async fn ask_ui(args: &Value, ctx: &McpContext) -> Result<Value, String> {
    let request = ask_request(args, ctx)?;
    ask_ui_with_client(request, ctx.control()?.clone()).await
}

async fn ask_ui_with_client(request: Value, client: McpControlClient) -> Result<Value, String> {
    client.post_json(ASK_UI_ENDPOINT, request).await
}

/// The control request for `args`, checked here so a malformed spec fails the
/// call at once instead of after a round trip.
fn ask_request(args: &Value, ctx: &McpContext) -> Result<Value, String> {
    // The shared message names a missing source session id; the agent is
    // better served by where the tool works.
    let mut request = source_request(ctx, TOOL_NAME).map_err(|_| NO_CONVERSATION.to_string())?;
    let spec = args
        .get("spec")
        .ok_or_else(|| "Missing required parameter: spec".to_string())?;
    validate_spec(spec)?;
    let title = match args.get("title") {
        None | Some(Value::Null) => None,
        Some(Value::String(title)) => normalize_title(Some(title))?,
        Some(_) => return Err("`title` must be a string".to_string()),
    };
    request["title"] = json!(title);
    request["spec"] = spec.clone();
    Ok(request)
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use axum::{extract::State, routing::post, Json, Router};
    use serde_json::json;
    use sqlx::sqlite::SqlitePoolOptions;
    use tokio::net::TcpListener;
    use tokio::sync::Mutex;

    use super::*;

    async fn ctx(source_session_id: Option<i64>) -> McpContext {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        McpContext::builder()
            .read_pool(pool)
            .feature_id(42)
            .maybe_source_session_id(source_session_id)
            .build()
    }

    fn spec() -> Value {
        json!({ "root": "main", "elements": { "main": { "type": "Text", "props": { "text": "hi" }, "children": [] } } })
    }

    #[tokio::test]
    async fn the_request_carries_the_source_and_a_trimmed_title() {
        let request = ask_request(
            &json!({ "spec": spec(), "title": "  Pick one " }),
            &ctx(Some(777)).await,
        )
        .unwrap();
        assert_eq!(
            request,
            json!({ "source_feature_id": 42, "source_session_id": 777, "title": "Pick one", "spec": spec() })
        );
        let untitled = ask_request(&json!({ "spec": spec() }), &ctx(Some(777)).await).unwrap();
        assert!(untitled["title"].is_null());
    }

    #[tokio::test]
    async fn malformed_arguments_fail_before_any_request() {
        let ctx = ctx(Some(777)).await;
        for (args, needle) in [
            (json!({}), "Missing required parameter: spec"),
            (json!({ "spec": "```cadencr-ui" }), "must be a JSON object"),
            (json!({ "spec": { "elements": {} } }), "`spec.root`"),
            (json!({ "spec": { "root": "main" } }), "`spec.elements`"),
            (
                json!({ "spec": spec(), "title": 3 }),
                "`title` must be a string",
            ),
            (
                json!({ "spec": spec(), "title": "x".repeat(201) }),
                "longer than 200",
            ),
            (
                json!({ "spec": { "root": "main", "elements": { "big": "x".repeat(70_000) } } }),
                "limit is 65536",
            ),
        ] {
            let error = ask_request(&args, &ctx).unwrap_err();
            assert!(error.contains(needle), "{args}: {error}");
        }
    }

    #[tokio::test]
    async fn outside_a_conversation_it_says_so() {
        let error = ask_request(&json!({ "spec": spec() }), &ctx(None).await).unwrap_err();
        assert!(error.contains("only works inside a CadencR conversation"));
    }

    #[tokio::test]
    async fn the_services_outcome_is_the_tool_result() {
        let captured = Arc::new(Mutex::new(None));
        let app =
            Router::new()
                .route(
                    ASK_UI_ENDPOINT,
                    post(
                        |State(captured): State<Arc<Mutex<Option<Value>>>>,
                         Json(body): Json<Value>| async move {
                            *captured.lock().await = Some(body);
                            Json(json!({ "outcome": "cancelled", "reason": "user" }))
                        },
                    ),
                )
                .with_state(captured.clone());
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let client = McpControlClient::from_env_values(Some(url), Some("secret".into())).unwrap();
        let request = ask_request(&json!({ "spec": spec() }), &ctx(Some(777)).await).unwrap();

        let result = ask_ui_with_client(request.clone(), client).await.unwrap();

        assert_eq!(result, json!({ "outcome": "cancelled", "reason": "user" }));
        assert_eq!(captured.lock().await.take(), Some(request));
    }
}
