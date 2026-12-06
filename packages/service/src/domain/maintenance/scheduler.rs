use sqlx::SqlitePool;

use super::{
    run_cleanup, run_once, StorageMaintenanceBroadcaster, StorageMaintenanceEvent,
    StorageMaintenanceRunGuard,
};

/// Delay before the first sweep, so maintenance never competes with session
/// restore, worktree scanning, and the rest of a cold launch.
const STARTUP_DELAY: std::time::Duration = std::time::Duration::from_secs(30);

/// Gap between sweeps. Long: the passes are cursor-based, so a sweep with
/// nothing to do is nearly free, and there is no urgency to reclaiming bytes.
const SWEEP_INTERVAL: std::time::Duration = std::time::Duration::from_secs(6 * 60 * 60);

/// Spawn the periodic maintenance loop. Detached: the caller doesn't wait on it
/// and it has no shutdown signal, because every pass is safe to abandon
/// mid-flight — the cursor simply stays where it was.
pub fn spawn(read_pool: SqlitePool, write_pool: SqlitePool, events: StorageMaintenanceBroadcaster) {
    tokio::spawn(async move {
        tokio::time::sleep(STARTUP_DELAY).await;
        loop {
            run_scheduled_sweep(&read_pool, &write_pool, &events).await;
            tokio::time::sleep(SWEEP_INTERVAL).await;
        }
    });
}

async fn run_scheduled_sweep(
    read_pool: &SqlitePool,
    write_pool: &SqlitePool,
    events: &StorageMaintenanceBroadcaster,
) {
    if let Some(run) = events.try_begin_run() {
        let terminal = run_once(read_pool, write_pool, events).await;
        finish(run, events, terminal);
    }
}

/// Start a user-requested cleanup after the route has reserved the runner.
pub(super) fn spawn_cleanup(
    read_pool: SqlitePool,
    write_pool: SqlitePool,
    events: StorageMaintenanceBroadcaster,
    run: StorageMaintenanceRunGuard,
) {
    tokio::spawn(async move {
        let terminal = run_cleanup(&read_pool, &write_pool, &events).await;
        finish(run, &events, terminal);
    });
}

/// Release the runner, then report the end of the run: by then its free pages
/// are reclaimed, and a "Run cleanup now" sent on seeing the report is
/// accepted instead of answered with "already running".
fn finish(
    run: StorageMaintenanceRunGuard,
    events: &StorageMaintenanceBroadcaster,
    terminal: Option<StorageMaintenanceEvent>,
) {
    drop(run);
    // No await separates the two: a run another task starts in between could
    // only emit its Started before this report. Accepted.
    if let Some(event) = terminal {
        events.emit(event);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::maintenance::free_pages::{self, PageStats};
    use crate::domain::maintenance::state;
    use crate::shared::db;

    const TEST_SCHEMA: &str = r#"CREATE TABLE maintenance_state (
                   key TEXT PRIMARY KEY,
                   value TEXT NOT NULL,
                   updated_at TEXT NOT NULL DEFAULT (datetime('now'))
               );
               CREATE TABLE agent_messages (
                   id INTEGER PRIMARY KEY,
                   session_id INTEGER NOT NULL,
                   role TEXT NOT NULL DEFAULT 'assistant',
                   content TEXT NOT NULL,
                   message_type TEXT NOT NULL,
                   tool_name TEXT,
                   tool_use_id TEXT
               );
               INSERT INTO agent_messages
                   (id, session_id, content, message_type, tool_name, tool_use_id)
               VALUES
                   (1, 1, '{"command":"test","output":"kept in result"}',
                    'tool_call', 'Bash', 'tool-1'),
                   (2, 1, 'kept in result', 'tool_result', NULL, 'tool-1');"#;

    async fn pool_with_duplicate_output() -> SqlitePool {
        let pool = SqlitePool::connect("sqlite::memory:").await.unwrap();
        sqlx::raw_sql(TEST_SCHEMA).execute(&pool).await.unwrap();
        pool
    }

    #[tokio::test]
    async fn scheduled_sweep_completes_initial_optimization() {
        let pool = pool_with_duplicate_output().await;

        run_scheduled_sweep(&pool, &pool, &StorageMaintenanceBroadcaster::new(4)).await;

        let content =
            sqlx::query_scalar::<_, String>("SELECT content FROM agent_messages WHERE id = 1")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(content, r#"{"command":"test"}"#);
        assert_eq!(
            state::get(&pool, state::INITIAL_OPTIMIZATION_COMPLETED)
                .await
                .as_deref(),
            Some("1")
        );
    }

    /// `pool` holds the test schema and one Bash call whose `output` of
    /// `output_bytes` duplicates its result, next to `filler_bytes` of rows
    /// the sweep leaves alone.
    async fn seed_duplicate_output(pool: &SqlitePool, output_bytes: usize, filler_bytes: usize) {
        sqlx::raw_sql(
            "CREATE TABLE maintenance_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, \
             updated_at TEXT NOT NULL DEFAULT (datetime('now'))); \
             CREATE TABLE agent_messages (id INTEGER PRIMARY KEY, session_id INTEGER NOT NULL, \
             role TEXT NOT NULL DEFAULT 'assistant', content TEXT NOT NULL, \
             message_type TEXT NOT NULL, tool_name TEXT, tool_use_id TEXT); \
             CREATE TABLE filler (body BLOB NOT NULL);",
        )
        .execute(pool)
        .await
        .unwrap();
        let output = "x".repeat(output_bytes);
        let call = serde_json::json!({ "command": "test", "output": output }).to_string();
        sqlx::query(
            "INSERT INTO agent_messages (id, session_id, content, message_type, tool_name, tool_use_id) \
             VALUES (1, 1, ?, 'tool_call', 'Bash', 'tool-1'), (2, 1, ?, 'tool_result', NULL, 'tool-1')",
        )
        .bind(call)
        .bind(&output)
        .execute(pool)
        .await
        .unwrap();
        sqlx::query("INSERT INTO filler (body) VALUES (zeroblob(?))")
            .bind(i64::try_from(filler_bytes).unwrap())
            .execute(pool)
            .await
            .unwrap();
    }

    async fn compaction_requested(pool: &SqlitePool) -> Option<String> {
        state::get(pool, state::DATABASE_COMPACTION_REQUESTED).await
    }

    #[tokio::test]
    async fn a_sweep_that_frees_little_space_does_not_request_compaction() {
        let dir = tempfile::tempdir().unwrap();
        let pool = free_pages::legacy_pool(&dir.path().join("legacy.db")).await;
        seed_duplicate_output(&pool, 64, 4 * 1024 * 1024).await;

        run_scheduled_sweep(&pool, &pool, &StorageMaintenanceBroadcaster::new(4)).await;

        let content =
            sqlx::query_scalar::<_, String>("SELECT content FROM agent_messages WHERE id = 1")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(content, r#"{"command":"test"}"#, "the sweep changed a row");
        assert_eq!(compaction_requested(&pool).await, None);
    }

    #[tokio::test]
    async fn a_sweep_that_frees_enough_space_requests_the_startup_conversion() {
        let dir = tempfile::tempdir().unwrap();
        let pool = free_pages::legacy_pool(&dir.path().join("legacy.db")).await;
        seed_duplicate_output(&pool, 1024 * 1024, 0).await;

        run_scheduled_sweep(&pool, &pool, &StorageMaintenanceBroadcaster::new(4)).await;

        assert_eq!(compaction_requested(&pool).await.as_deref(), Some("1"));
    }

    #[tokio::test]
    async fn a_sweep_on_an_incremental_database_returns_pages_without_a_startup_request() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("incremental.db");
        let pool = db::create_write_pool(path.to_str().unwrap()).await.unwrap();
        seed_duplicate_output(&pool, 1024 * 1024, 0).await;
        let pages_before = PageStats::read(&pool).await.unwrap().page_count;

        run_scheduled_sweep(&pool, &pool, &StorageMaintenanceBroadcaster::new(4)).await;

        let after = PageStats::read(&pool).await.unwrap();
        assert_eq!(after.free_pages, 0);
        // The duplicated megabyte was half of the file.
        let pages_after = after.page_count;
        assert!(
            pages_after < pages_before * 2 / 3,
            "{pages_before} -> {pages_after}"
        );
        assert_eq!(compaction_requested(&pool).await, None);
        pool.close().await;
    }

    /// An archived feature past the window whose `rows` tool outputs of
    /// about 1 MiB each shrink to a few KiB once compacted.
    async fn seed_due_feature(pool: &SqlitePool, rows: i64) {
        sqlx::raw_sql(
            "CREATE TABLE maintenance_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, \
             updated_at TEXT NOT NULL DEFAULT (datetime('now'))); \
             CREATE TABLE features (id INTEGER PRIMARY KEY, status TEXT NOT NULL, \
             archived_at TEXT, compacted_at TEXT, content_compacted_at TEXT); \
             CREATE TABLE agent_sessions (id INTEGER PRIMARY KEY, feature_id INTEGER NOT NULL); \
             CREATE TABLE agent_messages (id INTEGER PRIMARY KEY, session_id INTEGER NOT NULL, \
             content TEXT NOT NULL, message_type TEXT NOT NULL, tool_name TEXT, tool_use_id TEXT, \
             created_at TEXT NOT NULL DEFAULT (datetime('now'))); \
             INSERT INTO maintenance_state (key, value) \
             VALUES ('initial_optimization_completed', '1'); \
             INSERT INTO features (id, status, archived_at) \
             VALUES (1, 'archived', datetime('now', '-60 days')); \
             INSERT INTO agent_sessions (id, feature_id) VALUES (1, 1);",
        )
        .execute(pool)
        .await
        .unwrap();
        let output = "a line of a very large file being read\n".repeat(27_000);
        for id in 1..=rows {
            sqlx::query(
                "INSERT INTO agent_messages \
                 (id, session_id, content, message_type, tool_name, created_at) \
                 VALUES (?, 1, ?, 'tool_result', 'Read', datetime('now', '-400 days'))",
            )
            .bind(id)
            .bind(&output)
            .execute(pool)
            .await
            .unwrap();
        }
    }

    /// "Run cleanup now" must not report completion while it still holds the
    /// runner returning free pages: a second click would be refused as
    /// already running, and the reported size would still be the old one.
    #[tokio::test]
    async fn a_manual_cleanup_reports_completion_once_its_space_is_returned() {
        use crate::domain::settings_store;

        settings_store::global_set("retention_compact_archived_enabled", "true")
            .await
            .unwrap();
        settings_store::global_set("retention_compact_archived_days", "30")
            .await
            .unwrap();
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("incremental.db");
        let pool = db::create_write_pool(path.to_str().unwrap()).await.unwrap();
        // About 8 MiB freed: more than one reclaim chunk, so a pass that is
        // still running is caught between two chunks.
        seed_due_feature(&pool, 8).await;
        let events = StorageMaintenanceBroadcaster::new(64);
        let mut receiver = events.subscribe();

        let run = events.try_begin_run().expect("runner is free");
        spawn_cleanup(pool.clone(), pool.clone(), events.clone(), run);
        loop {
            match receiver.recv().await.unwrap() {
                StorageMaintenanceEvent::Completed { .. } => break,
                event @ (StorageMaintenanceEvent::Failed { .. }
                | StorageMaintenanceEvent::Cancelled { .. }) => panic!("{event:?}"),
                _ => {}
            }
        }

        assert_eq!(PageStats::read(&pool).await.unwrap().free_pages, 0);
        assert!(
            events.try_begin_run().is_some(),
            "a run requested on completion must be accepted"
        );
        pool.close().await;
    }

    #[tokio::test]
    async fn scheduled_sweep_runs_reads_on_query_only_read_pool_and_writes_on_write_pool() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("maintenance.db");
        let path_str = path.to_str().unwrap();

        let write_pool = db::create_write_pool(path_str).await.unwrap();
        sqlx::raw_sql(TEST_SCHEMA)
            .execute(&write_pool)
            .await
            .unwrap();
        let read_pool = db::create_read_pool(path_str).await.unwrap();

        run_scheduled_sweep(
            &read_pool,
            &write_pool,
            &StorageMaintenanceBroadcaster::new(4),
        )
        .await;

        let content =
            sqlx::query_scalar::<_, String>("SELECT content FROM agent_messages WHERE id = 1")
                .fetch_one(&read_pool)
                .await
                .unwrap();
        assert_eq!(content, r#"{"command":"test"}"#);
        assert_eq!(
            state::get(&read_pool, state::INITIAL_OPTIMIZATION_COMPLETED)
                .await
                .as_deref(),
            Some("1")
        );

        read_pool.close().await;
        write_pool.close().await;
    }
}
