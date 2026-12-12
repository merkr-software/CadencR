use sqlx::migrate::Migrator;
use sqlx::sqlite::SqlitePoolOptions;
use sqlx::SqlitePool;

const VERSION: i64 = 20261211160000;

async fn pool_before_queue() -> (SqlitePool, Migrator) {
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

async fn violations(pool: &SqlitePool) -> i64 {
    sqlx::query_scalar("SELECT COUNT(*) FROM pragma_foreign_key_check")
        .fetch_one(pool)
        .await
        .unwrap()
}

/// Existing schedules keep running here: every machine column is empty.
#[tokio::test]
async fn existing_schedules_stay_on_this_machine() {
    let (pool, migrator) = pool_before_queue().await;
    sqlx::raw_sql(
        "PRAGMA foreign_keys = ON;
         INSERT INTO projects (id, name, path) VALUES (1, 'p', '/p');
         INSERT INTO features (id, project_id, title, status) VALUES (11, 1, 'f', 'active');
         INSERT INTO schedules (id, prompt, target_kind, feature_id, recurrence_kind, interval_seconds)
             VALUES (50, 'review', 'conversation', 11, 'interval', 3600);",
    )
    .execute(&pool)
    .await
    .unwrap();

    migrator.run(&pool).await.unwrap();

    let row: (
        String,
        Option<String>,
        Option<i64>,
        Option<String>,
        Option<String>,
    ) = sqlx::query_as(
        "SELECT prompt, target_node_id, created_by_feature_id, paused_reason, last_queue_uuid
         FROM schedules WHERE id = 50",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(row, ("review".into(), None, None, None, None));
    assert_eq!(violations(&pool).await, 0);
}

/// One waiting launch per schedule; settled ones pile up; a deleted
/// schedule or project leaves its launches behind.
#[tokio::test]
async fn a_schedule_waits_with_one_launch_at_a_time() {
    let (pool, migrator) = pool_before_queue().await;
    migrator.run(&pool).await.unwrap();
    sqlx::raw_sql(
        "PRAGMA foreign_keys = ON;
         INSERT INTO projects (id, name, path) VALUES (1, 'p', '/p');
         INSERT INTO schedules (id, prompt, target_kind, project_id, recurrence_kind, interval_seconds, target_node_id)
             VALUES (50, 'review', 'new_conversation', 1, 'interval', 3600, 'node-b');",
    )
    .execute(&pool)
    .await
    .unwrap();
    let insert = "INSERT INTO mesh_launch_queue
        (uuid, target_node_id, project_id, origin_identity, remote_url, prompt, branch,
         requested_by_kind, requested_by, schedule_id, state)
        VALUES (?, 'node-b', 1, 'github.com/a/b', 'https://github.com/a/b.git', 'go', '{}',
         'node', 'node-a', 50, ?)";
    for (uuid, state) in [("u1", "skipped"), ("u2", "delivered"), ("u3", "waiting")] {
        sqlx::query(insert)
            .bind(uuid)
            .bind(state)
            .execute(&pool)
            .await
            .unwrap();
    }
    let second = sqlx::query(insert)
        .bind("u4")
        .bind("waiting")
        .execute(&pool)
        .await;
    assert!(second.unwrap_err().to_string().contains("UNIQUE"));
    let unknown = sqlx::query(insert)
        .bind("u5")
        .bind("queued")
        .execute(&pool)
        .await;
    assert!(unknown.unwrap_err().to_string().contains("CHECK"));

    sqlx::raw_sql("DELETE FROM schedules; DELETE FROM projects;")
        .execute(&pool)
        .await
        .unwrap();
    let left: Vec<(String, Option<i64>, Option<i64>)> =
        sqlx::query_as("SELECT uuid, schedule_id, project_id FROM mesh_launch_queue ORDER BY uuid")
            .fetch_all(&pool)
            .await
            .unwrap();
    assert_eq!(left.len(), 3);
    assert!(left
        .iter()
        .all(|(_, schedule, project)| schedule.is_none() && project.is_none()));
    assert_eq!(violations(&pool).await, 0);
}
