use serde_json::json;
use sqlx::FromRow;

use crate::domain::mcp::context::McpContext;

const DEFAULT_LIMIT: i64 = 10;
const MAX_LIMIT: i64 = 50;
const DEFAULT_SNIPPET_CHARS: i64 = 300;
const MAX_SNIPPET_CHARS: i64 = 2_000;

#[derive(FromRow)]
struct ActivityRow {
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

pub async fn recent_activity(
    ctx: &McpContext,
    args: &serde_json::Value,
) -> Result<serde_json::Value, String> {
    let rows = query_recent_activity(ctx, limit(args), snippet_chars(args)).await?;
    Ok(json!({
        "activity": rows.into_iter().map(activity_json).collect::<Vec<_>>()
    }))
}

/// The newest `?2` messages, newest first.
///
/// `agent_messages` is far too large to sort, and its ids do not follow time
/// (an imported conversation has new ids and old dates). But the newest N
/// messages belong to the N sessions whose own newest message ranks highest:
/// a session past them has N newer messages before its first one. `latest`
/// ranks the sessions by that message, id included, because `created_at` only
/// has a resolution of a second. `newest` then takes from each session its
/// messages up to the N-th `created_at`, ties included, and keeps N of them.
/// Both steps read only the `(session_id, created_at DESC)` index; the message
/// rows, whose content can be large, are read for the final N alone.
///
/// Whatever the planner's statistics say, `CROSS JOIN` keeps the join order,
/// and `created_at >= ''` (always true) makes that index the best match among
/// the many that start with `session_id`.
const RECENT_ACTIVITY_SQL: &str = "
    WITH latest AS MATERIALIZED (
        SELECT s.id AS session_id,
               (SELECT m.created_at FROM agent_messages m
                WHERE m.session_id = s.id AND m.created_at >= ''
                ORDER BY m.created_at DESC LIMIT 1) AS last_at,
               (SELECT m.id FROM agent_messages m
                WHERE m.session_id = s.id AND m.created_at >= ''
                ORDER BY m.created_at DESC, m.id DESC LIMIT 1) AS last_id
        FROM agent_sessions s
        CROSS JOIN features f ON f.id = s.feature_id
        CROSS JOIN projects p ON p.id = f.project_id
        ORDER BY last_at DESC, last_id DESC
        LIMIT ?2
    ),
    newest AS MATERIALIZED (
        SELECT m.id, m.created_at
        FROM latest l
        CROSS JOIN agent_messages m
            ON m.session_id = l.session_id
           AND m.created_at >= COALESCE(
                   (SELECT nth.created_at FROM agent_messages nth
                    WHERE nth.session_id = l.session_id AND nth.created_at >= ''
                    ORDER BY nth.created_at DESC LIMIT 1 OFFSET ?2 - 1), '')
        ORDER BY m.created_at DESC, m.id DESC
        LIMIT ?2
    )
    SELECT m.id AS message_id, m.role, m.message_type,
           substr(m.content, 1, ?1) AS snippet, m.created_at,
           p.id AS project_id, p.name AS project_name, p.path AS project_path,
           f.id AS feature_id, f.title AS feature_title,
           s.id AS session_id, s.status, s.runtime_provider, s.model
    FROM newest n
    CROSS JOIN agent_messages m ON m.id = n.id
    CROSS JOIN agent_sessions s ON s.id = m.session_id
    CROSS JOIN features f ON f.id = s.feature_id
    CROSS JOIN projects p ON p.id = f.project_id
    ORDER BY n.created_at DESC, n.id DESC";

async fn query_recent_activity(
    ctx: &McpContext,
    limit: i64,
    snippet_chars: i64,
) -> Result<Vec<ActivityRow>, String> {
    sqlx::query_as(RECENT_ACTIVITY_SQL)
        .bind(snippet_chars)
        .bind(limit)
        .fetch_all(&ctx.read_pool)
        .await
        .map_err(|e| format!("Failed to read workspace recent activity: {e}"))
}

fn activity_json(row: ActivityRow) -> serde_json::Value {
    json!({
        "message": {
            "id": row.message_id,
            "role": row.role,
            "message_type": row.message_type,
            "created_at": row.created_at
        },
        "snippet": row.snippet,
        "project": { "id": row.project_id, "name": row.project_name, "path": row.project_path },
        "feature": { "id": row.feature_id, "title": row.feature_title },
        "session": {
            "id": row.session_id,
            "status": row.status,
            "provider": row.runtime_provider,
            "model": row.model
        }
    })
}

fn limit(args: &serde_json::Value) -> i64 {
    args.get("limit")
        .and_then(serde_json::Value::as_i64)
        .unwrap_or(DEFAULT_LIMIT)
        .clamp(1, MAX_LIMIT)
}

fn snippet_chars(args: &serde_json::Value) -> i64 {
    args.get("snippet_chars")
        .and_then(serde_json::Value::as_i64)
        .unwrap_or(DEFAULT_SNIPPET_CHARS)
        .clamp(1, MAX_SNIPPET_CHARS)
}

#[cfg(test)]
mod tests {
    use sqlx::{AssertSqlSafe, SqlitePool};

    use super::*;
    use crate::shared::test_query_plan::{
        assert_no_full_scan, forge_index_stats, migrated_pool, plan_details,
    };

    /// What the tool answers by definition: every message of a conversation
    /// that still has its project, sorted.
    const EVERY_MESSAGE_SORTED_SQL: &str = "
        SELECT m.id FROM agent_messages m
        JOIN agent_sessions s ON s.id = m.session_id
        JOIN features f ON f.id = s.feature_id
        JOIN projects p ON p.id = f.project_id
        ORDER BY m.created_at DESC, m.id DESC LIMIT ?";

    async fn session(pool: &SqlitePool, id: i64, feature_id: i64) {
        sqlx::query(
            "INSERT INTO agent_sessions (id, feature_id, agent_type, status)
             VALUES (?, ?, 'session', 'completed')",
        )
        .bind(id)
        .bind(feature_id)
        .execute(pool)
        .await
        .unwrap();
    }

    async fn message(pool: &SqlitePool, session_id: i64, created_at: &str) -> i64 {
        sqlx::query_scalar(
            "INSERT INTO agent_messages (session_id, role, content, created_at)
             VALUES (?, 'assistant', 'Some long answer', ?) RETURNING id",
        )
        .bind(session_id)
        .bind(created_at)
        .fetch_one(pool)
        .await
        .unwrap()
    }

    async fn project(pool: &SqlitePool) {
        sqlx::raw_sql(
            "PRAGMA foreign_keys = OFF;
             INSERT INTO projects (id, name, path) VALUES (1, 'Proj', '/tmp/proj');
             INSERT INTO features (id, project_id, title) VALUES (1, 1, 'Kept'), (2, 99, 'No project');",
        )
        .execute(pool)
        .await
        .unwrap();
    }

    async fn recent(pool: &SqlitePool, limit: i64) -> Vec<i64> {
        let ctx = McpContext::builder()
            .read_pool(pool.clone())
            .feature_id(1)
            .build();
        query_recent_activity(&ctx, limit, 4)
            .await
            .unwrap()
            .into_iter()
            .inspect(|row| assert_eq!(row.snippet, "Some"))
            .map(|row| row.message_id)
            .collect()
    }

    #[tokio::test]
    async fn the_newest_messages_come_by_date_whatever_their_ids_and_sessions() {
        let pool = migrated_pool().await;
        project(&pool).await;
        // Sessions 1-5: interleaved, several messages per second within and
        // across sessions, so every limit cuts through ties.
        for id in 1..=5 {
            session(&pool, id, 1).await;
        }
        for step in 0..60_i64 {
            let at = format!("2026-12-20 10:00:{:02}", step / 7);
            message(&pool, step * step % 5 + 1, &at).await;
        }
        // Imported last: the highest ids, the oldest dates.
        session(&pool, 6, 1).await;
        for second in 0..60 {
            message(&pool, 6, &format!("2025-01-01 00:00:{second:02}")).await;
        }
        // Newest of all, but its conversation has no project.
        session(&pool, 7, 2).await;
        message(&pool, 7, "2026-12-21 00:00:00").await;
        // No message at all.
        session(&pool, 8, 1).await;

        for limit in 1..=MAX_LIMIT {
            let expected: Vec<i64> = sqlx::query_scalar(EVERY_MESSAGE_SORTED_SQL)
                .bind(limit)
                .fetch_all(&pool)
                .await
                .unwrap();
            assert_eq!(expected.len() as i64, limit);
            assert_eq!(recent(&pool, limit).await, expected, "limit {limit}");
        }
    }

    /// More sessions than slots end in the same second: the ones holding the
    /// highest message ids win, not the ones the index lists first.
    #[tokio::test]
    async fn sessions_tied_at_the_limit_are_ranked_by_message_id() {
        let pool = migrated_pool().await;
        project(&pool).await;
        let mut newest_first = Vec::new();
        for id in [3, 1, 4, 2] {
            session(&pool, id, 1).await;
            newest_first.insert(0, message(&pool, id, "2026-12-20 10:00:00").await);
        }
        for limit in 1..=4 {
            assert_eq!(
                recent(&pool, limit).await,
                newest_first[..limit as usize],
                "limit {limit}"
            );
        }
    }

    async fn plan(pool: &SqlitePool) -> String {
        let sql = format!("EXPLAIN QUERY PLAN {RECENT_ACTIVITY_SQL}");
        let rows: Vec<(i64, i64, i64, String)> = sqlx::query_as(AssertSqlSafe(sql))
            .bind(DEFAULT_SNIPPET_CHARS)
            .bind(MAX_LIMIT)
            .fetch_all(pool)
            .await
            .unwrap();
        plan_details(&rows)
    }

    fn assert_index_only(details: &str) {
        // The sessions are walked on purpose; `l` and `n` are the CTEs.
        assert_no_full_scan(details, &["s", "l", "n"]);
        let covering = details
            .matches("USING COVERING INDEX idx_agent_messages_session_created")
            .count();
        assert_eq!(covering, 4, "{details}");
        assert!(
            details.contains("SEARCH m USING INTEGER PRIMARY KEY"),
            "{details}"
        );
    }

    #[tokio::test]
    async fn only_the_sessions_are_scanned_and_messages_come_from_the_index() {
        let pool = migrated_pool().await;
        assert_index_only(&plan(&pool).await);

        // Statistics of a large database, where every other index on
        // `session_id` looks more selective than the right one.
        forge_index_stats(
            &pool,
            "agent_messages",
            &[
                ("idx_agent_messages_session_type_tool", "3400000 40 15 5"),
                ("idx_agent_messages_session_tool_use", "3400000 40 2"),
                ("idx_agent_messages_session_id_desc", "3400000 40 1"),
                ("idx_agent_messages_session_created", "3400000 400 2"),
            ],
        )
        .await;
        assert_index_only(&plan(&pool).await);
        forge_index_stats(
            &pool,
            "agent_messages",
            &[("idx_agent_messages_session_role_created", "3400000 40 15 2")],
        )
        .await;
        assert_index_only(&plan(&pool).await);
    }
}
