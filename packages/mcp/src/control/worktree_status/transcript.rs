//! The files a session's edit tools wrote, read from its transcript.

use futures::TryStreamExt;
use serde_json::Value;
use sqlx::{QueryBuilder, Sqlite, SqlitePool};

use crate::error::AppError;
use cadencr_agents::adapter::{written_paths, WrittenPath, FILE_WRITING_TOOL_NAMES};
use cadencr_conversations::sessions::models::FORKED_CONVERSATION_NOTE;

/// One file one tool call wrote.
#[derive(Debug)]
pub(super) struct Write {
    message_id: i64,
    pub(super) file: WrittenPath,
    pub(super) at: String,
}

impl Write {
    pub(super) fn new(message_id: i64, file: WrittenPath, at: String) -> Self {
        Self {
            message_id,
            file,
            at,
        }
    }
}

/// Every write of the session, sub-agents included, oldest first. Calls that
/// ended in an error wrote nothing, and what a fork copied from its source is
/// the source's work.
pub(super) async fn session_writes(
    pool: &SqlitePool,
    session_id: i64,
) -> Result<Vec<Write>, AppError> {
    let forked_at = forked_at(pool, session_id).await?;
    let mut query = writes_query(session_id, forked_at);
    // One row at a time: each holds the whole content of the file it wrote.
    let mut rows = query
        .build_query_as::<(i64, String, String, String)>()
        .fetch(pool);
    let mut writes = Vec::new();
    while let Some((message_id, tool, content, at)) = rows.try_next().await? {
        // A call still streaming its input names no file yet.
        let Ok(input) = serde_json::from_str::<Value>(&content) else {
            continue;
        };
        writes.extend(
            written_paths(&tool, &input)
                .into_iter()
                .map(|file| Write::new(message_id, file, at.clone())),
        );
    }
    // Stable: the files of one call keep its order.
    writes.sort_by_key(|write| write.message_id);
    Ok(writes)
}

/// Unordered on purpose: an `ORDER BY` makes SQLite walk every message of the
/// session by id, or sort the contents, instead of using the index on tool
/// names. `datetime()` reads both date formats a transcript can hold (imports
/// keep their provider's) and keeps the date index out of the way.
fn writes_query(session_id: i64, forked_at: Option<String>) -> QueryBuilder<Sqlite> {
    let mut query = QueryBuilder::<Sqlite>::new(
        "SELECT m.id, m.tool_name, m.content, m.created_at FROM agent_messages m
         WHERE m.message_type = 'tool_call' AND m.session_id = ",
    );
    query.push_bind(session_id).push(" AND m.tool_name IN (");
    let mut names = query.separated(", ");
    for name in FILE_WRITING_TOOL_NAMES {
        names.push_bind(name);
    }
    query.push(
        ") AND NOT EXISTS (
             SELECT 1 FROM agent_messages r
             WHERE r.session_id = m.session_id AND r.tool_use_id = m.tool_use_id
               AND r.message_type = 'tool_error')",
    );
    if let Some(forked_at) = forked_at {
        query
            .push(" AND datetime(m.created_at) > datetime(")
            .push_bind(forked_at)
            .push(")");
    }
    query
}

/// When the session's conversation was forked from another, if it was.
async fn forked_at(pool: &SqlitePool, session_id: i64) -> Result<Option<String>, AppError> {
    Ok(sqlx::query_scalar(
        "SELECT f.created_at FROM agent_sessions s
         JOIN features f ON f.id = s.feature_id
         JOIN agent_message_origins o
           ON o.message_id = (SELECT MIN(id) FROM agent_messages WHERE session_id = s.id)
         WHERE s.id = ? AND o.note = ?",
    )
    .bind(session_id)
    .bind(FORKED_CONVERSATION_NOTE)
    .fetch_optional(pool)
    .await?)
}

#[cfg(test)]
mod tests {
    use super::writes_query;
    use crate::shared::test_query_plan::{pools_without_and_with_message_stats, query_plan};

    #[tokio::test]
    async fn writes_are_found_by_tool_name_and_never_sorted_in_sqlite() {
        for pool in pools_without_and_with_message_stats().await {
            for forked_at in [None, Some("2026-01-01 10:00:00".to_string())] {
                let query = writes_query(1, forked_at);
                let plan = query_plan(&pool, query.sql().as_str()).await;
                assert!(
                    plan.contains("idx_agent_messages_session_type_tool"),
                    "{plan}"
                );
                assert!(!plan.contains("TEMP B-TREE"), "{plan}");
            }
        }
    }
}
