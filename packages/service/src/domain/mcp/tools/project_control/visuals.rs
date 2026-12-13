//! `project_visual_create`, `project_visual_edit` and `project_visual_read`:
//! checked here so a malformed call fails at once, then relayed to the
//! service, which stores the versions.

use serde_json::{json, Value};

use super::{source_request, McpContext};
use crate::domain::mcp::control::{
    VISUAL_CREATE_ENDPOINT, VISUAL_EDIT_ENDPOINT, VISUAL_READ_ENDPOINT,
};
use crate::domain::mcp::tools::helpers::require_i64;
use crate::domain::visual_artifacts::{check_edits, check_html, normalize_title, VisualEdit};

const NO_CONVERSATION: &str = "The project_visual_* tools only work inside a CadencR \
     conversation: this MCP server has no source session to show the visual in.";

pub(crate) async fn visual_create(args: &Value, ctx: &McpContext) -> Result<Value, String> {
    let request = create_request(args, ctx)?;
    relay(ctx, VISUAL_CREATE_ENDPOINT, request).await
}

pub(crate) async fn visual_edit(args: &Value, ctx: &McpContext) -> Result<Value, String> {
    let request = edit_request(args, ctx)?;
    relay(ctx, VISUAL_EDIT_ENDPOINT, request).await
}

pub(crate) async fn visual_read(args: &Value, ctx: &McpContext) -> Result<Value, String> {
    let request = read_request(args, ctx)?;
    relay(ctx, VISUAL_READ_ENDPOINT, request).await
}

/// Not retried: a retried create or edit after a lost answer would store a
/// second visual or version.
async fn relay(ctx: &McpContext, endpoint: &str, request: Value) -> Result<Value, String> {
    ctx.control()?
        .post_json_quick(endpoint, request)
        .await
        .map_err(String::from)
}

/// The caller's identity; the shared message names a missing source session
/// id, the agent is better served by where the tools work.
fn conversation_request(ctx: &McpContext, tool: &str) -> Result<Value, String> {
    source_request(ctx, tool).map_err(|_| NO_CONVERSATION.to_string())
}

fn create_request(args: &Value, ctx: &McpContext) -> Result<Value, String> {
    let mut request = conversation_request(ctx, "project_visual_create")?;
    let title = normalize_title(required_str(args, "title")?)?;
    let html = required_str(args, "html")?;
    check_html(html)?;
    request["title"] = json!(title);
    request["html"] = json!(html);
    Ok(request)
}

fn edit_request(args: &Value, ctx: &McpContext) -> Result<Value, String> {
    let mut request = conversation_request(ctx, "project_visual_edit")?;
    request["visual_id"] = json!(require_i64(args, "visual_id")?);
    request["base_version"] = json!(require_i64(args, "base_version")?);
    let edits = edits(args)?;
    check_edits(&edits)?;
    request["edits"] = json!(edits);
    request["title"] = match args.get("title") {
        None | Some(Value::Null) => Value::Null,
        Some(Value::String(title)) => json!(normalize_title(title)?),
        Some(_) => return Err("`title` must be a string".to_string()),
    };
    Ok(request)
}

fn read_request(args: &Value, ctx: &McpContext) -> Result<Value, String> {
    let mut request = conversation_request(ctx, "project_visual_read")?;
    request["visual_id"] = json!(require_i64(args, "visual_id")?);
    request["version"] = match args.get("version") {
        None | Some(Value::Null) => Value::Null,
        Some(_) => json!(require_i64(args, "version")?),
    };
    Ok(request)
}

fn required_str<'a>(args: &'a Value, key: &str) -> Result<&'a str, String> {
    match args.get(key) {
        Some(Value::String(value)) => Ok(value),
        Some(_) => Err(format!("`{key}` must be a string")),
        None => Err(format!("Missing required parameter: {key}")),
    }
}

/// `edits` as replacements, each named by its 1-based position when malformed.
fn edits(args: &Value) -> Result<Vec<VisualEdit>, String> {
    let items = args
        .get("edits")
        .ok_or_else(|| "Missing required parameter: edits".to_string())?
        .as_array()
        .ok_or_else(|| "`edits` must be an array of { old_text, new_text } objects".to_string())?;
    items
        .iter()
        .enumerate()
        .map(|(index, item)| {
            let text = |key: &str| {
                item.get(key)
                    .and_then(Value::as_str)
                    .map(str::to_string)
                    .ok_or_else(|| format!("edit {}: `{key}` must be a string", index + 1))
            };
            Ok(VisualEdit {
                old_text: text("old_text")?,
                new_text: text("new_text")?,
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use sqlx::sqlite::SqlitePoolOptions;
    use tokio::sync::Mutex;

    use super::super::tests::spawn_project_route;
    use super::*;
    use crate::domain::mcp::control_client::McpControlClient;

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

    fn edit_args(edits: Value) -> Value {
        json!({ "visual_id": 3, "base_version": 2, "edits": edits })
    }

    #[tokio::test]
    async fn requests_carry_the_source_and_the_checked_arguments() {
        let ctx = ctx(Some(777)).await;
        let create = create_request(&json!({ "title": "  Builds ", "html": "<p>x</p>" }), &ctx);
        assert_eq!(
            create.unwrap(),
            json!({ "source_feature_id": 42, "source_session_id": 777, "title": "Builds", "html": "<p>x</p>" })
        );
        let edit = edit_request(
            &json!({ "visual_id": 3, "base_version": 2, "title": "Renamed",
                     "edits": [{ "old_text": "a", "new_text": "" }] }),
            &ctx,
        );
        assert_eq!(
            edit.unwrap(),
            json!({ "source_feature_id": 42, "source_session_id": 777, "visual_id": 3,
                    "base_version": 2, "title": "Renamed",
                    "edits": [{ "old_text": "a", "new_text": "" }] })
        );
        let read = read_request(&json!({ "visual_id": 3 }), &ctx).unwrap();
        assert_eq!(read["visual_id"], 3);
        assert!(read["version"].is_null());
        assert_eq!(
            read_request(&json!({ "visual_id": 3, "version": 1 }), &ctx).unwrap()["version"],
            1
        );
    }

    #[tokio::test]
    async fn malformed_arguments_fail_before_any_request() {
        let ctx = ctx(Some(777)).await;
        for (args, needle) in [
            (
                json!({ "html": "<p>x</p>" }),
                "Missing required parameter: title",
            ),
            (
                json!({ "title": " ", "html": "<p>x</p>" }),
                "`title` must not be empty",
            ),
            (json!({ "title": "t" }), "Missing required parameter: html"),
            (
                json!({ "title": "t", "html": 3 }),
                "`html` must be a string",
            ),
            (
                json!({ "title": "t", "html": "x".repeat(600_000) }),
                "the limit is 524288",
            ),
        ] {
            let error = create_request(&args, &ctx).unwrap_err();
            assert!(error.contains(needle), "{args}: {error}");
        }
        let one = json!([{ "old_text": "a", "new_text": "b" }]);
        for (args, needle) in [
            (json!({ "base_version": 2, "edits": one }), "visual_id"),
            (json!({ "visual_id": 3, "edits": one }), "base_version"),
            (
                json!({ "visual_id": 3, "base_version": 2 }),
                "Missing required parameter: edits",
            ),
            (edit_args(json!("a -> b")), "must be an array"),
            (edit_args(json!([])), "send 1 to 64"),
            (
                edit_args(json!([{ "old_text": "a", "new_text": "b" }, { "old_text": "c" }])),
                "edit 2: `new_text` must be a string",
            ),
            (
                edit_args(json!([{ "old_text": "", "new_text": "b" }])),
                "edit 1: old_text is empty",
            ),
            (
                json!({ "visual_id": 3, "base_version": 2, "edits": one, "title": 4 }),
                "`title` must be a string",
            ),
        ] {
            let error = edit_request(&args, &ctx).unwrap_err();
            assert!(error.contains(needle), "{args}: {error}");
        }
        let error = read_request(&json!({ "visual_id": 3, "version": "latest" }), &ctx);
        assert!(error.unwrap_err().contains("version"));
    }

    #[tokio::test]
    async fn outside_a_conversation_every_tool_says_so() {
        let ctx = ctx(None).await;
        let one = edit_args(json!([{ "old_text": "a", "new_text": "b" }]));
        for error in [
            create_request(&json!({ "title": "t", "html": "<p>x</p>" }), &ctx),
            edit_request(&one, &ctx),
            read_request(&json!({ "visual_id": 3 }), &ctx),
        ] {
            assert!(error
                .unwrap_err()
                .contains("only work inside a CadencR conversation"));
        }
    }

    #[tokio::test]
    async fn the_services_answer_is_the_tool_result() {
        let captured = Arc::new(Mutex::new(None));
        let url = spawn_project_route(
            VISUAL_CREATE_ENDPOINT,
            json!({ "visual_id": 5, "version": 1 }),
            captured.clone(),
        )
        .await;
        let client = McpControlClient::from_env_values(Some(url), Some("secret".into())).unwrap();
        let ctx = McpContext::builder()
            .read_pool(ctx(None).await.read_pool)
            .feature_id(42)
            .source_session_id(777)
            .control(Ok(client))
            .build();

        let result = visual_create(&json!({ "title": "t", "html": "<p>x</p>" }), &ctx)
            .await
            .unwrap();

        assert_eq!(result, json!({ "visual_id": 5, "version": 1 }));
        let sent = captured.lock().await.take().unwrap();
        assert_eq!(sent["html"], "<p>x</p>");
        assert_eq!(sent["source_session_id"], 777);
    }
}
