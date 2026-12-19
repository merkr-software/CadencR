use sqlx::migrate::Migrator;
use sqlx::sqlite::SqlitePoolOptions;

const VERSION: i64 = 20261211110000;

/// Existing projects keep their rows and children; their origin is unknown
/// (NULL) until the lazy backfill reads it from git.
#[tokio::test]
async fn existing_projects_gain_empty_origin_columns() {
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
    sqlx::raw_sql(
        "PRAGMA foreign_keys = ON;
         INSERT INTO projects (id, name, path) VALUES (1, 'a', '/a'), (2, 'b', '/b');
         INSERT INTO features (id, project_id, title, status) VALUES (1, 2, 'f', 'active');",
    )
    .execute(&pool)
    .await
    .unwrap();

    migrator.run(&pool).await.unwrap();

    let rows: Vec<(i64, String, Option<String>, Option<String>)> =
        sqlx::query_as("SELECT id, name, origin_url, origin_identity FROM projects ORDER BY id")
            .fetch_all(&pool)
            .await
            .unwrap();
    assert_eq!(
        rows,
        vec![(1, "a".into(), None, None), (2, "b".into(), None, None)]
    );
    let feature_project: i64 = sqlx::query_scalar("SELECT project_id FROM features WHERE id = 1")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(feature_project, 2);
    let plan: Vec<(i64, i64, i64, String)> = sqlx::query_as(
        "EXPLAIN QUERY PLAN SELECT id FROM projects WHERE origin_identity = 'github.com/o/r' COLLATE NOCASE",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert!(
        plan.iter()
            .any(|row| row.3.contains("idx_projects_origin_identity")),
        "{plan:?}"
    );
    let violations: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM pragma_foreign_key_check")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(violations, 0);
}

/// Exact identity lookups (every host but the case-insensitive forges) get an
/// index of their own; the NOCASE one still serves the others.
#[tokio::test]
async fn exact_and_case_insensitive_lookups_both_use_an_index() {
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect("sqlite::memory:")
        .await
        .unwrap();
    sqlx::migrate!("./migrations").run(&pool).await.unwrap();
    for (query, index) in [
        (
            "SELECT id FROM projects WHERE origin_identity = 'git.corp/O/R'",
            "idx_projects_origin_identity_exact",
        ),
        (
            "SELECT id FROM projects WHERE origin_identity = 'github.com/o/r' COLLATE NOCASE",
            "idx_projects_origin_identity ",
        ),
    ] {
        let plan: Vec<(i64, i64, i64, String)> =
            sqlx::query_as(sqlx::AssertSqlSafe(format!("EXPLAIN QUERY PLAN {query}")))
                .fetch_all(&pool)
                .await
                .unwrap();
        assert!(
            plan.iter().any(|row| format!("{} ", row.3).contains(index)),
            "{query}: {plan:?}"
        );
    }
}
