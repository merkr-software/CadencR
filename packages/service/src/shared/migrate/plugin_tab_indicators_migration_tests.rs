use sqlx::migrate::Migrator;
use sqlx::sqlite::SqlitePoolOptions;

const VERSION: i64 = 20261225090100;

/// The table joins a database that already holds conversations, leaves them
/// alone, and its rows go with the conversation they are shown on.
#[tokio::test]
async fn indicators_join_existing_conversations_and_go_with_them() {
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
             VALUES (11, 1, 'f', 'active'), (12, 1, 'g', 'active');",
    )
    .execute(&pool)
    .await
    .unwrap();

    migrator.run(&pool).await.unwrap();

    let features: Vec<i64> = sqlx::query_scalar("SELECT id FROM features ORDER BY id")
        .fetch_all(&pool)
        .await
        .unwrap();
    assert_eq!(features, [11, 12]);
    let insert = "INSERT INTO plugin_tab_indicators (feature_id, plugin_id, indicators) \
                  VALUES (?, 'ci', '[{\"icon\":\"x\"}]')";
    for feature in features {
        sqlx::query(insert)
            .bind(feature)
            .execute(&pool)
            .await
            .unwrap();
    }
    let duplicate = sqlx::query(insert).bind(11).execute(&pool).await;
    assert!(duplicate.is_err(), "one list per conversation and plugin");
    let orphan = sqlx::query(insert).bind(99).execute(&pool).await;
    assert!(orphan.is_err(), "no list without its conversation");

    sqlx::query("DELETE FROM features WHERE id = 11")
        .execute(&pool)
        .await
        .unwrap();
    let shown: Vec<i64> = sqlx::query_scalar("SELECT feature_id FROM plugin_tab_indicators")
        .fetch_all(&pool)
        .await
        .unwrap();
    assert_eq!(shown, [12]);
    let violations: Vec<(String, Option<i64>, String, i64)> =
        sqlx::query_as("PRAGMA foreign_key_check")
            .fetch_all(&pool)
            .await
            .unwrap();
    assert!(violations.is_empty());
}
