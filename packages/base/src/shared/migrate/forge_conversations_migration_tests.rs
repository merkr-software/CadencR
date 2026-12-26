use sqlx::migrate::Migrator;
use sqlx::sqlite::SqlitePoolOptions;

const VERSION: i64 = 20261226100000;

/// The tables join a database that already holds conversations and leave them
/// alone. A link goes with its conversation; a finding outlives it.
#[tokio::test]
async fn links_go_with_their_conversation_and_findings_stay() {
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

    let link = "INSERT INTO forge_conversations (feature_id, kind, repository, number, purpose) \
                VALUES (?, 'pull', 'https://github.com/acme/repo', 7, 'review')";
    for feature in [11, 12] {
        sqlx::query(link)
            .bind(feature)
            .execute(&pool)
            .await
            .unwrap();
    }
    assert!(sqlx::query(link).bind(11).execute(&pool).await.is_err());
    assert!(sqlx::query(link).bind(99).execute(&pool).await.is_err());
    sqlx::query(
        "INSERT INTO pull_request_findings \
             (feature_id, repository, number, head_sha, path, line, side, severity, title, body) \
         VALUES (11, 'https://github.com/acme/repo', 7, 'abc', 'a.rs', 3, 'new', 'must_fix', 't', 'b')",
    )
    .execute(&pool)
    .await
    .unwrap();

    sqlx::query("DELETE FROM features WHERE id = 11")
        .execute(&pool)
        .await
        .unwrap();

    let links: Vec<i64> = sqlx::query_scalar("SELECT feature_id FROM forge_conversations")
        .fetch_all(&pool)
        .await
        .unwrap();
    assert_eq!(links, [12]);
    // GitHub's names are the same in any case.
    let kept: (Option<i64>, String) = sqlx::query_as(
        "SELECT feature_id, status FROM pull_request_findings \
         WHERE repository = 'https://github.com/Acme/Repo'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(kept, (None, "open".into()));
    let violations: Vec<(String, Option<i64>, String, i64)> =
        sqlx::query_as("PRAGMA foreign_key_check")
            .fetch_all(&pool)
            .await
            .unwrap();
    assert!(violations.is_empty());
}
