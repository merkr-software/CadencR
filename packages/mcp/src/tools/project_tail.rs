use serde_json::json;
use sqlx::FromRow;

use crate::context::McpContext;
use crate::tools::messages::{
    cap_message_content, messages_json, SessionMessages, DEFAULT_MAX_RETURNED_MESSAGE_CHARS,
};

const DEFAULT_LIMIT: i64 = 25;
const MAX_LIMIT: i64 = 50;

#[derive(FromRow)]
struct SessionScope {
    session_id: i64,
    project_id: i64,
}

pub async fn read_session_tail(
    ctx: &McpContext,
    args: &serde_json::Value,
) -> Result<serde_json::Value, String> {
    let project_id = current_project_id(ctx).await?;
    let session_id = args
        .get("session_id")
        .and_then(serde_json::Value::as_i64)
        .ok_or_else(|| "session_id is required".to_string())?;
    ensure_current_project_session(ctx, session_id, project_id).await?;

    let include_metadata = args
        .get("include_metadata")
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(false);
    let include_tool_details = args
        .get("include_tool_details")
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(false);
    let messages = SessionMessages::builder()
        .session_id(session_id)
        .after_message_id(after_message_id(args))
        .limit(limit(args))
        .build()
        .fetch(&ctx.read_pool)
        .await
        .map_err(|e| format!("Failed to read session tail: {e}"))?;
    let (messages, message_chars_returned, content_truncated) =
        cap_message_content(messages, DEFAULT_MAX_RETURNED_MESSAGE_CHARS);
    Ok(json!({
        "session_id": session_id,
        "project_id": project_id,
        "source_session_id": ctx.source_session_id,
        "message_chars_returned": message_chars_returned,
        "content_truncated": content_truncated,
        "messages": messages_json(&messages, include_metadata, include_tool_details),
        "next_cursor": messages.last().map(|message| json!({ "after_message_id": message.id }))
    }))
}

async fn current_project_id(ctx: &McpContext) -> Result<i64, String> {
    sqlx::query_scalar("SELECT project_id FROM features WHERE id = ?")
        .bind(ctx.feature_id)
        .fetch_optional(&ctx.read_pool)
        .await
        .map_err(|e| format!("Failed to resolve current project: {e}"))?
        .ok_or_else(|| format!("Feature {} does not belong to a project", ctx.feature_id))
}

async fn ensure_current_project_session(
    ctx: &McpContext,
    session_id: i64,
    project_id: i64,
) -> Result<(), String> {
    let scope: SessionScope = sqlx::query_as(
        "SELECT s.id AS session_id, f.project_id
         FROM agent_sessions s
         JOIN features f ON f.id = s.feature_id
         WHERE s.id = ? AND f.status <> 'provisional'",
    )
    .bind(session_id)
    .fetch_optional(&ctx.read_pool)
    .await
    .map_err(|e| format!("Failed to resolve session scope: {e}"))?
    .ok_or_else(|| format!("Session {session_id} was not found"))?;
    if scope.project_id != project_id {
        return Err(format!(
            "Session {} does not belong to current project {}",
            scope.session_id, project_id
        ));
    }
    Ok(())
}

fn after_message_id(args: &serde_json::Value) -> i64 {
    args.get("after_message_id")
        .and_then(serde_json::Value::as_i64)
        .unwrap_or(0)
}

fn limit(args: &serde_json::Value) -> i64 {
    args.get("limit")
        .and_then(serde_json::Value::as_i64)
        .unwrap_or(DEFAULT_LIMIT)
        .clamp(1, MAX_LIMIT)
}
