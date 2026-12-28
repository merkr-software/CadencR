use super::super::scope::SessionScope;
use crate::error::AppError;
use crate::send_message_tool::SendMessageTool;
use crate::state::McpControlContext;

/// Against a conversation that keeps writing to others. The sessions it spawned
/// are its own work, as many as its user asked for: they do not count.
const MAX_SEND_MESSAGES_PER_SOURCE_PER_HOUR: i64 = 20;

pub(super) async fn ensure_send_budget(
    state: &McpControlContext,
    source: &SessionScope,
    target: &SessionScope,
    tool: SendMessageTool,
) -> Result<(), AppError> {
    if spawned_by(state, source, target).await? {
        return Ok(());
    }
    enforce_hourly_budget(state, source, tool).await
}

/// Hourly send-message budget for cross-machine `project_send_session_message`.
/// Sessions this conversation spawned on the peer do not spend its budget.
pub(crate) async fn ensure_peer_send_budget(
    state: &McpControlContext,
    source: &SessionScope,
    spawned: bool,
) -> Result<(), AppError> {
    if spawned {
        return Ok(());
    }
    enforce_hourly_budget(state, source, SendMessageTool::Project).await
}

async fn enforce_hourly_budget(
    state: &McpControlContext,
    source: &SessionScope,
    tool: SendMessageTool,
) -> Result<(), AppError> {
    let recent_send_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM mcp_tool_audit_log sent
         WHERE tool_name IN (?, ?)
           AND source_session_id = ?
           AND status = 'ok'
           AND created_at >= datetime('now', '-1 hour')
           AND NOT EXISTS (
               SELECT 1 FROM mcp_tool_audit_log spawn
               WHERE spawn.tool_name = 'project_spawn_session'
                 AND spawn.source_session_id = sent.source_session_id
                 AND spawn.target_session_id = sent.target_session_id)",
    )
    .bind(SendMessageTool::Project.tool_name())
    .bind(SendMessageTool::Workspace.tool_name())
    .bind(source.session_id)
    .fetch_one(&state.write_pool)
    .await?;
    if recent_send_count >= MAX_SEND_MESSAGES_PER_SOURCE_PER_HOUR {
        return Err(AppError::BadRequest(format!(
            "{} hourly limit exceeded for source session {}",
            tool.tool_name(),
            source.session_id
        )));
    }
    Ok(())
}

/// Read from the audit log: an agent can write a `spawned` link itself.
async fn spawned_by(
    state: &McpControlContext,
    source: &SessionScope,
    target: &SessionScope,
) -> Result<bool, AppError> {
    Ok(sqlx::query_scalar(
        "SELECT EXISTS (
             SELECT 1 FROM mcp_tool_audit_log
             WHERE tool_name = 'project_spawn_session'
               AND source_session_id = ? AND target_session_id = ?)",
    )
    .bind(source.session_id)
    .bind(target.session_id)
    .fetch_one(&state.write_pool)
    .await?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::control::scope::resolve_session_scope;

    #[tokio::test]
    async fn the_sessions_it_spawned_do_not_spend_the_senders_budget() {
        let pool = crate::shared::test_db::migrated_pool().await;
        sqlx::raw_sql(
            "INSERT INTO projects (id, name, path) VALUES (1, 'p', '/tmp/p');
             INSERT INTO features (id, project_id, title) VALUES (2, 1, 'Chair');
             INSERT INTO agent_sessions (id, feature_id, agent_type, status)
             VALUES (3, 2, 'session', 'running'), (4, 2, 'session', 'idle'), (5, 2, 'session', 'idle');
             INSERT INTO agent_session_links (source_session_id, target_session_id, link_type)
             VALUES (3, 5, 'spawned');
             INSERT INTO mcp_tool_audit_log
             (server_name, tool_name, source_session_id, target_session_id, status)
             VALUES ('cadencr-project', 'project_spawn_session', 3, 4, 'ok');",
        )
        .execute(&pool)
        .await
        .unwrap();
        let state = McpControlContext::quiet(pool.clone());
        let chair = resolve_session_scope(&pool, 3).await.unwrap();
        let member = resolve_session_scope(&pool, 4).await.unwrap();
        let stranger = resolve_session_scope(&pool, 5).await.unwrap();
        let tool = SendMessageTool::Project;
        let sent_to = |target: i64| {
            let pool = pool.clone();
            async move {
                for _ in 0..MAX_SEND_MESSAGES_PER_SOURCE_PER_HOUR {
                    sqlx::query(
                        "INSERT INTO mcp_tool_audit_log
                         (server_name, tool_name, source_session_id, target_session_id, status)
                         VALUES ('cadencr-project', ?, 3, ?, 'ok')",
                    )
                    .bind(tool.tool_name())
                    .bind(target)
                    .execute(&pool)
                    .await
                    .unwrap();
                }
            }
        };

        sent_to(4).await;
        ensure_send_budget(&state, &chair, &member, tool)
            .await
            .unwrap();
        ensure_send_budget(&state, &chair, &stranger, tool)
            .await
            .expect("messages to its members leave the budget untouched");

        sent_to(5).await;
        assert!(ensure_send_budget(&state, &chair, &stranger, tool)
            .await
            .is_err());
        ensure_send_budget(&state, &chair, &member, tool)
            .await
            .expect("a spent budget still lets the next round go out");
    }
}
