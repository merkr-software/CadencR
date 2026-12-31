use sqlx::migrate::Migrator;
use sqlx::sqlite::SqlitePoolOptions;

const VERSION: i64 = 20261230100000;

/// Existing conversations keep their status, empty ones included, and the
/// legacy 'draft' status still becomes 'active'.
#[tokio::test]
async fn existing_conversations_stay_and_provisional_ones_are_accepted() {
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
             VALUES (11, 1, 'empty', 'active'), (12, 1, 'old', 'archived');
         INSERT INTO agent_sessions (id, feature_id, agent_type) VALUES (50, 11, 'claude_code');",
    )
    .execute(&pool)
    .await
    .unwrap();
    let provisional = "INSERT INTO features (id, project_id, title, status) \
                       VALUES (13, 1, '', 'provisional')";
    assert!(sqlx::query(provisional).execute(&pool).await.is_err());

    migrator.run(&pool).await.unwrap();

    sqlx::query(provisional).execute(&pool).await.unwrap();
    sqlx::query(
        "INSERT INTO features (id, project_id, title, status) VALUES (14, 1, 'd', 'draft')",
    )
    .execute(&pool)
    .await
    .unwrap();
    let rows: Vec<(i64, String, Option<String>)> =
        sqlx::query_as("SELECT id, status, project_chosen_at FROM features ORDER BY id")
            .fetch_all(&pool)
            .await
            .unwrap();
    assert_eq!(
        rows,
        [
            (11, "active".to_owned(), None),
            (12, "archived".to_owned(), None),
            (13, "provisional".to_owned(), None),
            (14, "active".to_owned(), None),
        ]
    );
    for status in ["deleted", ""] {
        let refused = sqlx::query("UPDATE features SET status = ? WHERE id = 13")
            .bind(status)
            .execute(&pool)
            .await;
        assert!(refused.is_err(), "{status:?} is not a status");
    }
    sqlx::query("UPDATE features SET status = 'active' WHERE id = 13")
        .execute(&pool)
        .await
        .unwrap();
    let violations: Vec<(String, Option<i64>, String, i64)> =
        sqlx::query_as("PRAGMA foreign_key_check")
            .fetch_all(&pool)
            .await
            .unwrap();
    assert!(violations.is_empty());
}
