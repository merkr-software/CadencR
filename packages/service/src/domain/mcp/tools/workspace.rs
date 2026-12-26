use std::sync::Arc;

use rmcp::model::CallToolResult;
use serde_json::json;
use sqlx::{FromRow, QueryBuilder, Sqlite, SqlitePool};

use crate::domain::mcp::archive_tool::ArchiveTool;
use crate::domain::mcp::context::McpContext;
use crate::domain::mcp::control_grant::McpControlServer;
use crate::domain::mcp::read_audit::{audited, is_read_tool};
use crate::domain::mcp::settings_tool::SettingsTool;
use crate::domain::mcp::tools::helpers::{error_result, require_i64, text_result};
use crate::domain::mcp::tools::message_search::{SearchScope, MATCHED_ID, MATCHED_MESSAGES};
use crate::domain::mcp::tools::messages::{
    cap_message_content, fts_literal_query, messages_json, SessionMessages,
    DEFAULT_MAX_RETURNED_MESSAGE_CHARS, TOOL_RESULTS_NOT_INDEXED,
};
use crate::domain::mcp::tools::project_control;
use crate::domain::mcp::tools::workspace_args::{
    cursor_before_message_id, i64_array, limit_from_args, push_string_filter,
    snippet_chars_from_args, string_array, trimmed_string,
};
use crate::domain::mcp::tools::{
    session_graph, session_outcomes, workspace_activity, workspace_conversations,
    workspace_projects,
};

const DEFAULT_UNQUERIED_WINDOW_DAYS: i64 = 30;
const WORKSPACE_MCP_ENABLED_SETTING_KEY: &str = "workspace_mcp_enabled";
const WORKSPACE_MCP_MAX_RESULT_CHARS_SETTING_KEY: &str = "workspace_mcp_max_result_chars";

#[derive(FromRow)]
struct SessionReadRow {
    project_id: i64,
    project_name: String,
    project_path: String,
    feature_id: i64,
    feature_title: String,
    feature_label: Option<String>,
    archived: bool,
    session_id: i64,
    status: String,
    agent_type: Option<String>,
    runtime_provider: Option<String>,
    model: Option<String>,
    started_at: Option<String>,
}

#[derive(FromRow)]
struct SearchRow {
    message_id: i64,
    role: String,
    message_type: String,
    snippet: String,
    created_at: String,
    project_id: i64,
    project_name: String,
    project_path: String,
    feature_id: i64,
    feature_title: String,
    session_id: i64,
    status: String,
    runtime_provider: Option<String>,
    model: Option<String>,
}

pub async fn run_workspace_tool(
    name: &str,
    args: serde_json::Value,
    ctx: Arc<McpContext>,
) -> CallToolResult {
    match crate::domain::workspace::repository::setting_enabled_by_default(
        WORKSPACE_MCP_ENABLED_SETTING_KEY,
    ) {
        Ok(true) => {}
        Ok(false) => return error_result(
            "cadencr-workspace tools are disabled; set workspace_mcp_enabled=true to allow them",
        ),
        Err(error) => return error_result(&format!("{}: {error}", error.code())),
    }
    let started_at = std::time::Instant::now();
    let result = match name {
        "workspace_list_projects" => workspace_projects::list_projects(&ctx).await,
        "workspace_read_session" => read_session(&ctx, &args).await,
        "workspace_read_sessions" => read_sessions(&ctx, &args).await,
        "workspace_read_session_outcomes" => {
            session_outcomes::workspace_outcomes(&ctx, &args, workspace_result_char_cap()).await
        }
        "workspace_session_graph" => session_graph::session_graph(&ctx, &args).await,
        "workspace_recent_activity" => workspace_activity::recent_activity(&ctx, &args).await,
        "workspace_list_conversations" => {
            workspace_conversations::list_conversations(&ctx, &args).await
        }
        "workspace_update_session" => project_control::update_session(&args, &ctx).await,
        "workspace_archive_session" => {
            project_control::archive_session(&args, &ctx, ArchiveTool::Workspace).await
        }
        "workspace_unarchive_session" => project_control::unarchive_session(&args, &ctx).await,
        "workspace_send_session_message" => {
            project_control::send_workspace_session_message(&args, &ctx).await
        }
        "workspace_get_settings" => {
            project_control::get_settings(&args, &ctx, SettingsTool::Workspace).await
        }
        "workspace_update_settings" => {
            project_control::update_settings(&args, &ctx, SettingsTool::Workspace).await
        }
        _ => Err(format!("Unknown tool: {name}")),
    };
    let result = if is_read_tool(McpControlServer::Workspace, name) {
        audited(
            McpControlServer::Workspace,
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

fn workspace_result_char_cap() -> usize {
    crate::domain::settings_store::global_get(WORKSPACE_MCP_MAX_RESULT_CHARS_SETTING_KEY)
        .and_then(|value| value.parse::<usize>().ok())
        .filter(|value| *value > 0)
        .map(|value| value.min(DEFAULT_MAX_RETURNED_MESSAGE_CHARS))
        .unwrap_or(DEFAULT_MAX_RETURNED_MESSAGE_CHARS)
}

async fn read_sessions(
    ctx: &McpContext,
    args: &serde_json::Value,
) -> Result<serde_json::Value, String> {
    let mut search = SessionSearch::from_args(args);
    let applied_recent_window_days = (search.query.is_none() && search.created_after.is_none())
        .then(|| {
            let window = chrono::Duration::days(DEFAULT_UNQUERIED_WINDOW_DAYS);
            search.created_after = Some((chrono::Utc::now() - window).to_rfc3339());
            DEFAULT_UNQUERIED_WINDOW_DAYS
        });
    let rows = search
        .fetch(&ctx.read_pool)
        .await
        .map_err(|e| format!("Failed to search workspace sessions: {e}"))?;
    let next_cursor = rows
        .last()
        .map(|row| json!({ "before_message_id": row.message_id }));
    Ok(json!({
        "results": rows.into_iter().map(search_json).collect::<Vec<_>>(),
        "applied_recent_window_days": applied_recent_window_days,
        "next_cursor": next_cursor,
        "search_scope": search.query.as_deref().map(|_| TOOL_RESULTS_NOT_INDEXED),
    }))
}

/// The messages `workspace_read_sessions` returns, newest first; only those
/// matching `query` (see [`fts_literal_query`]) when there is one.
struct SessionSearch {
    query: Option<String>,
    scope: SearchScope,
    roles: Vec<String>,
    message_types: Vec<String>,
    tool_names: Vec<String>,
    created_after: Option<String>,
    created_before: Option<String>,
    before_message_id: Option<i64>,
    limit: i64,
    snippet_chars: i64,
}

impl SessionSearch {
    fn from_args(args: &serde_json::Value) -> Self {
        Self {
            query: trimmed_string(args, "query").and_then(|value| fts_literal_query(&value)),
            scope: SearchScope::builder()
                .project_ids(i64_array(args, "project_ids"))
                .providers(string_array(args, "providers"))
                .models(string_array(args, "models"))
                .statuses(string_array(args, "statuses"))
                .build(),
            roles: string_array(args, "roles"),
            message_types: string_array(args, "message_types"),
            tool_names: string_array(args, "tool_names"),
            created_after: trimmed_string(args, "created_after"),
            created_before: trimmed_string(args, "created_before"),
            before_message_id: cursor_before_message_id(args),
            limit: limit_from_args(args),
            snippet_chars: snippet_chars_from_args(args),
        }
    }

    async fn fetch(&self, pool: &SqlitePool) -> Result<Vec<SearchRow>, sqlx::Error> {
        let mut builder = self.select(pool).await?;
        builder.build_query_as().fetch_all(pool).await
    }

    async fn select(&self, pool: &SqlitePool) -> Result<QueryBuilder<Sqlite>, sqlx::Error> {
        let mut builder = QueryBuilder::new(
            "SELECT m.id AS message_id, m.role, m.message_type, substr(m.content, 1, ",
        );
        builder.push_bind(self.snippet_chars).push(
            ") AS snippet, m.created_at, p.id AS project_id, p.name AS project_name,
             p.path AS project_path, f.id AS feature_id, f.title AS feature_title,
             s.id AS session_id, s.status, s.runtime_provider, s.model
             FROM ",
        );
        let (messages, join, message_id) = if self.query.is_some() {
            (MATCHED_MESSAGES, " CROSS JOIN ", MATCHED_ID)
        } else {
            ("agent_messages m", " JOIN ", "m.id")
        };
        builder.push(messages);
        for owner in [
            "agent_sessions s ON s.id = m.session_id",
            "features f ON f.id = s.feature_id",
            "projects p ON p.id = f.project_id",
        ] {
            builder.push(join).push(owner);
        }
        builder.push(" WHERE 1 = 1");
        self.scope.push_filter(&mut builder);
        if let Some(query) = self.query.clone() {
            builder
                .push(" AND agent_messages_fts MATCH ")
                .push_bind(query);
            self.scope.push_messages_if_few(&mut builder, pool).await?;
        }
        if let Some(before_message_id) = self.before_message_id {
            builder.push(" AND ").push(message_id);
            builder.push(" < ").push_bind(before_message_id);
        }
        if let Some(created_after) = self.created_after.clone() {
            builder
                .push(" AND m.created_at >= ")
                .push_bind(created_after);
        }
        if let Some(created_before) = self.created_before.clone() {
            builder
                .push(" AND m.created_at < ")
                .push_bind(created_before);
        }
        push_string_filter(&mut builder, "m.role", &self.roles);
        push_string_filter(&mut builder, "m.message_type", &self.message_types);
        push_string_filter(&mut builder, "m.tool_name", &self.tool_names);
        builder.push(" ORDER BY ").push(message_id);
        builder.push(" DESC LIMIT ").push_bind(self.limit);
        Ok(builder)
    }
}

fn search_json(row: SearchRow) -> serde_json::Value {
    json!({
        "message": { "id": row.message_id, "role": row.role, "message_type": row.message_type, "created_at": row.created_at },
        "snippet": row.snippet,
        "project": { "id": row.project_id, "name": row.project_name, "path": row.project_path },
        "feature": { "id": row.feature_id, "title": row.feature_title },
        "session": { "id": row.session_id, "status": row.status, "provider": row.runtime_provider, "model": row.model }
    })
}

async fn read_session(
    ctx: &McpContext,
    args: &serde_json::Value,
) -> Result<serde_json::Value, String> {
    let session_id = require_i64(args, "session_id")?;
    let limit = limit_from_args(args);
    let after_message_id = args
        .get("after_message_id")
        .and_then(serde_json::Value::as_i64)
        .unwrap_or(0);
    let before_message_id = args
        .get("before_message_id")
        .and_then(serde_json::Value::as_i64);
    let query = trimmed_string(args, "query").and_then(|value| fts_literal_query(&value));
    let roles = string_array(args, "roles");
    let message_types = string_array(args, "message_types");
    let include_metadata = args
        .get("include_metadata")
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(false);
    let session: SessionReadRow = sqlx::query_as(
        "SELECT p.id AS project_id, p.name AS project_name, p.path AS project_path,
                f.id AS feature_id, f.title AS feature_title, f.label AS feature_label,
                f.status = 'archived' AS archived, s.id AS session_id,
                s.status, s.agent_type, s.runtime_provider, s.model, s.started_at
         FROM agent_sessions s
         JOIN features f ON f.id = s.feature_id
         JOIN projects p ON p.id = f.project_id
         WHERE s.id = ?",
    )
    .bind(session_id)
    .fetch_optional(&ctx.read_pool)
    .await
    .map_err(|e| format!("Failed to read workspace session: {e}"))?
    .ok_or_else(|| format!("Session {session_id} was not found"))?;
    let messages = SessionMessages::builder()
        .session_id(session_id)
        .after_message_id(after_message_id)
        .maybe_before_message_id(before_message_id)
        .limit(limit)
        .maybe_query(query.as_deref())
        .roles(&roles)
        .message_types(&message_types)
        .build()
        .fetch(&ctx.read_pool)
        .await
        .map_err(|e| format!("Failed to read workspace session messages: {e}"))?;
    let (messages, message_chars_returned, content_truncated) =
        cap_message_content(messages, workspace_result_char_cap());
    Ok(json!({
        "project": { "id": session.project_id, "name": session.project_name, "path": session.project_path },
        "feature": {
            "id": session.feature_id, "title": session.feature_title,
            "label": session.feature_label, "archived": session.archived
        },
        "session": {
            "id": session.session_id, "status": session.status,
            "agent_type": session.agent_type, "provider": session.runtime_provider,
            "model": session.model, "started_at": session.started_at
        },
        "metadata_included": include_metadata,
        "message_chars_returned": message_chars_returned,
        "content_truncated": content_truncated,
        "messages": messages_json(&messages, include_metadata, true),
        // Only when a query narrowed the read: an unfiltered read returns tool
        // results normally, so the caveat would only confuse.
        "search_scope": query.as_deref().map(|_| TOOL_RESULTS_NOT_INDEXED),
        "next_cursor": messages.last().map(|message| json!({ "after_message_id": message.id }))
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::mcp::tools::message_search::tests::assert_walk_the_text_index;
    use crate::shared::test_db::migrated_pool;

    #[tokio::test]
    async fn a_workspace_search_walks_the_text_index_whatever_its_filters() {
        let pool = migrated_pool().await;
        let filtered = json!({
            "query": "needle",
            "project_ids": [901, 902],
            "providers": ["codex"],
            "models": ["m"],
            "statuses": ["completed"],
            "roles": ["assistant"],
            "message_types": ["tool_call"],
            "tool_names": ["Bash"],
            "created_after": "2026-01-01",
            "created_before": "2026-02-01",
            "cursor": { "before_message_id": 9 },
        });
        let mut searches = Vec::new();
        for args in [json!({ "query": "needle" }), filtered] {
            searches.push(SessionSearch::from_args(&args).select(&pool).await.unwrap());
        }
        assert_walk_the_text_index(&searches).await;
    }
}
