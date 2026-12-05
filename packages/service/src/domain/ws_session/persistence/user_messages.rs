//! Canonical prompt insertion and atomic dispatch-ledger creation.

use sqlx::SqliteConnection;

use super::WsSessionPersistence;
use crate::domain::sessions::models::AgentMessageOrigin;
use crate::domain::sessions::user_messages::{
    persist_user_message, NewUserMessage, PersistUserMessageError, PersistedUserMessage,
};

impl WsSessionPersistence {
    /// Persist a canonical user prompt. A repeated UUID returns the existing
    /// row with `inserted = false`; callers must not dispatch that retry to the
    /// provider again.
    #[cfg(test)]
    pub async fn persist_user_message(
        &self,
        text: &str,
        message_uuid: uuid::Uuid,
    ) -> Result<PersistedUserMessage, PersistUserMessageError> {
        self.persist_user_message_with_delivery(text, message_uuid, None, None)
            .await
    }

    /// Persist a user message that is not dispatched from here. `origin`, when
    /// set, marks a message the person did not write (see
    /// [`persist_prompt_user_message`](Self::persist_prompt_user_message)).
    pub async fn persist_user_message_with_delivery(
        &self,
        text: &str,
        message_uuid: uuid::Uuid,
        delivery_state: Option<&str>,
        origin: Option<&AgentMessageOrigin>,
    ) -> Result<PersistedUserMessage, PersistUserMessageError> {
        let session_id = self
            .session_db_id
            .ok_or(PersistUserMessageError::MissingSessionId)?;
        let mut tx = self.write_pool.begin().await?;
        let message = persist_user_message(
            &mut tx,
            NewUserMessage {
                session_id,
                content: text,
                message_uuid,
                delivery_state,
            },
        )
        .await?;
        record_new_origin(&mut tx, &message, origin).await?;
        tx.commit().await?;
        Ok(message)
    }

    /// Persist a prompt and its dispatch-ledger row. `origin` marks a prompt
    /// the person did not type (a widget submission); it is written with the
    /// message, once, and such a prompt is not counted as one the user sent.
    pub async fn persist_prompt_user_message(
        &self,
        text: &str,
        message_uuid: uuid::Uuid,
        delivery_state: Option<&str>,
        origin: Option<&AgentMessageOrigin>,
    ) -> Result<PersistedUserMessage, PersistUserMessageError> {
        let session_id = self
            .session_db_id
            .ok_or(PersistUserMessageError::MissingSessionId)?;
        let mut tx = self.write_pool.begin().await?;
        crate::domain::restart_continuations::settle_before_prompt(&mut tx, session_id).await?;
        let message = persist_user_message(
            &mut tx,
            NewUserMessage {
                session_id,
                content: text,
                message_uuid,
                delivery_state,
            },
        )
        .await?;
        record_new_origin(&mut tx, &message, origin).await?;
        sqlx::query(
            "INSERT INTO agent_message_dispatches (message_id, status)
             VALUES (?, 'pending') ON CONFLICT(message_id) DO NOTHING",
        )
        .bind(message.id)
        .execute(&mut *tx)
        .await?;
        // Only the first delivery of a prompt counts: a retry reuses its UUID.
        // Like the prompt index, the counter leaves out generated prompts.
        if message.inserted && origin.is_none() {
            crate::domain::usage_stats::repository::count_user_message(&mut *tx, session_id)
                .await?;
        }
        tx.commit().await?;
        Ok(message)
    }
}

/// Write `origin` for a message this transaction inserted. A retry with the
/// same UUID finds the row, and the origin, of its first delivery.
async fn record_new_origin(
    connection: &mut SqliteConnection,
    message: &PersistedUserMessage,
    origin: Option<&AgentMessageOrigin>,
) -> Result<(), sqlx::Error> {
    match origin {
        Some(origin) if message.inserted => {
            crate::domain::sessions::repository::insert_message_origin(
                connection, message.id, origin,
            )
            .await
        }
        _ => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::super::session_bootstrap::session_bootstrap_tests::setup_test_db;
    use super::{AgentMessageOrigin, WsSessionPersistence};

    async fn migrated_session() -> (sqlx::SqlitePool, i64) {
        let pool = sqlx::SqlitePool::connect("sqlite::memory:").await.unwrap();
        crate::shared::migrate::run_migrations(
            &crate::shared::migrate::MigrationContext::pool_only(&pool),
        )
        .await
        .unwrap();
        sqlx::query("INSERT INTO projects (id, name, path) VALUES (1, 'p', '/tmp/p')")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO features (id, project_id, title, status, type)
             VALUES (1, 1, 'f', 'active', 'ws-session')",
        )
        .execute(&pool)
        .await
        .unwrap();
        let session_id = sqlx::query_scalar(
            "INSERT INTO agent_sessions (feature_id, agent_type, status)
             VALUES (1, 'session', 'paused') RETURNING id",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        (pool, session_id)
    }

    #[tokio::test]
    async fn a_generated_message_keeps_one_origin_row_across_retries() {
        let (pool, session_id) = migrated_session().await;
        let p = WsSessionPersistence::with_session_id(pool.clone(), 1, Some(session_id));
        let origin = AgentMessageOrigin {
            origin_kind: "system_generated".to_string(),
            source_session_id: None,
            source_feature_id: None,
            source_project_id: None,
            source_message_id: None,
            note: Some("ui_submission".to_string()),
            created_at: None,
        };
        let message_uuid = uuid::Uuid::new_v4();

        let first = p
            .persist_prompt_user_message("{}", message_uuid, None, Some(&origin))
            .await
            .unwrap();
        let retry = p
            .persist_prompt_user_message("{}", message_uuid, None, Some(&origin))
            .await
            .unwrap();
        let refused = p
            .persist_user_message_with_delivery(
                "{}",
                uuid::Uuid::new_v4(),
                Some("delivery_failed"),
                Some(&origin),
            )
            .await
            .unwrap();
        let typed = p
            .persist_prompt_user_message("typed", uuid::Uuid::new_v4(), None, None)
            .await
            .unwrap();

        assert!(first.inserted && !retry.inserted);
        assert_eq!(first.id, retry.id);
        let origins: Vec<(i64, String, Option<String>)> = sqlx::query_as(
            "SELECT message_id, origin_kind, note FROM agent_message_origins ORDER BY message_id",
        )
        .fetch_all(&pool)
        .await
        .unwrap();
        let generated = |id| {
            (
                id,
                "system_generated".to_string(),
                Some("ui_submission".into()),
            )
        };
        assert_eq!(origins, vec![generated(first.id), generated(refused.id)]);
        assert!(origins.iter().all(|(id, ..)| *id != typed.id));
    }

    #[tokio::test]
    async fn test_persist_user_message_uses_user_message_type() {
        let pool = setup_test_db().await;
        let mut p = WsSessionPersistence::new(pool.clone(), 1);
        p.find_or_create_session(None, None).await.unwrap();

        p.persist_user_message("Hello world", uuid::Uuid::new_v4())
            .await
            .unwrap();

        let row: (String, String, String) = sqlx::query_as(
            "SELECT role, content, message_type FROM agent_messages WHERE session_id = ?",
        )
        .bind(p.session_db_id.unwrap())
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(row.0, "user");
        assert_eq!(row.1, "Hello world");
        assert_eq!(row.2, "user_message");
    }

    #[tokio::test]
    async fn test_with_session_id_persists_user_message_without_find_or_create() {
        let pool = setup_test_db().await;
        let id: (i64,) = sqlx::query_as(
            "INSERT INTO agent_sessions (feature_id, agent_type, status) VALUES (1, 'session', 'running') RETURNING id",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        let p = WsSessionPersistence::with_session_id(pool.clone(), 1, Some(id.0));
        p.persist_user_message("hello from with_session_id", uuid::Uuid::new_v4())
            .await
            .unwrap();

        let row: (String,) =
            sqlx::query_as("SELECT content FROM agent_messages WHERE session_id = ?")
                .bind(id.0)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(row.0, "hello from with_session_id");
    }
}
