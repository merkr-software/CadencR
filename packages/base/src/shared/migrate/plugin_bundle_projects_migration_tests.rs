use sqlx::migrate::Migrator;
use sqlx::sqlite::SqlitePoolOptions;
use sqlx::SqlitePool;

const VERSION: i64 = 20261225100000;

/// `(id, name, kind, authoring_target, plugin_id, origin_identity)`.
type ProjectRow = (
    i64,
    String,
    String,
    Option<String>,
    Option<String>,
    Option<String>,
);

const PROJECTS: &str = "SELECT id, name, kind, authoring_target, plugin_id, origin_identity \
                        FROM projects ORDER BY id";

/// A database as it was before the migration: an ordinary project, a legacy
/// theme project, one marked project of each kind, and children of every one.
async fn seeded_pool() -> SqlitePool {
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect("sqlite::memory:")
        .await
        .unwrap();
    let before = Migrator {
        migrations: super::MIGRATOR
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
         INSERT INTO projects (id, name, path, kind, authoring_target, plugin_id, origin_identity)
         VALUES (1, 'Ordinary', '/ordinary', 'user', NULL, NULL, 'github.com/acme/app'),
                (2, 'Old theme', '/old', 'theme', NULL, NULL, NULL),
                (3, 'Theme: Dusk', '/dusk', 'user', 'theme', 'dusk', NULL),
                (4, 'Provider: Pi', '/pi', 'user', 'provider', 'pi', NULL),
                (5, 'Tab: Graph', '/graph', 'user', 'tab', 'graph', NULL);
         INSERT INTO features (id, project_id, title, status)
         VALUES (10, 1, 'f', 'active'), (20, 2, 'f', 'active'), (30, 3, 'f', 'active'),
                (40, 4, 'f', 'active'), (50, 5, 'f', 'active');
         INSERT INTO plugin_tab_enablements (plugin_id, project_id, enabled)
         VALUES ('graph', NULL, 0), ('graph', 5, 1);
         INSERT INTO plugin_tab_storage (plugin_id, project_id, key, value)
         VALUES ('graph', 5, 'k', '1');
         INSERT INTO plugin_tab_indicators (feature_id, plugin_id, indicators)
         VALUES (50, 'graph', '[{\"icon\":\"clock\"}]');",
    )
    .execute(&pool)
    .await
    .unwrap();
    pool
}

async fn count(pool: &SqlitePool, table: &str) -> i64 {
    sqlx::query_scalar(sqlx::AssertSqlSafe(format!("SELECT COUNT(*) FROM {table}")))
        .fetch_one(pool)
        .await
        .unwrap()
}

/// Every project, its marker and its children come out as they went in.
#[tokio::test]
async fn widening_the_marker_changes_no_project_and_no_child() {
    let pool = seeded_pool().await;
    let tables = [
        "features",
        "plugin_tab_enablements",
        "plugin_tab_storage",
        "plugin_tab_indicators",
    ];
    let before: Vec<ProjectRow> = sqlx::query_as(PROJECTS).fetch_all(&pool).await.unwrap();
    assert_eq!(before.len(), 5);
    let mut children = Vec::new();
    for table in tables {
        children.push(count(&pool, table).await);
    }

    super::MIGRATOR.run(&pool).await.unwrap();

    let after: Vec<ProjectRow> = sqlx::query_as(PROJECTS).fetch_all(&pool).await.unwrap();
    assert_eq!(after, before);
    for (table, expected) in tables.into_iter().zip(children) {
        assert_eq!(count(&pool, table).await, expected, "{table}");
    }
    assert_eq!(count(&pool, "pragma_foreign_key_check").await, 0);
    assert_eq!(
        count(
            &pool,
            "sqlite_master WHERE name = '_project_authoring_marker_backup'"
        )
        .await,
        0
    );
}

/// A plugin of several parts gets a project; the marker's rules still hold.
#[tokio::test]
async fn a_plugin_project_is_accepted_and_the_marker_stays_strict() {
    let pool = seeded_pool().await;
    let plugin = "INSERT INTO projects (name, path, authoring_target, plugin_id) \
                  VALUES ('Plugin: Aurora', '/aurora', 'plugin', 'aurora')";
    assert!(
        sqlx::query(plugin).execute(&pool).await.is_err(),
        "refused before the migration"
    );
    super::MIGRATOR.run(&pool).await.unwrap();

    sqlx::query(plugin).execute(&pool).await.unwrap();
    for invalid in [
        // Unknown target, a target without an id, an id without a target, a second owner.
        "INSERT INTO projects (name, path, authoring_target, plugin_id) VALUES ('x', '/x', 'bogus', 'x')",
        "INSERT INTO projects (name, path, authoring_target) VALUES ('x', '/x', 'plugin')",
        "INSERT INTO projects (name, path, plugin_id) VALUES ('x', '/x', 'x')",
        "INSERT INTO projects (name, path, authoring_target, plugin_id) VALUES ('x', '/x', 'plugin', 'aurora')",
        "INSERT INTO projects (name, path, authoring_target, plugin_id) VALUES ('x', '/x', 'tab', 'graph')",
    ] {
        assert!(sqlx::query(invalid).execute(&pool).await.is_err(), "{invalid}");
    }
    // The children still point at `projects`: one with conversations stays,
    // and deleting one takes its plugin rows, and only them.
    let delete = "DELETE FROM projects WHERE id = 5";
    assert!(sqlx::query(delete).execute(&pool).await.is_err());
    sqlx::query("DELETE FROM features WHERE id = 50")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query(delete).execute(&pool).await.unwrap();
    assert_eq!(count(&pool, "plugin_tab_enablements").await, 1);
    assert_eq!(count(&pool, "plugin_tab_storage").await, 0);
    assert_eq!(count(&pool, "pragma_foreign_key_check").await, 0);
}
