use sqlx::migrate::Migrator;
use sqlx::sqlite::SqlitePoolOptions;
use sqlx::SqlitePool;

const RESTART_WORK: i64 = 20261126120000;
const DROP_QUIT_INTENT: i64 = 20261227090000;

/// A database that has run every migration older than `version`.
async fn database_before(version: i64) -> SqlitePool {
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect("sqlite::memory:")
        .await
        .unwrap();
    let before = Migrator {
        migrations: super::MIGRATOR
            .iter()
            .filter(|m| m.version < version)
            .cloned()
            .collect::<Vec<_>>()
            .into(),
        ..Migrator::DEFAULT
    };
    before.run(&pool).await.unwrap();
    pool
}

async fn count(pool: &SqlitePool, sql: &'static str) -> i64 {
    sqlx::query_scalar(sql).fetch_one(pool).await.unwrap()
}

/// The choice an older desktop left for the next start goes with its table;
/// the work it was about, captured apart, stays.
#[tokio::test]
async fn the_quit_intent_leaves_without_the_captured_work() {
    let pool = database_before(DROP_QUIT_INTENT).await;
    sqlx::raw_sql(
        "PRAGMA foreign_keys = ON;
         INSERT INTO projects (id, name, path) VALUES (1, 'p', '/p');
         INSERT INTO features (id, project_id, title, status) VALUES (1, 1, 'f', 'active');
         INSERT INTO agent_sessions (id, feature_id, agent_type) VALUES (10, 1, 'session');
         INSERT INTO agent_user_stops (session_id, stopped_at) VALUES (10, '2026-11-25');
         INSERT INTO restart_continuations (session_id, cause, intent, app_version)
             VALUES (10, 'shutdown', 'resume', '0.16.4');
         INSERT INTO restart_quit_intent (id, resume_turns, resume_background_work)
             VALUES (1, 0, 1);",
    )
    .execute(&pool)
    .await
    .unwrap();

    super::MIGRATOR.run(&pool).await.unwrap();

    let table = "SELECT COUNT(*) FROM sqlite_master WHERE name = 'restart_quit_intent'";
    assert_eq!(count(&pool, table).await, 0);
    let pending = "SELECT COUNT(*) FROM restart_continuations WHERE session_id = 10";
    assert_eq!(count(&pool, pending).await, 1);
    assert_eq!(
        count(&pool, "SELECT COUNT(*) FROM agent_user_stops").await,
        1
    );
    let violations = "SELECT COUNT(*) FROM pragma_foreign_key_check";
    assert_eq!(count(&pool, violations).await, 0);
}

#[tokio::test]
async fn existing_work_and_stops_survive_the_upgrade() {
    let pool = database_before(RESTART_WORK).await;
    sqlx::raw_sql(
        "PRAGMA foreign_keys = ON;
         INSERT INTO projects (id, name, path) VALUES (1, 'p', '/p');
         INSERT INTO features (id, project_id, title, status) VALUES (1, 1, 'f', 'active');
         INSERT INTO agent_sessions (id, feature_id, agent_type) VALUES
             (10, 1, 'session'), (11, 1, 'session');
         INSERT INTO agent_sessions (id, feature_id, agent_type, status) VALUES
             (12, 1, 'session', 'running');
         INSERT INTO agent_background_work (session_id) VALUES (10);
         INSERT INTO agent_user_stops (session_id, stopped_at) VALUES (11, '2026-11-25');
         INSERT INTO agent_user_stops (session_id, stopped_at) VALUES (12, '2026-11-25');
         INSERT INTO agent_messages (session_id, role, content, message_type) VALUES
             (11, 'system', '', 'turn_interrupted');",
    )
    .execute(&pool)
    .await
    .unwrap();

    super::MIGRATOR.run(&pool).await.unwrap();

    let reader: Option<String> =
        sqlx::query_scalar("SELECT reader_id FROM agent_background_work WHERE session_id = 10")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert!(
        reader.is_none(),
        "work left by an older service is still discoverable"
    );
    let (stopped_at, pending): (String, Option<bool>) = sqlx::query_as(
        "SELECT stopped_at, marker_pending FROM agent_user_stops WHERE session_id = 11",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(stopped_at, "2026-11-25");
    assert!(
        pending.is_none(),
        "startup checks legacy stops against their transcripts"
    );
    let markers: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM agent_messages WHERE session_id = 11")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(markers, 1);
    let missing: Option<bool> =
        sqlx::query_scalar("SELECT marker_pending FROM agent_user_stops WHERE session_id = 12")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert!(missing.is_none());
    let violations = "SELECT COUNT(*) FROM pragma_foreign_key_check";
    assert_eq!(count(&pool, violations).await, 0);
}
