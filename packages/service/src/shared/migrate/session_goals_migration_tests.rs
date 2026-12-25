use sqlx::migrate::Migrator;
use sqlx::sqlite::SqlitePoolOptions;

const VERSION: i64 = 20261225090000;

/// The table joins a database that already holds conversations, leaves them
/// alone, and a goal goes with its session.
#[tokio::test]
async fn goals_join_existing_sessions_and_go_with_them() {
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
         INSERT INTO features (id, project_id, title, status) VALUES (11, 1, 'f', 'active');
         INSERT INTO agent_sessions (id, feature_id, agent_type, status)
             VALUES (8, 11, 'session', 'idle');",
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
    assert_eq!(count("SELECT COUNT(*) FROM agent_sessions").await, 1);
    sqlx::raw_sql(
        "INSERT INTO session_goals (session_id, runtime_session_id, goal) VALUES (8, 't', '{}');
         DELETE FROM agent_sessions WHERE id = 8;",
    )
    .execute(&pool)
    .await
    .unwrap();
    assert_eq!(count("SELECT COUNT(*) FROM session_goals").await, 0);
    assert_eq!(
        count("SELECT COUNT(*) FROM pragma_foreign_key_check").await,
        0
    );
}
