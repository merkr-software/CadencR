//! Shared transcript row insertion for lifecycle markers and stream content.

use super::INSERT_MESSAGE_SQL;

/// `pool` is any executor, so a transaction can write its marker rows too. A
/// user message's blobs are written and referred to under
/// [`references::writing`](crate::domain::blobs::references::writing), held
/// until its row is written: only a row already committed then keeps them,
/// so a user message with images is not written through a transaction (and
/// a caller never holds that lock around this call: a second hold in one
/// task waits forever behind a queued reclaim).
#[bon::builder]
pub(super) async fn insert_message<'e>(
    pool: impl sqlx::SqliteExecutor<'e>,
    session_id: i64,
    role: &str,
    content: &str,
    message_type: &str,
    tool_name: Option<&str>,
    tool_use_id: Option<&str>,
    parent_tool_use_id: Option<&str>,
    model: Option<&str>,
) -> Result<sqlx::sqlite::SqliteQueryResult, sqlx::Error> {
    // Only user-message image blocks have a desktop consumer that resolves
    // `cadencr-blob://`. Tool arguments/results may contain image-looking
    // strings as source code or protocol data and must remain byte-for-byte.
    let (offloaded, _writing) = if message_type == "user_message" {
        let writing = crate::domain::blobs::references::writing().await;
        let offloaded = crate::domain::blobs::offload_content_async(content).await;
        (offloaded, Some(writing))
    } else {
        (None, None)
    };
    let content = offloaded.as_deref().unwrap_or(content);

    sqlx::query(INSERT_MESSAGE_SQL)
        .bind(session_id)
        .bind(role)
        .bind(content)
        .bind(message_type)
        .bind(tool_name)
        .bind(tool_use_id)
        .bind(parent_tool_use_id)
        .bind(model)
        .execute(pool)
        .await
}
