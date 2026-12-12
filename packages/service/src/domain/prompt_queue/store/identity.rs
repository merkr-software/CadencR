use super::{QueueOrigin, QueueRow};
use crate::error::AppError;

pub(crate) async fn has_source(
    pool: &sqlx::SqlitePool,
    session_id: i64,
    origin: QueueOrigin,
    message_uuid: &str,
) -> Result<bool, AppError> {
    Ok(sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM agent_session_prompt_queue
         WHERE session_id = ? AND origin_kind = ? AND source_message_uuid = ?)",
    )
    .bind(session_id)
    .bind(origin)
    .bind(message_uuid)
    .fetch_one(pool)
    .await?)
}

/// Keep the original request identity even after editing or cancelling the row.
pub(crate) async fn enqueue_deferred(
    pool: &sqlx::SqlitePool,
    session_id: i64,
    content: &str,
    message_uuid: &str,
) -> Result<bool, AppError> {
    Ok(insert_user(pool, session_id, content, message_uuid)
        .await?
        .is_some())
}

/// Insert first so SQLite serializes competing writers before the lookup.
/// Replays acknowledge the original intent, even after an edit or removal.
pub(crate) async fn enqueue_user(
    pool: &sqlx::SqlitePool,
    session_id: i64,
    content: &str,
    uuid: uuid::Uuid,
) -> Result<(QueueRow, bool), AppError> {
    let uuid = uuid.to_string();
    let mut tx = pool.begin().await?;
    let inserted = insert_user(&mut *tx, session_id, content, &uuid).await?;
    let result = match inserted {
        Some(row) => (row, true),
        None => {
            let row = sqlx::query_as(concat!(
                "SELECT ",
                columns!(),
                " FROM agent_session_prompt_queue
                 WHERE session_id = ? AND origin_kind = 'user' AND source_message_uuid = ?
                   AND COALESCE(original_content, content) = ?",
            ))
            .bind(session_id)
            .bind(uuid)
            .bind(content)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or_else(|| {
                AppError::Conflict("Message UUID already used for a different request.".into())
            })?;
            (row, false)
        }
    };
    tx.commit().await?;
    Ok(result)
}

async fn insert_user<'a>(
    executor: impl sqlx::Executor<'a, Database = sqlx::Sqlite>,
    session_id: i64,
    content: &str,
    message_uuid: &str,
) -> Result<Option<QueueRow>, AppError> {
    Ok(sqlx::query_as(concat!(
        "INSERT INTO agent_session_prompt_queue
            (session_id, content, source_message_uuid, message_uuid)
         SELECT ?1, ?2, ?3, CASE WHEN EXISTS (
             SELECT 1 FROM agent_session_prompt_queue
             WHERE session_id = ?1 AND origin_kind = 'session' AND message_uuid = ?3
         ) THEN ?4 ELSE ?3 END
         WHERE NOT EXISTS (
             SELECT 1 FROM agent_messages WHERE session_id = ?1 AND message_uuid = ?3
         ) ON CONFLICT(session_id, origin_kind, source_message_uuid) DO NOTHING RETURNING ",
        columns!(),
        ""
    ))
    .bind(session_id)
    .bind(content)
    .bind(message_uuid)
    .bind(uuid::Uuid::new_v4().to_string())
    .fetch_optional(executor)
    .await?)
}

/// Outcome of queuing an agent message: its row, and whether this request
/// created it (false for a retransmission).
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct EnqueuedMessage {
    pub id: i64,
    pub inserted: bool,
}

/// Queue a message another session's agent sent with `delivery=next_turn`.
/// `message_uuid` is the sender's request identity: a retransmission finds
/// the same row, retries it if its delivery failed, and is refused when it no
/// longer matches what is queued, telling the sender why.
pub(crate) async fn enqueue_agent_message(
    pool: &sqlx::SqlitePool,
    target_session_id: i64,
    source_session_id: i64,
    content: &str,
    message_uuid: uuid::Uuid,
) -> Result<EnqueuedMessage, AppError> {
    let message_uuid = message_uuid.to_string();
    let inserted: Option<i64> = sqlx::query_scalar(
        "INSERT INTO agent_session_prompt_queue
            (session_id, content, source_message_uuid, message_uuid, origin_kind,
             source_session_id, original_content)
         VALUES (?1, ?2, ?3, CASE WHEN EXISTS (
             SELECT 1 FROM agent_session_prompt_queue
             WHERE session_id = ?1 AND origin_kind = 'user' AND message_uuid = ?3
         ) THEN ?5 ELSE ?3 END, 'session', ?4, ?2)
         ON CONFLICT(session_id, origin_kind, source_message_uuid) DO NOTHING
         RETURNING id",
    )
    .bind(target_session_id)
    .bind(content)
    .bind(&message_uuid)
    .bind(source_session_id)
    .bind(uuid::Uuid::new_v4().to_string())
    .fetch_optional(pool)
    .await?;
    if let Some(id) = inserted {
        return Ok(EnqueuedMessage { id, inserted: true });
    }
    let existing: ExistingRow = sqlx::query_as(
        "SELECT id, content, status, source_session_id, original_content
         FROM agent_session_prompt_queue
         WHERE session_id = ? AND origin_kind = 'session' AND source_message_uuid = ?",
    )
    .bind(target_session_id)
    .bind(&message_uuid)
    .fetch_one(pool)
    .await?;
    existing.accept_retransmission(target_session_id, source_session_id, content, &message_uuid)?;
    if existing.status == "error" {
        sqlx::query(
            "UPDATE agent_session_prompt_queue
             SET status = 'pending', error = NULL, updated_at = datetime('now')
             WHERE id = ? AND status = 'error'",
        )
        .bind(existing.id)
        .execute(pool)
        .await?;
    }
    Ok(EnqueuedMessage {
        id: existing.id,
        inserted: false,
    })
}

#[derive(sqlx::FromRow)]
struct ExistingRow {
    id: i64,
    content: String,
    status: String,
    source_session_id: Option<i64>,
    original_content: Option<String>,
}

impl ExistingRow {
    fn accept_retransmission(
        &self,
        target_session_id: i64,
        source_session_id: i64,
        content: &str,
        message_uuid: &str,
    ) -> Result<(), AppError> {
        if self.source_session_id != Some(source_session_id)
            || self.original_content.as_deref() != Some(content)
        {
            return Err(AppError::Conflict(format!(
                "queued message UUID {message_uuid} already has different content or provenance in session {target_session_id}"
            )));
        }
        if self.status == "cancelled" {
            return Err(AppError::Conflict(format!(
                "queued message UUID {message_uuid} was cancelled; submit a new message identity to enqueue it again"
            )));
        }
        if self.content != content {
            return Err(AppError::Conflict(format!(
                "queued message UUID {message_uuid} was edited by the user of session {target_session_id} before delivery; the queued version is now:\n{}",
                self.content
            )));
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::super::{
        cancel, claim, mark_delivered, mark_error, recover_interrupted_deliveries,
        tests::pool_with_session, update_content, Pick, QueuedPromptStatus,
    };
    use super::*;

    #[tokio::test]
    async fn concurrent_enqueues_share_one_row_but_distinct_intents_do_not() {
        let (pool, session) = pool_with_session().await;
        let uuid = uuid::Uuid::new_v4();
        let submit = || enqueue_user(&pool, session, "same", uuid);
        let (a, b) = tokio::join!(submit(), submit());
        let (first, inserted) = a.unwrap();
        let (retry, other_inserted) = b.unwrap();
        assert_ne!(inserted, other_inserted);
        assert_eq!(first.id, retry.id);
        let (second, inserted) = enqueue_user(&pool, session, "same", uuid::Uuid::new_v4())
            .await
            .unwrap();
        assert!(inserted);
        assert_ne!(second.id, first.id);
        assert!(enqueue_user(&pool, 2, "same", uuid).await.unwrap().1);
        assert_eq!(
            claim(&pool, session, Pick::Next).await.unwrap().unwrap().id,
            first.id
        );
        mark_delivered(&pool, first.id).await.unwrap();
        let (delivered, inserted) = submit().await.unwrap();
        assert!(!inserted);
        assert_eq!(delivered.status, QueuedPromptStatus::Delivered);
        assert_eq!(
            claim(&pool, session, Pick::Next).await.unwrap().unwrap().id,
            second.id
        );
    }

    #[tokio::test]
    async fn replay_preserves_edits_cancellation_and_the_other_origin() {
        let (pool, session) = pool_with_session().await;
        let uuid = uuid::Uuid::new_v4();
        let agent = agent_message(&pool, "agent", uuid).await;
        let submit = || enqueue_user(&pool, session, "first", uuid);
        let (first, inserted) = submit().await.unwrap();
        assert!(inserted);
        assert_ne!(first.message_uuid, Some(uuid.to_string()));
        assert_ne!(first.id, agent.id);
        let edit = update_content(&pool, session, first.id, "edited")
            .await
            .unwrap();
        let (replay, inserted) = submit().await.unwrap();
        assert!(!inserted);
        assert_eq!(replay.id, first.id);
        assert_eq!(replay.content, "edited");
        assert_eq!(replay.message_uuid, edit.message_uuid);
        assert!(matches!(
            enqueue_user(&pool, session, "edited", uuid).await,
            Err(AppError::Conflict(_))
        ));
        cancel(&pool, session, first.id).await.unwrap();
        let (cancelled, inserted) = submit().await.unwrap();
        assert!(!inserted);
        assert_eq!(cancelled.status, QueuedPromptStatus::Cancelled);
        assert_eq!(
            claim(&pool, session, Pick::Next).await.unwrap().unwrap().id,
            agent.id
        );
    }

    #[tokio::test]
    async fn replay_after_interruption_never_rearms_unknown_delivery() {
        let (pool, session) = pool_with_session().await;
        let uuid = uuid::Uuid::new_v4();
        let submit = || enqueue_user(&pool, session, "pending", uuid);
        let (first, _) = submit().await.unwrap();
        claim(&pool, session, Pick::Next).await.unwrap().unwrap();
        sqlx::query("INSERT INTO agent_messages (session_id, role, content, message_type, message_uuid, delivery_state)
                     VALUES (?, 'user', 'pending', 'user_message', ?, 'pending_agent')")
            .bind(session).bind(uuid.to_string()).execute(&pool).await.unwrap();
        assert_eq!(recover_interrupted_deliveries(&pool).await.unwrap(), 1);
        let (replay, inserted) = submit().await.unwrap();
        assert!(!inserted);
        assert_eq!(replay.id, first.id);
        assert_eq!(replay.status, QueuedPromptStatus::Error);
        assert_eq!(replay.attempt_count, 1);
        assert!(claim(&pool, session, Pick::Next).await.unwrap().is_none());
        let state: String = sqlx::query_scalar("SELECT delivery_state FROM agent_messages")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(state, "delivery_unknown");
    }

    #[tokio::test]
    async fn deferred_identity_survives_retries_and_edits() {
        let (pool, session) = pool_with_session().await;
        let original = uuid::Uuid::new_v4().to_string();
        assert!(enqueue_deferred(&pool, session, "first", &original)
            .await
            .unwrap());
        assert!(!enqueue_deferred(&pool, session, "first", &original)
            .await
            .unwrap());
        let first = claim(&pool, session, Pick::Next).await.unwrap().unwrap();
        assert_eq!(first.message_uuid.as_deref(), Some(original.as_str()));
        mark_error(&pool, first.id, "refused").await.unwrap();
        let retry = update_content(&pool, session, first.id, "first")
            .await
            .unwrap();
        assert_eq!(retry.message_uuid, first.message_uuid);
        let edited = update_content(&pool, session, first.id, "edited")
            .await
            .unwrap();
        assert_ne!(edited.message_uuid, first.message_uuid);
        assert!(has_source(&pool, session, QueueOrigin::User, &original)
            .await
            .unwrap());
        assert!(!enqueue_deferred(&pool, session, "first", &original)
            .await
            .unwrap());
        assert!(
            serde_json::to_value(super::super::QueuedPrompt::from(edited))
                .unwrap()
                .get("message_uuid")
                .is_none()
        );
    }

    /// Session 2's agent queues for session 1 (see `pool_with_session`).
    async fn agent_message(
        pool: &sqlx::SqlitePool,
        content: &str,
        uuid: uuid::Uuid,
    ) -> EnqueuedMessage {
        enqueue_agent_message(pool, 1, 2, content, uuid)
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn a_user_and_agent_can_retransmit_their_own_request_with_the_same_uuid() {
        let (pool, session) = pool_with_session().await;
        let uuid = uuid::Uuid::new_v4();
        let original = uuid.to_string();

        assert!(enqueue_deferred(&pool, session, "user prompt", &original)
            .await
            .unwrap());
        let agent = agent_message(&pool, "agent message", uuid).await;
        assert!(agent.inserted);
        assert!(!enqueue_deferred(&pool, session, "user prompt", &original)
            .await
            .unwrap());
        assert_eq!(
            agent_message(&pool, "agent message", uuid).await.id,
            agent.id
        );

        let deliveries: Vec<(String, Option<String>)> = sqlx::query_as(
            "SELECT origin_kind, message_uuid FROM agent_session_prompt_queue ORDER BY id",
        )
        .fetch_all(&pool)
        .await
        .unwrap();
        assert_eq!(deliveries[0], ("user".into(), Some(original.clone())));
        let agent_delivery = deliveries[1].1.as_deref().unwrap();
        assert_eq!(deliveries[1].0, "session");
        assert_ne!(agent_delivery, original);
        assert_eq!(
            uuid::Uuid::parse_str(agent_delivery).unwrap().to_string(),
            agent_delivery
        );
    }

    fn conflict(result: Result<EnqueuedMessage, AppError>) -> String {
        match result {
            Err(AppError::Conflict(message)) => message,
            other => panic!("expected a conflict, got {other:?}"),
        }
    }

    #[tokio::test]
    async fn a_retransmitted_agent_message_finds_its_row_and_retries_a_failure() {
        let (pool, session) = pool_with_session().await;
        let uuid = uuid::Uuid::new_v4();
        let first = agent_message(&pool, "review it", uuid).await;
        let retry = agent_message(&pool, "review it", uuid).await;
        assert!(first.inserted);
        assert_eq!(
            retry,
            EnqueuedMessage {
                id: first.id,
                inserted: false
            }
        );

        let claimed = claim(&pool, session, Pick::Next).await.unwrap().unwrap();
        mark_error(&pool, claimed.id, "agent offline")
            .await
            .unwrap();
        agent_message(&pool, "review it", uuid).await;
        let status: String =
            sqlx::query_scalar("SELECT status FROM agent_session_prompt_queue WHERE id = ?")
                .bind(first.id)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(status, "pending");
    }

    #[tokio::test]
    async fn a_retransmission_after_the_user_edited_it_returns_the_edited_version() {
        let (pool, session) = pool_with_session().await;
        let uuid = uuid::Uuid::new_v4();
        let queued = agent_message(&pool, "review it", uuid).await;
        update_content(&pool, session, queued.id, "review it, then merge")
            .await
            .unwrap();

        let refusal = conflict(enqueue_agent_message(&pool, 1, 2, "review it", uuid).await);

        assert!(refusal.contains("edited by the user"), "{refusal}");
        assert!(refusal.ends_with("review it, then merge"), "{refusal}");
    }

    #[tokio::test]
    async fn a_reused_identity_or_a_cancelled_message_is_refused() {
        let (pool, session) = pool_with_session().await;
        let uuid = uuid::Uuid::new_v4();
        let queued = agent_message(&pool, "review it", uuid).await;

        let other_content = conflict(enqueue_agent_message(&pool, 1, 2, "other", uuid).await);
        let other_sender = conflict(enqueue_agent_message(&pool, 1, 1, "review it", uuid).await);
        assert!(other_content.contains("different content or provenance"));
        assert!(other_sender.contains("different content or provenance"));

        cancel(&pool, session, queued.id).await.unwrap();
        let cancelled = conflict(enqueue_agent_message(&pool, 1, 2, "review it", uuid).await);
        assert!(cancelled.contains("was cancelled"), "{cancelled}");
    }
}
