use sqlx::migrate::Migrator;
use sqlx::sqlite::SqlitePoolOptions;

const VERSION: i64 = 20261223180000;

/// The table joins a database that already holds conversations and
/// schedules, leaves them alone, and its rows go with what they point to.
#[tokio::test]
async fn pauses_join_existing_rows_and_go_with_them() {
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
             VALUES (11, 1, 'f', 'active'), (12, 1, 'g', 'active');
         INSERT INTO agent_sessions (id, feature_id, agent_type, status)
             VALUES (8, 11, 'session', 'idle'), (9, 12, 'session', 'idle');
         INSERT INTO schedules (id, prompt, target_kind, feature_id, recurrence_kind, timezone)
             VALUES (5, 'later', 'conversation', 11, 'once', 'UTC');",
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
    assert_eq!(count("SELECT COUNT(*) FROM schedules").await, 1);
    sqlx::raw_sql(
        "INSERT INTO quota_pauses
             (feature_id, session_id, provider, resets_at, last_user_message_id, schedule_id)
         VALUES (11, 8, 'a', 100, 0, 5), (12, 9, 'b', 200, 0, NULL);
         DELETE FROM schedules WHERE id = 5;",
    )
    .execute(&pool)
    .await
    .unwrap();
    assert_eq!(count("SELECT MIN(feature_id) FROM quota_pauses").await, 12);
    sqlx::raw_sql("DELETE FROM agent_sessions WHERE id = 9; DELETE FROM features WHERE id = 12;")
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(count("SELECT COUNT(*) FROM quota_pauses").await, 0);
    assert_eq!(
        count("SELECT COUNT(*) FROM pragma_foreign_key_check").await,
        0
    );
}
