pub(crate) async fn latest_assistant_text(
    pool: &sqlx::SqlitePool,
    session_id: i64,
) -> Result<Option<String>, sqlx::Error> {
    Ok(latest_assistant_text_through(pool, session_id, i64::MAX)
        .await?
        .map(|(_, text)| text))
}

pub(crate) async fn latest_assistant_text_through(
    pool: &sqlx::SqlitePool,
    session_id: i64,
    through: i64,
) -> Result<Option<(i64, String)>, sqlx::Error> {
    sqlx::query_as(
        "SELECT id, content FROM agent_messages
         WHERE session_id = ? AND id <= ?
           AND role = 'assistant' AND message_type = 'text' AND parent_tool_use_id IS NULL
         ORDER BY id DESC LIMIT 1",
    )
    .bind(session_id)
    .bind(through)
    .fetch_optional(pool)
    .await
}
