use std::sync::Arc;

use rmcp::model::CallToolResult;
use serde_json::json;
use sqlx::{FromRow, QueryBuilder, Sqlite};

use crate::domain::agents::orchestration_skills::UI_CATALOG;
use crate::domain::mcp::context::McpContext;
use crate::domain::mcp::control_grant::McpControlServer;
use crate::domain::mcp::read_audit::{audited, is_read_tool};
use crate::domain::mcp::settings_tool::SettingsTool;
use crate::domain::mcp::tools::helpers::{error_result, require_i64, text_result};
use crate::domain::mcp::tools::messages::{
    cap_message_content, fts_literal_query, messages_json, MessageRow,
    DEFAULT_MAX_RETURNED_MESSAGE_CHARS, TOOL_RESULTS_NOT_INDEXED,
};
use crate::domain::mcp::tools::project_compare;
use crate::domain::mcp::tools::project_control;
use crate::domain::mcp::tools::project_list;
use crate::domain::mcp::tools::project_schedules;
use crate::domain::mcp::tools::project_search;
use crate::domain::mcp::tools::project_status;
use crate::domain::mcp::tools::project_tail;
use crate::domain::mcp::tools::project_worktree;

const DEFAULT_LIMIT: i64 = 50;
const MAX_LIMIT: i64 = 50;

#[derive(FromRow, serde::Serialize)]
pub(super) struct ProjectSummary {
    pub(super) id: i64,
    name: String,
    path: String,
}

#[derive(FromRow)]
struct SessionScopeRow {
    session_id: i64,
    project_id: i64,
}

#[derive(FromRow, serde::Serialize)]
struct ProjectSessionRow {
    id: i64,
    status: String,
    agent_type: Option<String>,
    runtime_provider: Option<String>,
    model: Option<String>,
    started_at: Option<String>,
    feature_id: i64,
    feature_title: String,
    worktree_path: Option<String>,
    worktree_reuse_branch: Option<String>,
}

pub async fn run_project_tool(
    name: &str,
    args: serde_json::Value,
    ctx: Arc<McpContext>,
) -> CallToolResult {
    // Plain markdown, not JSON: returned as is rather than as a quoted string.
    if name == "project_get_ui_catalog" {
        return text_result(UI_CATALOG);
    }
    let started_at = std::time::Instant::now();
    let result = match dispatch_project_query_tool(name, &ctx, &args).await {
        Some(result) => result,
        None => dispatch_project_control_tool(name, &ctx, &args).await,
    };
    let result = if is_read_tool(McpControlServer::Project, name) {
        audited(
            McpControlServer::Project,
            name,
            &args,
            &ctx,
            result,
            started_at,
        )
        .await
    } else {
        result
    };
    match result {
        Ok(value) => text_result(&value.to_string()),
        Err(error) => error_result(&error),
    }
}

async fn dispatch_project_query_tool(
    name: &str,
    ctx: &McpContext,
    args: &serde_json::Value,
) -> Option<Result<serde_json::Value, String>> {
    Some(match name {
        "project_list_sessions" => project_list::list_sessions(ctx, args).await,
        "project_read_session" if args.get("node").is_some() => {
            read_session_by_node(ctx, args).await
        }
        "project_read_session" => read_session(ctx, args).await,
        "project_get_session_status"
        | "project_list_pending_gates"
        | "project_respond_gate"
        | "project_send_session_message"
            if args.get("node").is_some() =>
        {
            project_control::run_peer_tool(name, args, ctx).await
        }
        "project_get_session_status" => project_status::get_session_status(ctx, args).await,
        "project_find_related_sessions" => project_search::find_related_sessions(ctx, args).await,
        "project_read_session_tail" => project_tail::read_session_tail(ctx, args).await,
        "project_get_worktree_status" => project_worktree::get_worktree_status(ctx, args).await,
        "project_compare_sessions" => project_compare::compare_sessions(ctx, args).await,
        "project_list_schedules" => project_schedules::list_schedules(ctx).await,
        _ => return None,
    })
}

async fn dispatch_project_control_tool(
    name: &str,
    ctx: &McpContext,
    args: &serde_json::Value,
) -> Result<serde_json::Value, String> {
    match name {
        "project_link_sessions" => project_control::link_sessions(args, ctx).await,
        "project_list_agent_providers" => project_control::list_agent_providers(args, ctx).await,
        "project_send_session_message" => project_control::send_session_message(args, ctx).await,
        "project_spawn_session" => project_control::spawn_session(args, ctx).await,
        "project_create_schedule" => project_control::create_schedule(args, ctx).await,
        "project_update_schedule" => project_control::update_schedule(args, ctx).await,
        "project_delete_schedule" => project_control::delete_schedule(args, ctx).await,
        "project_archive_session" => project_control::archive_session(args, ctx).await,
        "project_merge_session" => project_control::merge_session(args, ctx).await,
        "project_list_pending_gates" => project_control::list_pending_gates(args, ctx).await,
        "project_respond_gate" => project_control::respond_gate(args, ctx).await,
        "project_ask_ui" => project_control::ask_ui(args, ctx).await,
        "project_visual_create" => project_control::visual_create(args, ctx).await,
        "project_visual_edit" => project_control::visual_edit(args, ctx).await,
        "project_visual_read" => project_control::visual_read(args, ctx).await,
        "project_get_settings" => {
            project_control::get_settings(args, ctx, SettingsTool::Project).await
        }
        "project_update_settings" => {
            project_control::update_settings(args, ctx, SettingsTool::Project).await
        }
        _ => Err(format!("Unknown tool: {name}")),
    }
}

pub(super) async fn current_project(ctx: &McpContext) -> Result<ProjectSummary, String> {
    sqlx::query_as(
        "SELECT p.id, p.name, p.path
         FROM features f
         JOIN projects p ON p.id = f.project_id
         WHERE f.id = ?",
    )
    .bind(ctx.feature_id)
    .fetch_optional(&ctx.read_pool)
    .await
    .map_err(|e| format!("Failed to resolve current project: {e}"))?
    .ok_or_else(|| format!("Feature {} does not belong to a project", ctx.feature_id))
}

async fn session_scope(ctx: &McpContext, session_id: i64) -> Result<SessionScopeRow, String> {
    sqlx::query_as(
        "SELECT s.id AS session_id, f.project_id
         FROM agent_sessions s
         JOIN features f ON f.id = s.feature_id
         WHERE s.id = ?",
    )
    .bind(session_id)
    .fetch_optional(&ctx.read_pool)
    .await
    .map_err(|e| format!("Failed to resolve session scope: {e}"))?
    .ok_or_else(|| format!("Session {session_id} was not found"))
}

pub(super) async fn ensure_current_project_session(
    ctx: &McpContext,
    session_id: i64,
    project_id: i64,
) -> Result<(), String> {
    let scope = session_scope(ctx, session_id).await?;
    if scope.project_id != project_id {
        return Err(format!(
            "Session {} does not belong to current project {}",
            scope.session_id, project_id
        ));
    }
    Ok(())
}

fn session_json(row: ProjectSessionRow) -> serde_json::Value {
    json!({
        "id": row.id,
        "status": row.status,
        "agent_type": row.agent_type,
        "provider": row.runtime_provider,
        "model": row.model,
        "started_at": row.started_at,
        "feature": {
            "id": row.feature_id,
            "title": row.feature_title,
            "worktree_path": row.worktree_path,
            "branch": row.worktree_reuse_branch
        }
    })
}

fn limit_from_args(args: &serde_json::Value) -> i64 {
    args.get("limit")
        .and_then(serde_json::Value::as_i64)
        .unwrap_or(DEFAULT_LIMIT)
        .clamp(1, MAX_LIMIT)
}

fn string_array(args: &serde_json::Value, key: &str) -> Vec<String> {
    args.get(key)
        .and_then(serde_json::Value::as_array)
        .map(|values| {
            values
                .iter()
                .filter_map(serde_json::Value::as_str)
                .map(ToString::to_string)
                .collect()
        })
        .unwrap_or_default()
}

fn trimmed_string(args: &serde_json::Value, key: &str) -> Option<String> {
    args.get(key)
        .and_then(serde_json::Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(ToString::to_string)
}

fn push_string_filter(builder: &mut QueryBuilder<Sqlite>, column: &str, values: &[String]) {
    if values.is_empty() {
        return;
    }
    builder.push(" AND ").push(column).push(" IN (");
    for (index, value) in values.iter().enumerate() {
        if index > 0 {
            builder.push(", ");
        }
        builder.push_bind(value.clone());
    }
    builder.push(")");
}

/// `project_read_session` with `node` + `session_uuid`: a session of any
/// machine of the mesh, read by the service (it holds the machine's token).
async fn read_session_by_node(
    ctx: &McpContext,
    args: &serde_json::Value,
) -> Result<serde_json::Value, String> {
    let text = |key: &str| {
        args.get(key)
            .and_then(serde_json::Value::as_str)
            .map(str::to_string)
            .ok_or_else(|| format!("{key} is required to read a session with node"))
    };
    let (node, session_uuid) = (text("node")?, text("session_uuid")?);
    let mut rest = args.clone();
    if let Some(rest) = rest.as_object_mut() {
        for key in ["node", "session_uuid", "session_id"] {
            rest.remove(key);
        }
    }
    let source_session_id = project_control::require_source_session(ctx, "project_read_session")?;
    ctx.control()?
        .post_json(
            "/internal/mcp/project/read-peer-session",
            json!({
                "source_session_id": source_session_id,
                "node": node,
                "session_uuid": session_uuid,
                "args": rest,
            }),
        )
        .await
}

pub(crate) async fn read_session(
    ctx: &McpContext,
    args: &serde_json::Value,
) -> Result<serde_json::Value, String> {
    let project = current_project(ctx).await?;
    let session_id = require_i64(args, "session_id")?;
    ensure_current_project_session(ctx, session_id, project.id).await?;

    let limit = limit_from_args(args);
    let after_message_id = args
        .get("after_message_id")
        .and_then(serde_json::Value::as_i64)
        .unwrap_or(0);
    let before_message_id = args
        .get("before_message_id")
        .and_then(serde_json::Value::as_i64);
    let include_metadata = args
        .get("include_metadata")
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(false);
    let include_tool_details = args
        .get("include_tool_details")
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(false);
    let query = trimmed_string(args, "query").and_then(|value| fts_literal_query(&value));
    let roles = string_array(args, "roles");
    let message_types = string_array(args, "message_types");

    let session = sqlx::query_as::<_, ProjectSessionRow>(
        "SELECT
             s.id,
             s.status,
             s.agent_type,
             s.runtime_provider,
             s.model,
             s.started_at,
             f.id AS feature_id,
             f.title AS feature_title,
             wt.value AS worktree_path,
             rb.value AS worktree_reuse_branch
         FROM agent_sessions s
         JOIN features f ON f.id = s.feature_id
         LEFT JOIN feature_settings wt
             ON wt.feature_id = f.id AND wt.key = 'worktree_path'
         LEFT JOIN feature_settings rb
             ON rb.feature_id = f.id AND rb.key = 'worktree_reuse_branch'
         WHERE s.id = ?",
    )
    .bind(session_id)
    .fetch_one(&ctx.read_pool)
    .await
    .map_err(|e| format!("Failed to read session metadata: {e}"))?;

    let messages = query_session_messages()
        .ctx(ctx)
        .session_id(session_id)
        .after_message_id(after_message_id)
        .maybe_before_message_id(before_message_id)
        .limit(limit)
        .maybe_query(query.as_deref())
        .roles(&roles)
        .message_types(&message_types)
        .call()
        .await?;
    let (messages, message_chars_returned, content_truncated) =
        cap_message_content(messages, DEFAULT_MAX_RETURNED_MESSAGE_CHARS);

    let next_after = messages.last().map(|message| message.id);
    Ok(json!({
        "project": project,
        "source_session_id": ctx.source_session_id,
        "session": session_json(session),
        "metadata_included": include_metadata,
        "tool_details_included": include_tool_details,
        "message_chars_returned": message_chars_returned,
        "content_truncated": content_truncated,
        "messages": messages_json(&messages, include_metadata, include_tool_details),
        // Only when a query narrowed the read. Worth stating even with
        // `include_tool_details`: that expands rows once found, and a
        // tool_result can no longer be found by matching its text.
        "search_scope": query.as_deref().map(|_| TOOL_RESULTS_NOT_INDEXED),
        "next_cursor": next_after.map(|id| json!({ "after_message_id": id }))
    }))
}

#[bon::builder]
async fn query_session_messages(
    ctx: &McpContext,
    session_id: i64,
    after_message_id: i64,
    before_message_id: Option<i64>,
    limit: i64,
    query: Option<&str>,
    roles: &[String],
    message_types: &[String],
) -> Result<Vec<MessageRow>, String> {
    let mut builder = QueryBuilder::<Sqlite>::new(
        "SELECT m.id, m.role, m.message_type, m.content, m.tool_name, m.created_at,
                o.origin_kind, o.source_session_id, o.source_feature_id, o.source_project_id,
                o.source_message_id, o.note AS origin_note, o.created_at AS origin_created_at
         FROM ",
    );
    if query.is_some() {
        builder.push("agent_messages_fts JOIN agent_messages m ON m.id = agent_messages_fts.rowid");
    } else {
        builder.push("agent_messages m");
    }
    builder
        .push(" LEFT JOIN agent_message_origins o ON o.message_id = m.id")
        .push(" WHERE m.session_id = ")
        .push_bind(session_id)
        .push(" AND m.id > ")
        .push_bind(after_message_id);
    if let Some(before_message_id) = before_message_id {
        builder.push(" AND m.id < ").push_bind(before_message_id);
    }
    if let Some(query) = query {
        builder
            .push(" AND agent_messages_fts MATCH ")
            .push_bind(query);
    }
    push_string_filter(&mut builder, "m.role", roles);
    push_string_filter(&mut builder, "m.message_type", message_types);
    builder.push(" ORDER BY m.id ASC LIMIT ").push_bind(limit);
    builder
        .build_query_as()
        .fetch_all(&ctx.read_pool)
        .await
        .map_err(|e| format!("Failed to read session messages: {e}"))
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use axum::{extract::State, http::Uri, Json, Router};
    use serde_json::{json, Value};
    use sqlx::sqlite::SqlitePoolOptions;
    use tokio::net::TcpListener;
    use tokio::sync::Mutex;

    use super::run_project_tool;
    use crate::domain::mcp::context::McpContext;
    use crate::domain::mcp::control_client::McpControlClient;

    /// A context whose control client reaches a server that records every
    /// path it is asked for and answers `{}`.
    async fn recording_ctx() -> (Arc<McpContext>, Arc<Mutex<Vec<String>>>) {
        let paths = Arc::new(Mutex::new(Vec::new()));
        let app = Router::new()
            .fallback(
                |State(paths): State<Arc<Mutex<Vec<String>>>>, uri: Uri| async move {
                    paths.lock().await.push(uri.path().to_string());
                    Json(json!({}))
                },
            )
            .with_state(paths.clone());
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        let ctx = McpContext::builder()
            .read_pool(pool)
            .feature_id(42)
            .source_session_id(7)
            .control(McpControlClient::from_env_values(
                Some(url),
                Some("secret".into()),
            ))
            .build();
        (Arc::new(ctx), paths)
    }

    #[tokio::test]
    async fn a_session_tool_given_node_goes_to_the_other_machine() {
        let peer = json!({ "node": "n", "session_uuid": "u", "target_session_uuid": "u" });
        let cases: [(&str, Value, &str); 5] = [
            (
                "project_get_session_status",
                peer.clone(),
                "/internal/mcp/project/peer-session-status",
            ),
            (
                "project_list_pending_gates",
                peer.clone(),
                "/internal/mcp/project/peer-session-status",
            ),
            (
                "project_respond_gate",
                json!({ "node": "n", "session_uuid": "u", "request_id": "r", "decision": {} }),
                "/internal/mcp/project/respond-peer-gate",
            ),
            (
                "project_send_session_message",
                json!({ "node": "n", "target_session_uuid": "u", "message": "hi" }),
                "/internal/mcp/project/send-peer-message",
            ),
            (
                "project_list_pending_gates",
                json!({ "session_id": 3 }),
                "/internal/mcp/project/pending-gates",
            ),
        ];
        for (tool, args, path) in cases {
            let (ctx, paths) = recording_ctx().await;
            let result = run_project_tool(tool, args.clone(), ctx).await;
            assert_ne!(result.is_error, Some(true), "{tool} {args}");
            let paths = paths.lock().await;
            assert!(paths.iter().any(|p| p == path), "{tool} {args}: {paths:?}");
        }
    }

    #[tokio::test]
    async fn an_unknown_tool_is_refused_without_a_request() {
        let (ctx, paths) = recording_ctx().await;
        let result = run_project_tool("project_nope", json!({}), ctx).await;
        assert_eq!(result.is_error, Some(true));
        assert!(paths.lock().await.is_empty());
    }
}
