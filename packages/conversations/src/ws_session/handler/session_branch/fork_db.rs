//! Transactional DB surgery behind `branch.fork`: create the new feature that
//! shares the source worktree, copy the pre-cut conversation prefix into a new
//! session, and record the fork lineage — all in one transaction so a partial
//! fork can never surface. Kept separate from the WS handler so the handler
//! stays a thin orchestration layer.

use sqlx::AssertSqlSafe;

use crate::sessions::reading_order::{ReadingOrder, BEFORE_CUT, IN_READING_ORDER, MOVED};

mod copy;
use copy::{copy_message_origins, copy_subagent_runs, copy_worktree_settings, record_fork_lineage};

/// What a fork produced: the new feature + session, plus the project they live
/// under (the originating client navigates to `project_id`/`new_feature_id`).
pub struct ForkResult {
    pub new_feature_id: i64,
    pub new_session_id: i64,
    pub project_id: i64,
}

/// Create a new feature (same project) that shares the source feature's
/// worktree, a session under it carrying the pre-cut conversation + branched
/// runtime id, and the chosen message restored as the feature's composer draft.
/// All in one transaction so a partial fork can never surface.
pub async fn create_forked_feature(
    pool: &sqlx::SqlitePool,
    source_session_id: i64,
    source_feature_id: i64,
    message_id: i64,
    draft_text: &str,
    new_runtime_session_id: Option<&str>,
) -> Result<ForkResult, sqlx::Error> {
    let cut = ReadingOrder::load(pool, source_session_id)
        .await?
        .cut_at(message_id)
        .ok_or(sqlx::Error::RowNotFound)?;
    let mut tx = pool.begin().await?;

    let (project_id, source_title): (i64, Option<String>) =
        sqlx::query_as("SELECT project_id, title FROM features WHERE id = ?")
            .bind(source_feature_id)
            .fetch_one(&mut *tx)
            .await?;
    let fork_title = match source_title {
        Some(title) if !title.trim().is_empty() => format!("{title} (fork)"),
        _ => "Fork".to_string(),
    };

    // The copied prefix carries any content storage cleanup removed, so the
    // fork inherits the marker the desktop warns from.
    let new_feature_id = sqlx::query(
        "INSERT INTO features (project_id, title, status, type, content_compacted_at, uuid) \
         SELECT ?, ?, 'active', 'ws-session', content_compacted_at, ? FROM features WHERE id = ?",
    )
    .bind(project_id)
    .bind(&fork_title)
    .bind(crate::shared::cross_machine_id::new_uuid())
    .bind(source_feature_id)
    .execute(&mut *tx)
    .await?
    .last_insert_rowid();

    copy_worktree_settings(&mut tx, new_feature_id, source_feature_id).await?;

    // The composer restores its draft from `feature_settings.draft_prompt`, so
    // the chosen message must land there (not the session-scoped column) to show
    // up when the new feature opens.
    sqlx::query(
        "INSERT INTO feature_settings (feature_id, key, value) VALUES (?, 'draft_prompt', ?) \
         ON CONFLICT(feature_id, key) DO UPDATE SET value = excluded.value",
    )
    .bind(new_feature_id)
    .bind(draft_text)
    .execute(&mut *tx)
    .await?;

    // New session under the new feature, inheriting the source's provider/model
    // config but starting paused with the branched runtime session id.
    let new_session_id = sqlx::query(
        "INSERT INTO agent_sessions \
            (feature_id, agent_type, runtime_provider, runtime_session_id, status, \
             model, profile, runtime_overrides, thinking_effort, fast_mode, permission_mode, codex_permission_mode, spawned_read_only_mode, draft_prompt, started_at, uuid) \
         SELECT ?, agent_type, runtime_provider, ?, 'paused', \
             model, profile, runtime_overrides, thinking_effort, fast_mode, permission_mode, codex_permission_mode, spawned_read_only_mode, ?, datetime('now'), ? \
         FROM agent_sessions WHERE id = ?",
    )
    .bind(new_feature_id)
    .bind(new_runtime_session_id)
    .bind(draft_text)
    .bind(crate::shared::cross_machine_id::new_uuid())
    .bind(source_session_id)
    .execute(&mut *tx)
    .await?
    .last_insert_rowid();

    // Copy what reads before the cut into the new session, in reading order,
    // with what is known of their delivery: a widget answer that failed must
    // not read as sent (and lock its widget) in the fork. One still on its
    // way has no receipt to wait for there, so it reads as unconfirmed.
    sqlx::query(AssertSqlSafe(format!(
        "INSERT INTO agent_messages \
            (session_id, role, content, message_type, tool_name, tool_use_id, \
             parent_tool_use_id, model, provider_message_uuid, message_uuid, \
             delivery_state, created_at) \
         SELECT ?, role, content, message_type, tool_name, tool_use_id, \
             parent_tool_use_id, model, provider_message_uuid, message_uuid, \
             CASE delivery_state WHEN 'pending_agent' THEN 'delivery_unknown' \
                 ELSE delivery_state END, \
             created_at \
         FROM agent_messages AS m LEFT JOIN {MOVED} AS moved ON moved.id = m.id \
         WHERE m.session_id = ? AND {BEFORE_CUT} ORDER BY {IN_READING_ORDER}"
    )))
    .bind(new_session_id)
    .bind(&cut.moved)
    .bind(source_session_id)
    .bind(cut.through)
    .bind(&cut.later)
    .execute(&mut *tx)
    .await?;
    copy_subagent_runs(&mut tx, new_session_id, source_session_id).await?;

    record_fork_lineage(
        &mut tx,
        new_session_id,
        source_session_id,
        source_feature_id,
        message_id,
    )
    .await?;
    copy_message_origins(&mut tx, new_session_id, source_session_id, &cut).await?;

    tx.commit().await?;
    Ok(ForkResult {
        new_feature_id,
        new_session_id,
        project_id,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::sqlite::SqlitePoolOptions;
    use sqlx::SqlitePool;

    async fn pool_with_source_feature() -> SqlitePool {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::raw_sql(
            "CREATE TABLE features (
                id INTEGER PRIMARY KEY AUTOINCREMENT, uuid TEXT UNIQUE DEFAULT (lower(hex(randomblob(16)))), project_id INTEGER NOT NULL,
                title TEXT, status TEXT, type TEXT, content_compacted_at TEXT);
             CREATE TABLE feature_settings (
                feature_id INTEGER, key TEXT, value TEXT, PRIMARY KEY (feature_id, key));
             CREATE TABLE agent_sessions (
                id INTEGER PRIMARY KEY AUTOINCREMENT, uuid TEXT UNIQUE DEFAULT (lower(hex(randomblob(16)))), feature_id INTEGER NOT NULL,
                agent_type TEXT, runtime_provider TEXT, runtime_session_id TEXT,
                status TEXT, model TEXT, profile TEXT, permission_mode TEXT,
                codex_permission_mode TEXT DEFAULT 'default', spawned_read_only_mode TEXT, draft_prompt TEXT,
                started_at TEXT, runtime_overrides TEXT, thinking_effort TEXT, fast_mode INTEGER DEFAULT 0);
             CREATE TABLE agent_messages (
                id INTEGER PRIMARY KEY AUTOINCREMENT, session_id INTEGER NOT NULL,
                role TEXT, content TEXT, message_type TEXT, tool_name TEXT,
                tool_use_id TEXT, parent_tool_use_id TEXT, model TEXT,
                provider_message_uuid TEXT, message_uuid TEXT, delivery_state TEXT,
                received_through INTEGER, created_at TEXT);
             CREATE TABLE agent_subagent_runs (
                id INTEGER PRIMARY KEY AUTOINCREMENT, session_id INTEGER NOT NULL,
                tool_use_id TEXT NOT NULL, parent_tool_use_id TEXT, status TEXT NOT NULL,
                status_reason TEXT, agent_type TEXT, agent_name TEXT, description TEXT,
                prompt TEXT, model TEXT, model_resolved INTEGER NOT NULL DEFAULT 0,
                reasoning_effort TEXT, background INTEGER NOT NULL DEFAULT 0,
                child_session_id TEXT, duration_ms INTEGER, total_tokens INTEGER,
                tool_use_count INTEGER, result_summary TEXT, started_at TEXT NOT NULL,
                ended_at TEXT, updated_at TEXT NOT NULL, UNIQUE (session_id, tool_use_id));
             CREATE TABLE agent_message_origins (
                message_id INTEGER PRIMARY KEY, origin_kind TEXT NOT NULL,
                source_session_id INTEGER, source_feature_id INTEGER,
                source_project_id INTEGER, source_message_id INTEGER, note TEXT,
                created_at TEXT DEFAULT (datetime('now')));
             INSERT INTO features (id, project_id, title, status, type)
                VALUES (9, 3, 'My feature', 'active', 'ws-session');
             INSERT INTO feature_settings (feature_id, key, value) VALUES
                (9, 'worktree_path', '/tmp/wt'),
                (9, 'worktree_branch', 'feat/x'),
                (9, 'worktree_setup_step', 'setup_error'),
                (9, 'worktree_setup_error', 'boom'),
                (9, 'worktree_setup_log', '$ pnpm i'),
                (9, 'worktree_forked_from', 'main'),
                (9, 'worktree_setup_run', '{}'),
                (9, 'worktree_mode', 'new'),
                (9, 'unrelated_key', 'nope');
             INSERT INTO agent_sessions (id, feature_id, agent_type, runtime_provider, model, status)
                VALUES (1, 9, 'session', 'claude_code', 'opus', 'paused');
             INSERT INTO agent_messages
                (id, session_id, role, content, message_type, message_uuid) VALUES
                (1, 1, 'user', 'q1', 'user_message', 'a48cc11a-8a72-47f7-8577-d5c533d7909c'),
                (2, 1, 'assistant', 'a1', 'text', NULL),
                (3, 1, 'user', 'q2', 'user_message', NULL),
                (4, 1, 'assistant', 'a2', 'text', NULL);",
        )
        .execute(&pool)
        .await
        .unwrap();
        pool
    }

    #[tokio::test]
    async fn forks_preserve_inheritance_and_explicit_false() {
        let pool = pool_with_source_feature().await;
        for overrides in [
            r#"{"model":null,"thinking_effort":null,"fast_mode":null}"#,
            r#"{"model":"chosen","thinking_effort":"low","fast_mode":false}"#,
        ] {
            sqlx::query("UPDATE agent_sessions SET runtime_overrides = ?, thinking_effort = 'low', fast_mode = 1 WHERE id = 1")
                .bind(overrides).execute(&pool).await.unwrap();
            let fork = create_forked_feature(&pool, 1, 9, 3, "q2", Some("forked-sid"))
                .await
                .unwrap();
            let copied: (String, String, bool) = sqlx::query_as(
                "SELECT runtime_overrides, thinking_effort, fast_mode FROM agent_sessions WHERE id = ?",
            ).bind(fork.new_session_id).fetch_one(&pool).await.unwrap();
            assert_eq!(copied, (overrides.to_string(), "low".to_string(), true));
        }
    }

    /// The fork starts at the effort of the last runtime override switch, not
    /// the one the source's first `session.init` anchored.
    #[tokio::test]
    async fn fork_inherits_the_effort_of_the_last_runtime_override_switch() {
        let pool = pool_with_source_feature().await;
        sqlx::query("UPDATE agent_sessions SET runtime_provider = 'codex_cli', thinking_effort = 'high' WHERE id = 1")
            .execute(&pool).await.unwrap();
        let switched = cadencr_agents::adapter::RuntimeConfigOverrides {
            model: Some("gpt-5.6-luna".into()),
            thinking_effort: Some("max".into()),
            ..Default::default()
        };
        crate::ws_session::persistence::WsSessionPersistence::update_runtime_config_static()
            .pool(&pool)
            .session_id(1)
            .overrides(&switched)
            .model("gpt-5.6-luna")
            .thinking_effort("max")
            .call()
            .await
            .unwrap();
        let fork = create_forked_feature(&pool, 1, 9, 3, "q2", Some("forked-sid"))
            .await
            .unwrap();
        let copied: (String, String) =
            sqlx::query_as("SELECT model, thinking_effort FROM agent_sessions WHERE id = ?")
                .bind(fork.new_session_id)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(copied, ("gpt-5.6-luna".to_string(), "max".to_string()));
    }

    /// The copied prefix holds whatever storage cleanup removed, so the fork
    /// carries the marker the desktop warns from.
    #[tokio::test]
    async fn a_fork_of_a_compacted_conversation_is_marked_compacted() {
        let pool = pool_with_source_feature().await;
        let unmarked = create_forked_feature(&pool, 1, 9, 3, "q2", None)
            .await
            .unwrap();
        sqlx::query(
            "UPDATE features SET content_compacted_at = '2026-11-20 03:00:00' WHERE id = 9",
        )
        .execute(&pool)
        .await
        .unwrap();
        let marked = create_forked_feature(&pool, 1, 9, 3, "q2", None)
            .await
            .unwrap();

        for (fork, expected) in [(unmarked, None), (marked, Some("2026-11-20 03:00:00"))] {
            let stamp: Option<String> =
                sqlx::query_scalar("SELECT content_compacted_at FROM features WHERE id = ?")
                    .bind(fork.new_feature_id)
                    .fetch_one(&pool)
                    .await
                    .unwrap();
            assert_eq!(stamp.as_deref(), expected);
        }
    }

    #[tokio::test]
    async fn create_forked_feature_shares_worktree_and_copies_prefix() {
        let pool = pool_with_source_feature().await;

        // Fork before message 3 → new feature + session keeping messages 1,2.
        let fork = create_forked_feature(&pool, 1, 9, 3, "q2", Some("forked-sid"))
            .await
            .unwrap();
        assert_ne!(fork.new_feature_id, 9);
        assert_ne!(fork.new_session_id, 1);
        assert_eq!(fork.project_id, 3);

        // New feature under the same project, titled "<source> (fork)".
        let (project_id, title): (i64, String) =
            sqlx::query_as("SELECT project_id, title FROM features WHERE id = ?")
                .bind(fork.new_feature_id)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(project_id, 3);
        assert_eq!(title, "My feature (fork)");

        // The fork and its session are new conversations on every machine.
        for (table, id, source) in [
            ("features", fork.new_feature_id, 9),
            ("agent_sessions", fork.new_session_id, 1),
        ] {
            let sql = format!("SELECT uuid FROM {table} WHERE id = ?");
            let uuid: String = sqlx::query_scalar(sqlx::AssertSqlSafe(sql.clone()))
                .bind(id)
                .fetch_one(&pool)
                .await
                .unwrap();
            let source_uuid: String = sqlx::query_scalar(sqlx::AssertSqlSafe(sql))
                .bind(source)
                .fetch_one(&pool)
                .await
                .unwrap();
            assert_eq!(uuid::Uuid::parse_str(&uuid).unwrap().get_version_num(), 4);
            assert_ne!(uuid, source_uuid, "{table}");
        }

        // Worktree settings copied so it resolves to the same dir; the
        // unrelated setting is NOT dragged along.
        let settings: Vec<(String, String)> = sqlx::query_as(
            "SELECT key, value FROM feature_settings WHERE feature_id = ? ORDER BY key",
        )
        .bind(fork.new_feature_id)
        .fetch_all(&pool)
        .await
        .unwrap();
        assert!(settings
            .iter()
            .any(|(k, v)| k == "worktree_path" && v == "/tmp/wt"));
        assert!(settings
            .iter()
            .any(|(k, v)| k == "worktree_branch" && v == "feat/x"));
        // Its setup is the source's to run, finished or not.
        assert!(settings
            .iter()
            .any(|(k, v)| k == "worktree_setup_step" && v == "ready"));
        assert!(!settings.iter().any(|(k, _)| k == "unrelated_key"));
        // The fork did not make this worktree: it must not say it did.
        for origin in cadencr_projects::workflow::worktree::WORKTREE_ORIGIN_SETTINGS {
            assert!(!settings.iter().any(|(k, _)| k == origin), "{origin}");
        }
        // The cut message is restored as the feature's composer draft.
        assert!(settings
            .iter()
            .any(|(k, v)| k == "draft_prompt" && v == "q2"));

        // New session under the new feature, branched runtime id + session draft.
        let (feature_id, provider, sid, draft): (i64, String, String, String) = sqlx::query_as(
            "SELECT feature_id, runtime_provider, runtime_session_id, draft_prompt \
             FROM agent_sessions WHERE id = ?",
        )
        .bind(fork.new_session_id)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(feature_id, fork.new_feature_id);
        assert_eq!(provider, "claude_code");
        assert_eq!(sid, "forked-sid");
        assert_eq!(draft, "q2");

        // Only the pre-cut messages were copied, in order.
        let copied: Vec<(String, String, Option<String>)> = sqlx::query_as(
            "SELECT content, message_type, message_uuid
             FROM agent_messages WHERE session_id = ? ORDER BY id",
        )
        .bind(fork.new_session_id)
        .fetch_all(&pool)
        .await
        .unwrap();
        assert_eq!(copied.len(), 2);
        assert_eq!(copied[0].0, "q1");
        assert_eq!(copied[1].0, "a1");
        assert_eq!(
            copied[0].2.as_deref(),
            Some("a48cc11a-8a72-47f7-8577-d5c533d7909c")
        );
        assert_eq!(copied[1].2, None);

        // Source feature + session are untouched.
        let source_msgs: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM agent_messages WHERE session_id = 1")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(source_msgs, 4);
        let source_features: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM features WHERE id = 9")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(source_features, 1);

        // Lineage points back at the source feature + message.
        let (kind, src_feature, src_msg): (String, i64, i64) = sqlx::query_as(
            "SELECT origin_kind, source_feature_id, source_message_id FROM agent_message_origins \
             WHERE message_id = (SELECT MIN(id) FROM agent_messages WHERE session_id = ?)",
        )
        .bind(fork.new_session_id)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(kind, "session_generated");
        assert_eq!(src_feature, 9);
        assert_eq!(src_msg, 3);
    }

    /// A worktree-free "From branch" feature records its branch under
    /// `feature_branch`. The fork works on that same branch, so losing the key
    /// would leave the fork resolving whatever the shared checkout has on HEAD.
    #[tokio::test]
    async fn fork_of_a_worktree_free_feature_keeps_its_branch_binding() {
        let pool = pool_with_source_feature().await;
        sqlx::raw_sql(
            "DELETE FROM feature_settings WHERE feature_id = 9 AND key LIKE 'worktree%';
             INSERT INTO feature_settings (feature_id, key, value) VALUES
                (9, 'skip_worktree', 'true'),
                (9, 'feature_branch', 'feature/from-branch');",
        )
        .execute(&pool)
        .await
        .unwrap();

        let fork = create_forked_feature(&pool, 1, 9, 3, "q2", None)
            .await
            .unwrap();

        let branch: Option<String> = sqlx::query_scalar(
            "SELECT value FROM feature_settings WHERE feature_id = ? AND key = 'feature_branch'",
        )
        .bind(fork.new_feature_id)
        .fetch_optional(&pool)
        .await
        .unwrap();
        assert_eq!(branch.as_deref(), Some("feature/from-branch"));
        let skip: Option<String> = sqlx::query_scalar(
            "SELECT value FROM feature_settings WHERE feature_id = ? AND key = 'skip_worktree'",
        )
        .bind(fork.new_feature_id)
        .fetch_optional(&pool)
        .await
        .unwrap();
        assert_eq!(skip.as_deref(), Some("true"));
    }

    #[tokio::test]
    async fn fork_keeps_the_registry_of_copied_carriers_and_stops_live_ones() {
        let pool = pool_with_source_feature().await;
        sqlx::raw_sql(
            "UPDATE agent_messages SET tool_use_id = 'done' WHERE id = 1;
             UPDATE agent_messages SET tool_use_id = 'live' WHERE id = 2;
             UPDATE agent_messages SET tool_use_id = 'cut' WHERE id = 3;
             INSERT INTO agent_subagent_runs
                (session_id, tool_use_id, status, description, started_at, ended_at, updated_at)
             VALUES
                (1, 'done', 'completed', 'Finished', 't0', 't1', 't1'),
                (1, 'live', 'running', 'Busy', 't0', NULL, 't0'),
                (1, 'cut', 'running', 'After the cut', 't0', NULL, 't0');",
        )
        .execute(&pool)
        .await
        .unwrap();

        let fork = create_forked_feature(&pool, 1, 9, 3, "q2", None)
            .await
            .unwrap();

        let copied: Vec<(String, String, Option<String>, String, bool)> = sqlx::query_as(
            "SELECT tool_use_id, status, status_reason, description, ended_at IS NOT NULL
             FROM agent_subagent_runs WHERE session_id = ? ORDER BY id",
        )
        .bind(fork.new_session_id)
        .fetch_all(&pool)
        .await
        .unwrap();
        assert_eq!(
            copied,
            vec![
                (
                    "done".into(),
                    "completed".into(),
                    None,
                    "Finished".into(),
                    true
                ),
                (
                    "live".into(),
                    "stopped".into(),
                    Some("runtime_ended".into()),
                    "Busy".into(),
                    true
                ),
            ]
        );
        let source_live: String = sqlx::query_scalar(
            "SELECT status FROM agent_subagent_runs WHERE session_id = 1 AND tool_use_id = 'live'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(source_live, "running", "the source run is untouched");
    }

    /// Every copied message keeps its origin: a widget answer still reads as
    /// one in the fork. The first message keeps the fork's lineage marker.
    #[tokio::test]
    async fn fork_keeps_the_origins_of_copied_messages() {
        let pool = pool_with_source_feature().await;
        sqlx::raw_sql(
            "INSERT INTO agent_messages (id, session_id, role, content, message_type) VALUES
                (5, 1, 'user', '<cadencr-ui-submit>{}</cadencr-ui-submit>', 'user_message'),
                (6, 1, 'assistant', 'a3', 'text'),
                (7, 1, 'user', 'q4', 'user_message');
             INSERT INTO agent_message_origins
                (message_id, origin_kind, source_session_id, source_feature_id, note, created_at)
             VALUES
                (1, 'system_generated', NULL, NULL, 'restart_continuation', 't1'),
                (3, 'session_generated', 4, 8, 'delegated', 't3'),
                (5, 'system_generated', NULL, NULL, 'ui_submission', 't5'),
                (7, 'system_generated', NULL, NULL, 'ui_submission', 't7');",
        )
        .execute(&pool)
        .await
        .unwrap();
        // A gap in the source's ids: copies pair with sources by position.
        sqlx::query("DELETE FROM agent_messages WHERE id = 2")
            .execute(&pool)
            .await
            .unwrap();

        let fork = create_forked_feature(&pool, 1, 9, 7, "q4", None)
            .await
            .unwrap();

        /// Content, origin kind, note, source message.
        type CopiedMessage = (String, Option<String>, Option<String>, Option<i64>);
        let copied: Vec<CopiedMessage> = sqlx::query_as(
            "SELECT m.content, o.origin_kind, o.note, o.source_message_id
             FROM agent_messages m LEFT JOIN agent_message_origins o ON o.message_id = m.id
             WHERE m.session_id = ? ORDER BY m.id",
        )
        .bind(fork.new_session_id)
        .fetch_all(&pool)
        .await
        .unwrap();
        let kind = |kind: &str| Some(kind.to_string());
        assert_eq!(
            copied,
            vec![
                (
                    "q1".into(),
                    kind("session_generated"),
                    kind("Forked conversation"),
                    Some(7)
                ),
                (
                    "q2".into(),
                    kind("session_generated"),
                    kind("delegated"),
                    None
                ),
                ("a2".into(), None, None, None),
                (
                    "<cadencr-ui-submit>{}</cadencr-ui-submit>".into(),
                    kind("system_generated"),
                    kind("ui_submission"),
                    None
                ),
                ("a3".into(), None, None, None),
            ]
        );
        let delegated: (Option<i64>, Option<i64>, String) = sqlx::query_as(
            "SELECT source_session_id, source_feature_id, created_at FROM agent_message_origins
             WHERE note = 'delegated' AND message_id IN
                (SELECT id FROM agent_messages WHERE session_id = ?)",
        )
        .bind(fork.new_session_id)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(delegated, (Some(4), Some(8), "t3".to_string()));
        let source_origins: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM agent_message_origins
             WHERE message_id IN (SELECT id FROM agent_messages WHERE session_id = 1)",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(source_origins, 4, "the source keeps its origins");
    }

    /// q2 was sent while the agent wrote a2, and taken in after it.
    #[tokio::test]
    async fn a_fork_reads_in_the_order_the_agent_took_its_messages_in() {
        let pool = pool_with_source_feature().await;
        sqlx::raw_sql(
            "UPDATE agent_messages SET received_through = 4 WHERE id = 3;
             INSERT INTO agent_messages (id, session_id, role, content, message_type) VALUES
                (5, 1, 'assistant', 'a3', 'text'),
                (6, 1, 'user', 'q3', 'user_message');
             INSERT INTO agent_message_origins (message_id, origin_kind, note) VALUES
                (3, 'system_generated', 'ui_submission');",
        )
        .execute(&pool)
        .await
        .unwrap();

        for (cut, kept) in [
            (3, vec!["q1", "a1", "a2"]),
            (6, vec!["q1", "a1", "a2", "q2 ui_submission", "a3"]),
        ] {
            let fork = create_forked_feature(&pool, 1, 9, cut, "", None)
                .await
                .unwrap();
            let copied: Vec<String> = sqlx::query_scalar(
                "SELECT m.content || COALESCE(' ' || o.note, '')
                 FROM agent_messages m LEFT JOIN agent_message_origins o
                   ON o.message_id = m.id AND o.note <> 'Forked conversation'
                 WHERE m.session_id = ? ORDER BY m.id",
            )
            .bind(fork.new_session_id)
            .fetch_all(&pool)
            .await
            .unwrap();
            assert_eq!(copied, kept, "forked at {cut}");
        }
    }

    #[tokio::test]
    async fn fork_keeps_what_is_known_of_each_delivery() {
        let pool = pool_with_source_feature().await;
        sqlx::raw_sql(
            "UPDATE agent_messages SET delivery_state = 'delivery_failed' WHERE id = 1;
             UPDATE agent_messages SET delivery_state = 'pending_agent' WHERE id = 3;
             INSERT INTO agent_messages (id, session_id, role, content, message_type)
                VALUES (5, 1, 'user', 'q3', 'user_message');",
        )
        .execute(&pool)
        .await
        .unwrap();

        let fork = create_forked_feature(&pool, 1, 9, 5, "q3", None)
            .await
            .unwrap();

        let states: Vec<(String, Option<String>)> = sqlx::query_as(
            "SELECT content, delivery_state FROM agent_messages WHERE session_id = ? ORDER BY id",
        )
        .bind(fork.new_session_id)
        .fetch_all(&pool)
        .await
        .unwrap();
        assert_eq!(
            states,
            vec![
                ("q1".to_string(), Some("delivery_failed".to_string())),
                ("a1".to_string(), None),
                ("q2".to_string(), Some("delivery_unknown".to_string())),
                ("a2".to_string(), None),
            ]
        );
    }

    #[tokio::test]
    async fn fork_at_first_message_creates_empty_session_without_lineage() {
        let pool = pool_with_source_feature().await;
        let fork = create_forked_feature(&pool, 1, 9, 1, "q1", None)
            .await
            .unwrap();
        let count: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM agent_messages WHERE session_id = ?")
                .bind(fork.new_session_id)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(count, 0, "nothing before the first message is copied");
        let origins: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM agent_message_origins")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(origins, 0, "no lineage row when nothing was copied");
        // The new feature still gets the draft + shared worktree.
        let draft: Option<String> = sqlx::query_scalar(
            "SELECT value FROM feature_settings WHERE feature_id = ? AND key = 'draft_prompt'",
        )
        .bind(fork.new_feature_id)
        .fetch_optional(&pool)
        .await
        .unwrap();
        assert_eq!(draft.as_deref(), Some("q1"));
    }
}
