/// A terminal state replaces a pending or untracked one. A failed dispatch
/// also resolves delivery made unknown by a turn ending ahead of the failure.
/// A receipt may
/// also confirm a message that read as unknown or failed, except one whose
/// last dispatch failed: a Stop withdrew it, and until a retry dispatches it
/// again no agent can have received it.
pub async fn update_delivery_state(
    executor: impl sqlx::SqliteExecutor<'_>,
    session_id: i64,
    message_uuid: &str,
    state: &str,
) -> Result<bool, sqlx::Error> {
    let result = sqlx::query(
        "UPDATE agent_messages SET delivery_state = ?
         WHERE session_id = ? AND message_uuid = ?
           AND (delivery_state IS NULL OR delivery_state = 'pending_agent'
                OR (? = 'delivery_failed' AND delivery_state = 'delivery_unknown' AND EXISTS (
                    SELECT 1 FROM agent_message_dispatches d
                    WHERE d.message_id = agent_messages.id AND d.status = 'error'))
                OR (? = 'received_agent'
                    AND NOT (delivery_state = 'delivery_failed' AND EXISTS (
                        SELECT 1 FROM agent_message_dispatches d
                        WHERE d.message_id = agent_messages.id AND d.status = 'error'))))",
    )
    .bind(state)
    .bind(session_id)
    .bind(message_uuid)
    .bind(state)
    .bind(state)
    .execute(executor)
    .await?;
    Ok(result.rows_affected() == 1)
}

/// The agent took the message in, as it said itself: besides its state, the
/// message keeps how far the transcript had got (`received_through`), so
/// the answer to it leaves out what was written before. A receipt recovered
/// after a restart has no such point and goes through
/// [`update_delivery_state`].
pub async fn record_agent_receipt(
    pool: &sqlx::SqlitePool,
    session_id: i64,
    message_uuid: &str,
) -> Result<bool, sqlx::Error> {
    record_receipt_through(pool, session_id, message_uuid, None).await
}

/// A receipt that came only with the prompt's response, once the answer was
/// written: the point is where the transcript ended as the message was
/// sent ([`transcript_end`] then), not where it is now.
pub async fn record_answered_receipt(
    pool: &sqlx::SqlitePool,
    session_id: i64,
    message_uuid: &str,
    sent_through: i64,
) -> Result<bool, sqlx::Error> {
    record_receipt_through(pool, session_id, message_uuid, Some(sent_through)).await
}

/// The newest row of the session's transcript, if any.
pub async fn transcript_end(
    pool: &sqlx::SqlitePool,
    session_id: i64,
) -> Result<Option<i64>, sqlx::Error> {
    sqlx::query_scalar("SELECT MAX(id) FROM agent_messages WHERE session_id = ?")
        .bind(session_id)
        .fetch_one(pool)
        .await
}

/// The newest message the user (or a schedule in their name) sent the session;
/// 0 without any. A later one means the conversation moved on.
pub async fn last_user_message_id(
    pool: &sqlx::SqlitePool,
    session_id: i64,
) -> Result<i64, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT COALESCE(MAX(id), 0) FROM agent_messages
         WHERE session_id = ? AND message_type = 'user_message'",
    )
    .bind(session_id)
    .fetch_one(pool)
    .await
}

/// The receipt and its point (`through`, or the transcript's end) together;
/// a repeated receipt keeps the first point.
async fn record_receipt_through(
    pool: &sqlx::SqlitePool,
    session_id: i64,
    message_uuid: &str,
    through: Option<i64>,
) -> Result<bool, sqlx::Error> {
    let mut tx = pool.begin().await?;
    let received =
        update_delivery_state(&mut *tx, session_id, message_uuid, "received_agent").await?;
    if received {
        sqlx::query(
            "UPDATE agent_messages SET received_through = COALESCE(?3,
                 (SELECT MAX(id) FROM agent_messages WHERE session_id = ?1))
             WHERE session_id = ?1 AND message_uuid = ?2 AND received_through IS NULL",
        )
        .bind(session_id)
        .bind(message_uuid)
        .bind(through)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(received)
}

/// A retry dispatches a message that read as not delivered or unknown again.
pub async fn reopen_delivery(
    pool: &sqlx::SqlitePool,
    session_id: i64,
    message_uuid: &str,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE agent_messages SET delivery_state = 'pending_agent'
         WHERE session_id = ? AND message_uuid = ?
           AND delivery_state IN ('delivery_failed', 'delivery_unknown')",
    )
    .bind(session_id)
    .bind(message_uuid)
    .execute(pool)
    .await?;
    Ok(())
}

pub async fn resolve_pending_delivery_states(
    pool: &sqlx::SqlitePool,
    session_id: i64,
    state: &str,
) -> Result<u64, sqlx::Error> {
    Ok(sqlx::query(
        "UPDATE agent_messages SET delivery_state = ?
         WHERE session_id = ? AND delivery_state = 'pending_agent'",
    )
    .bind(state)
    .bind(session_id)
    .execute(pool)
    .await?
    .rows_affected())
}
