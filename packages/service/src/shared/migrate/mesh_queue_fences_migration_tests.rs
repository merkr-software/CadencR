use sqlx::migrate::Migrator;
use sqlx::sqlite::SqlitePoolOptions;
use sqlx::SqlitePool;

const VERSION: i64 = 20261212110000;

async fn pool_before_fences() -> (SqlitePool, Migrator) {
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect("sqlite::memory:")
        .await
        .unwrap();
    let migrator = sqlx::migrate!("./migrations");
    let before = Migrator {
        migrations: migrator
            .iter()
            .filter(|m| m.version < VERSION)
            .cloned()
            .collect::<Vec<_>>()
            .into(),
        ..Migrator::DEFAULT
    };
    before.run(&pool).await.unwrap();
    (pool, migrator)
}

/// Rows written before the fences keep their data: a launch left
/// `delivering` has no lease (so it reads as expired), a schedule starts at
/// revision 0 with no remembered run, a key has no claim token.
#[tokio::test]
async fn existing_rows_read_as_unfenced() {
    let (pool, migrator) = pool_before_fences().await;
    sqlx::raw_sql(
        "PRAGMA foreign_keys = ON;
         INSERT INTO projects (id, name, path) VALUES (1, 'p', '/p');
         INSERT INTO schedules (id, prompt, target_kind, project_id, recurrence_kind,
                interval_seconds, target_node_id, last_queue_uuid)
             VALUES (50, 'review', 'new_conversation', 1, 'interval', 3600, 'auto', 'u1');
         INSERT INTO mesh_launch_queue (uuid, target_node_id, project_id, origin_identity,
                remote_url, prompt, branch, requested_by_kind, requested_by, schedule_id, state,
                sent_at)
             VALUES ('u1', 'node-b', 1, 'github.com/a/b', 'https://github.com/a/b.git', 'go',
                '{}', 'node', 'node-a', 50, 'delivering', '2026-12-11T00:00:00Z');
         INSERT INTO mesh_spawn_requests (idempotency_key, from_node_id, feature_id)
             VALUES ('k1', 'node-a', 7);",
    )
    .execute(&pool)
    .await
    .unwrap();

    migrator.run(&pool).await.unwrap();

    let launch: (
        String,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
    ) = sqlx::query_as(
        "SELECT state, sent_at, lease_token, lease_until, outcome_pending_since
             FROM mesh_launch_queue WHERE uuid = 'u1'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(launch.0, "delivering");
    assert!(launch.1.is_some());
    assert_eq!((launch.2, launch.3, launch.4), (None, None, None));
    let schedule: (i64, Option<String>, Option<i64>, Option<String>, String) = sqlx::query_as(
        "SELECT revision, run_occurrence, run_revision, run_node_id, last_queue_uuid
         FROM schedules WHERE id = 50",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(schedule, (0, None, None, None, "u1".into()));
    let key: (Option<i64>, Option<String>) = sqlx::query_as(
        "SELECT feature_id, claim_token FROM mesh_spawn_requests WHERE idempotency_key = 'k1'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(key, (Some(7), None));
    let violations: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM pragma_foreign_key_check")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(violations, 0);
}
