/// One message of a transcript, as a read tool reports it.
#[derive(Debug, PartialEq, Eq, sqlx::FromRow)]
pub(crate) struct TranscriptText {
    pub(crate) id: i64,
    pub(crate) created_at: String,
    pub(crate) content: String,
}

pub(crate) async fn latest_assistant_text(
    pool: &sqlx::SqlitePool,
    session_id: i64,
) -> Result<Option<String>, sqlx::Error> {
    Ok(latest_assistant_text_through(pool, session_id, i64::MAX)
        .await?
        .map(|text| text.content))
}

pub(crate) async fn latest_assistant_text_through(
    pool: &sqlx::SqlitePool,
    session_id: i64,
    through: i64,
) -> Result<Option<TranscriptText>, sqlx::Error> {
    sqlx::query_as(
        "SELECT id, created_at, content FROM agent_messages
         WHERE session_id = ? AND id <= ?
           AND role = 'assistant' AND message_type = 'text' AND parent_tool_use_id IS NULL
         ORDER BY id DESC LIMIT 1",
    )
    .bind(session_id)
    .bind(through)
    .fetch_optional(pool)
    .await
}

/// The last error saved in the transcript after message `after`: how a turn
/// that failed without another word ended. A sub-agent's failure is its own.
pub(crate) async fn latest_error_after(
    pool: &sqlx::SqlitePool,
    session_id: i64,
    after: i64,
) -> Result<Option<TranscriptText>, sqlx::Error> {
    sqlx::query_as(
        "SELECT id, created_at, content FROM agent_messages
         WHERE session_id = ? AND id > ? AND message_type = 'error'
           AND parent_tool_use_id IS NULL
         ORDER BY id DESC LIMIT 1",
    )
    .bind(session_id)
    .bind(after)
    .fetch_optional(pool)
    .await
}

/// A top-level assistant text: its size in characters, and its content
/// when it was read (see [`recent_assistant_texts`]).
#[derive(Debug, PartialEq, Eq, sqlx::FromRow)]
pub(crate) struct RecentText {
    pub(crate) id: i64,
    pub(crate) chars: i64,
    pub(crate) content: Option<String>,
}

/// The top-level assistant texts of `session_id` after message `after`
/// through message `through`, oldest first. Each says how many characters it
/// has, but only the newest carry their content, back to just past `budget`
/// characters (at least that many bytes: a caller with a byte budget trims
/// what it gets). The rows of the range are still visited to size them.
pub(crate) async fn recent_assistant_texts(
    pool: &sqlx::SqlitePool,
    session_id: i64,
    after: i64,
    through: i64,
    budget: usize,
) -> Result<Vec<RecentText>, sqlx::Error> {
    sqlx::query_as(
        "WITH sized AS (
             SELECT id, length(content) AS chars FROM agent_messages
             WHERE session_id = ? AND id > ? AND id <= ?
               AND role = 'assistant' AND message_type = 'text' AND parent_tool_use_id IS NULL
         ), ranked AS (
             SELECT id, chars, COALESCE(SUM(chars) OVER (
                 ORDER BY id DESC ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS newer
             FROM sized
         )
         SELECT id, chars,
                CASE WHEN newer <= ? THEN (SELECT content FROM agent_messages m WHERE m.id = ranked.id)
                END AS content
         FROM ranked ORDER BY id",
    )
    .bind(session_id)
    .bind(after)
    .bind(through)
    .bind(i64::try_from(budget).unwrap_or(i64::MAX))
    .fetch_all(pool)
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn recent_texts_are_read_back_to_the_budget_and_all_sized() {
        let pool = crate::shared::test_db::migrated_pool().await;
        sqlx::raw_sql(
            "INSERT INTO projects (id, name, path) VALUES (1, 'p', '/tmp/p');
             INSERT INTO features (id, project_id, title, status, type)
             VALUES (1, 1, 'f', 'active', 'ws-session');
             INSERT INTO agent_sessions (id, feature_id, agent_type, status)
             VALUES (9, 1, 'session', 'running');
             INSERT INTO agent_messages (id, session_id, role, content, message_type, parent_tool_use_id)
             VALUES (1, 9, 'user', 'ask', 'user_message', NULL),
                    (2, 9, 'assistant', 'aaaa', 'text', NULL),
                    (3, 9, 'assistant', 'nested', 'text', 'toolu_1'),
                    (4, 9, 'assistant', 'bbbb', 'text', NULL),
                    (5, 9, 'assistant', 'cccc', 'text', NULL),
                    (6, 9, 'assistant', 'later', 'text', NULL);",
        )
        .execute(&pool)
        .await
        .unwrap();
        let texts = |budget| recent_assistant_texts(&pool, 9, 1, 5, budget);
        let text = |id, content: Option<&str>| RecentText {
            id,
            chars: 4,
            content: content.map(Into::into),
        };
        assert_eq!(
            texts(100).await.unwrap(),
            [
                text(2, Some("aaaa")),
                text(4, Some("bbbb")),
                text(5, Some("cccc"))
            ]
        );
        // Past 5 characters after two texts: the oldest is sized, not read.
        assert_eq!(
            texts(5).await.unwrap(),
            [text(2, None), text(4, Some("bbbb")), text(5, Some("cccc"))]
        );
    }
}
