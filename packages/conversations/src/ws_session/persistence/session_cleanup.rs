use super::WsSessionPersistence;

impl WsSessionPersistence {
    /// Pause the sessions a dead process left `running`. Takes any executor
    /// so the startup capture can run it in its own transaction.
    pub async fn cleanup_stale_sessions<'e>(
        executor: impl sqlx::Executor<'e, Database = sqlx::Sqlite>,
    ) -> Result<(), sqlx::Error> {
        let now = chrono::Utc::now().to_rfc3339();
        sqlx::query(
            "UPDATE agent_sessions SET status = 'paused', ended_at = ? WHERE status = 'running'",
        )
        .bind(&now)
        .execute(executor)
        .await?;
        Ok(())
    }
}

#[cfg(test)]
mod session_cleanup_tests {
    use super::*;
    use sqlx::sqlite::SqlitePoolOptions;
    use sqlx::SqlitePool;

    async fn setup_test_db() -> SqlitePool {
        let pool = SqlitePoolOptions::new()
            .connect("sqlite::memory:")
            .await
            .unwrap();

        sqlx::query(
            r#"CREATE TABLE agent_sessions (
                id INTEGER PRIMARY KEY AUTOINCREMENT, uuid TEXT UNIQUE DEFAULT (lower(hex(randomblob(16)))),
                feature_id INTEGER NOT NULL,
                agent_type TEXT NOT NULL DEFAULT 'session',
                status TEXT NOT NULL DEFAULT 'idle',
                runtime_provider TEXT,
                runtime_session_id TEXT,

                model TEXT,
                profile TEXT,
                permission_mode TEXT,
                codex_permission_mode TEXT DEFAULT 'default',
                has_file_changes INTEGER NOT NULL DEFAULT 0,
                input_tokens INTEGER NOT NULL DEFAULT 0,
                output_tokens INTEGER NOT NULL DEFAULT 0,
                context_window INTEGER,
                started_at TEXT,
                ended_at TEXT
            )"#,
        )
        .execute(&pool)
        .await
        .unwrap();

        sqlx::query(
            r#"CREATE TABLE agent_messages (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                session_id INTEGER NOT NULL,
                role TEXT,
                content TEXT NOT NULL DEFAULT '',
                message_type TEXT NOT NULL DEFAULT 'text',
                tool_name TEXT,
                tool_use_id TEXT,
                parent_tool_use_id TEXT,
                model TEXT,
                message_uuid TEXT,
                delivery_state TEXT,
                created_at TEXT NOT NULL DEFAULT (datetime('now'))
            )"#,
        )
        .execute(&pool)
        .await
        .unwrap();

        sqlx::query(
            "CREATE UNIQUE INDEX idx_agent_messages_session_message_uuid
             ON agent_messages(session_id, message_uuid) WHERE message_uuid IS NOT NULL",
        )
        .execute(&pool)
        .await
        .unwrap();

        sqlx::query(
            r#"CREATE TABLE session_runtime_ids (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                session_id INTEGER NOT NULL,
                runtime_session_id TEXT NOT NULL,
                created_at TEXT
            )"#,
        )
        .execute(&pool)
        .await
        .unwrap();

        pool
    }

    #[tokio::test]
    async fn test_cleanup_stale_sessions() {
        let pool = setup_test_db().await;

        let mut p1 = WsSessionPersistence::new(pool.clone(), 1);
        let id1 = p1.find_or_create_session(None, None).await.unwrap();
        WsSessionPersistence::mark_running_static(&pool, id1)
            .await
            .unwrap();

        let mut p2 = WsSessionPersistence::new(pool.clone(), 2);
        p2.find_or_create_session(None, None).await.unwrap();

        WsSessionPersistence::cleanup_stale_sessions(&pool)
            .await
            .unwrap();

        let rows: Vec<(String,)> = sqlx::query_as("SELECT status FROM agent_sessions ORDER BY id")
            .fetch_all(&pool)
            .await
            .unwrap();
        assert_eq!(rows[0].0, "paused");
        assert_eq!(rows[1].0, "paused");
    }
}
