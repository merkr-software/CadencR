use sqlx::migrate::Migrator;
use sqlx::sqlite::SqlitePoolOptions;

const VERSION: i64 = 20261231140000;

/// The tables join a database that already holds conversations, leave them
/// alone, and their rows go with what they point to.
#[tokio::test]
async fn follow_ups_join_existing_rows_and_go_with_them() {
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect("sqlite::memory:")
        .await
        .unwrap();
    let migrator = super::MIGRATOR;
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
    sqlx::raw_sql(
        "PRAGMA foreign_keys = ON;
         INSERT INTO projects (id, name, path) VALUES (1, 'p', '/p');
         INSERT INTO features (id, project_id, title, status)
             VALUES (11, 1, 'f', 'active'), (12, 1, 'g', 'archived');
         INSERT INTO agent_sessions (id, feature_id, agent_type, status)
             VALUES (8, 11, 'session', 'idle'), (9, 12, 'session', 'idle');",
    )
    .execute(&pool)
    .await
    .unwrap();

    migrator.run(&pool).await.unwrap();

    let count = |sql: &'static str| {
        let pool = pool.clone();
        async move {
            sqlx::query_scalar::<_, i64>(sql)
                .fetch_one(&pool)
                .await
                .unwrap()
        }
    };
    assert_eq!(count("SELECT COUNT(*) FROM features").await, 2);
    // Off by default, for every conversation there was.
    assert_eq!(count("SELECT COUNT(*) FROM pr_autopilots").await, 0);
    sqlx::raw_sql(
        "INSERT INTO pr_autopilots (feature_id, activation, pr_number, branch, state)
             VALUES (11, 'a', 1, 'x', 'watching'), (12, 'b', 2, 'y', 'watching');
         INSERT INTO pr_autopilot_attempts (feature_id, cause, session_id, message_uuid, status)
             VALUES (11, 'ci:abc', 8, 'm1', 'working'), (12, 'ci:abc', 9, 'm2', 'working');",
    )
    .execute(&pool)
    .await
    .unwrap();
    let twice = sqlx::query(
        "INSERT INTO pr_autopilot_attempts (feature_id, cause, session_id, message_uuid, status)
         VALUES (11, 'ci:abc', 8, 'm3', 'sending')",
    )
    .execute(&pool)
    .await;
    assert!(twice.is_err(), "one attempt per failure");

    sqlx::raw_sql(
        "DELETE FROM pr_autopilots WHERE feature_id = 11;
         DELETE FROM agent_sessions WHERE id = 9;",
    )
    .execute(&pool)
    .await
    .unwrap();
    assert_eq!(count("SELECT COUNT(*) FROM pr_autopilot_attempts").await, 0);
    sqlx::raw_sql("DELETE FROM features WHERE id = 12;")
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(count("SELECT COUNT(*) FROM pr_autopilots").await, 0);
    assert_eq!(
        count("SELECT COUNT(*) FROM pragma_foreign_key_check").await,
        0
    );
}
