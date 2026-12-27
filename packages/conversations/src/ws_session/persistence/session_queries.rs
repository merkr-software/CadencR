use super::SessionRow;
use super::WsSessionPersistence;
use sqlx::SqlitePool;

impl WsSessionPersistence {
    /// The session's row, `None` when it was deleted. A read failure is an
    /// error, never "no such session".
    pub async fn get_session_row(
        pool: &SqlitePool,
        session_id: i64,
    ) -> Result<Option<SessionRow>, sqlx::Error> {
        let row: Option<SessionRow> = sqlx::query_as(
            "SELECT id, feature_id, runtime_provider, runtime_session_id, model, profile, permission_mode, codex_permission_mode, status, pending_permission, pending_questions, input_tokens, output_tokens, context_window, thinking_effort, fast_mode, runtime_overrides FROM agent_sessions WHERE id = ?",
        )
        .bind(session_id)
        .fetch_optional(pool)
        .await?;
        Ok(row)
    }

    #[cfg(test)]
    pub async fn get_latest_runtime_session_id(
        pool: &SqlitePool,
        feature_id: i64,
    ) -> Option<String> {
        let row: Option<(String,)> = sqlx::query_as(
            r#"SELECT runtime_session_id FROM (
                SELECT runtime_session_id, id AS sort_key FROM agent_sessions
                    WHERE feature_id = ? AND runtime_session_id IS NOT NULL
                UNION ALL
                SELECT sci.runtime_session_id, sci.id AS sort_key FROM session_runtime_ids sci
                    JOIN agent_sessions s ON sci.session_id = s.id
                    WHERE s.feature_id = ?
            ) ORDER BY sort_key DESC LIMIT 1"#,
        )
        .bind(feature_id)
        .bind(feature_id)
        .fetch_optional(pool)
        .await
        .ok()?;

        row.map(|(sid,)| sid)
    }
}

#[cfg(test)]
mod session_queries_tests {
    use super::*;
    use sqlx::sqlite::SqlitePoolOptions;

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
                ended_at TEXT,
                pending_permission TEXT,
                pending_questions TEXT,
                thinking_effort TEXT,
                fast_mode INTEGER NOT NULL DEFAULT 0,
                runtime_overrides TEXT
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
                model TEXT
            )"#,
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
    async fn overrides_and_their_model_are_written_together() {
        let pool = setup_test_db().await;
        let mut p = WsSessionPersistence::new(pool.clone(), 1);
        let id = p
            .find_or_create_session(Some("gpt-old"), None)
            .await
            .unwrap();
        let read = || async {
            sqlx::query_as::<_, (Option<String>, Option<String>)>(
                "SELECT model, runtime_overrides FROM agent_sessions WHERE id = ?",
            )
            .bind(id)
            .fetch_one(&pool)
            .await
            .unwrap()
        };
        let overrides = cadencr_agents::adapter::RuntimeConfigOverrides {
            model: Some("gpt-new".to_string()),
            ..Default::default()
        };

        WsSessionPersistence::update_runtime_overrides_and_model(
            &pool,
            id,
            &overrides,
            Some("gpt-new"),
        )
        .await
        .unwrap();
        let (model, document) = read().await;
        assert_eq!(model.as_deref(), Some("gpt-new"));
        assert!(document.unwrap().contains("gpt-new"));

        // An inherited model nothing resolved leaves the column alone.
        WsSessionPersistence::update_runtime_overrides_and_model(
            &pool,
            id,
            &Default::default(),
            None,
        )
        .await
        .unwrap();
        assert_eq!(read().await.0.as_deref(), Some("gpt-new"));
    }

    #[tokio::test]
    async fn runtime_config_mirrors_effective_model_and_effort() {
        let pool = setup_test_db().await;
        let mut persistence = WsSessionPersistence::new(pool.clone(), 1);
        let id = persistence
            .find_or_create_session(Some("gpt-6-luna"), None)
            .await
            .unwrap();
        WsSessionPersistence::update_thinking_effort_static(&pool, id, Some("high"))
            .await
            .unwrap();
        let read = || async {
            sqlx::query_as::<_, (Option<String>, Option<String>, String)>(
                "SELECT model, thinking_effort, runtime_overrides FROM agent_sessions WHERE id = ?",
            )
            .bind(id)
            .fetch_one(&pool)
            .await
            .unwrap()
        };
        let overrides = cadencr_agents::adapter::RuntimeConfigOverrides {
            model: Some("gpt-5.6-luna".to_string()),
            thinking_effort: Some("max".to_string()),
            ..Default::default()
        };
        WsSessionPersistence::update_runtime_config_static()
            .pool(&pool)
            .session_id(id)
            .overrides(&overrides)
            .model("gpt-5.6-luna")
            .thinking_effort("max")
            .call()
            .await
            .unwrap();
        let (model, effort, document) = read().await;
        assert_eq!(model.as_deref(), Some("gpt-5.6-luna"));
        assert_eq!(effort.as_deref(), Some("max"));
        assert!(document.contains("\"max\""));

        // An unresolved model keeps the column; a default effort clears it.
        WsSessionPersistence::update_runtime_config_static()
            .pool(&pool)
            .session_id(id)
            .overrides(&Default::default())
            .call()
            .await
            .unwrap();
        let (model, effort, _) = read().await;
        assert_eq!(model.as_deref(), Some("gpt-5.6-luna"));
        assert!(effort.is_none());
    }

    #[tokio::test]
    async fn test_get_session_row() {
        let pool = setup_test_db().await;
        let mut p = WsSessionPersistence::new(pool.clone(), 42);
        let id = p
            .find_or_create_session(Some("opus"), Some("plan"))
            .await
            .unwrap();

        let row = WsSessionPersistence::get_session_row(&pool, id)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(row.id, id);
        assert_eq!(row.feature_id, 42);
        assert_eq!(row.model.as_deref(), Some("opus"));
        assert_eq!(row.permission_mode.as_deref(), Some("plan"));
        assert_eq!(row.status, "paused");
        assert!(row.runtime_overrides.is_none());

        WsSessionPersistence::update_runtime_overrides_static(
            &pool,
            id,
            &cadencr_agents::adapter::RuntimeConfigOverrides::default(),
        )
        .await
        .unwrap();
        let resumed = WsSessionPersistence::get_session_row(&pool, id)
            .await
            .unwrap()
            .unwrap();
        let restored: cadencr_agents::adapter::RuntimeConfigOverrides =
            serde_json::from_str(resumed.runtime_overrides.as_deref().unwrap()).unwrap();
        assert_eq!(restored, Default::default());
    }

    #[tokio::test]
    async fn test_get_session_row_missing() {
        let pool = setup_test_db().await;
        assert!(WsSessionPersistence::get_session_row(&pool, 999)
            .await
            .unwrap()
            .is_none());
    }

    #[tokio::test]
    async fn test_enter_plan_mode_persists_permission_mode() {
        let pool = setup_test_db().await;
        let mut p = WsSessionPersistence::new(pool.clone(), 10);
        let id = p
            .find_or_create_session(Some("opus"), Some("acceptEdits"))
            .await
            .unwrap();

        sqlx::query("UPDATE agent_sessions SET permission_mode = 'plan' WHERE id = ?")
            .bind(id)
            .execute(&pool)
            .await
            .unwrap();

        let row = WsSessionPersistence::get_session_row(&pool, id)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(row.permission_mode.as_deref(), Some("plan"));
    }

    #[tokio::test]
    async fn test_exit_plan_mode_approval_switches_to_accept_edits() {
        let pool = setup_test_db().await;
        let mut p = WsSessionPersistence::new(pool.clone(), 10);
        let id = p
            .find_or_create_session(Some("opus"), Some("plan"))
            .await
            .unwrap();

        sqlx::query("UPDATE agent_sessions SET permission_mode = 'acceptEdits' WHERE id = ?")
            .bind(id)
            .execute(&pool)
            .await
            .unwrap();

        let row = WsSessionPersistence::get_session_row(&pool, id)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(row.permission_mode.as_deref(), Some("acceptEdits"));
    }

    #[tokio::test]
    async fn test_persist_and_get_runtime_session_id() {
        let pool = setup_test_db().await;
        let mut p = WsSessionPersistence::new(pool.clone(), 1);
        let id = p.find_or_create_session(None, None).await.unwrap();

        WsSessionPersistence::persist_runtime_session_id_static(
            &pool,
            id,
            "claude_code",
            "cli-sess-abc",
        )
        .await
        .unwrap();

        let found = WsSessionPersistence::get_latest_runtime_session_id(&pool, 1).await;
        assert_eq!(found, Some("cli-sess-abc".to_string()));
    }

    #[tokio::test]
    async fn test_get_latest_runtime_session_id_returns_none_when_missing() {
        let pool = setup_test_db().await;
        let found = WsSessionPersistence::get_latest_runtime_session_id(&pool, 999).await;
        assert_eq!(found, None);
    }

    #[tokio::test]
    async fn test_get_latest_runtime_session_id_falls_back_to_archive() {
        let pool = setup_test_db().await;
        let session_id: (i64,) = sqlx::query_as(
            "INSERT INTO agent_sessions (feature_id, agent_type, status) VALUES (1, 'session', 'completed') RETURNING id",
        )
        .fetch_one(&pool)
        .await
        .unwrap();

        sqlx::query(
            "INSERT INTO session_runtime_ids (session_id, runtime_session_id) VALUES (?, ?)",
        )
        .bind(session_id.0)
        .bind("archived-cli-sess")
        .execute(&pool)
        .await
        .unwrap();

        let found = WsSessionPersistence::get_latest_runtime_session_id(&pool, 1).await;
        assert_eq!(found, Some("archived-cli-sess".to_string()));
    }
}
