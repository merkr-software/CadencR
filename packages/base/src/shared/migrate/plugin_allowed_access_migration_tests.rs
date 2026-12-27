use sqlx::migrate::Migrator;
use sqlx::sqlite::SqlitePoolOptions;

const VERSION: i64 = 20261226090000;

/// The table joins a database that already holds consents and leaves them
/// alone: what they allowed is known by hash only, so no plugin starts with
/// anything allowed.
#[tokio::test]
async fn recorded_consents_stay_and_no_plugin_starts_allowed() {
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
         INSERT INTO plugin_tab_consents (plugin_id, permissions_hash, setup_pending)
             VALUES ('graph', 'h1', 0), ('suite-tab', 'h2', 1);",
    )
    .execute(&pool)
    .await
    .unwrap();

    migrator.run(&pool).await.unwrap();

    let consents: Vec<(String, String, i64)> = sqlx::query_as(
        "SELECT plugin_id, permissions_hash, setup_pending FROM plugin_tab_consents ORDER BY plugin_id",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    let kept = [("graph", "h1", 0), ("suite-tab", "h2", 1)];
    assert_eq!(
        consents,
        kept.map(|(id, hash, pending)| (id.into(), hash.into(), pending))
    );
    let allowed: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM plugin_allowed_access")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(allowed, 0);

    let allow = |source: &'static str, access: &'static str| {
        sqlx::query(
            "INSERT INTO plugin_allowed_access (source, plugin_id, access) VALUES (?, 'suite', ?)",
        )
        .bind(source)
        .bind(access)
        .execute(&pool)
    };
    allow("local", "\"run\"").await.unwrap();
    allow("marketplace", "\"run\"").await.unwrap();
    assert!(
        allow("local", "\"run\"").await.is_err(),
        "each access once per plugin"
    );
    assert!(
        allow("elsewhere", "\"run\"").await.is_err(),
        "a known source"
    );
}
