use sqlx::migrate::Migrator;
use sqlx::sqlite::SqlitePoolOptions;

const VERSION: i64 = 20261206173000;

/// `(id, status, archived_at, compacted_at, content_compacted_at)`.
type FeatureRow = (i64, String, Option<String>, Option<String>, Option<String>);

/// Features the Bash-only sweep already walked keep a durable marker and are
/// queued for the current rules; nothing else changes and no message is read.
#[tokio::test]
async fn walked_features_are_marked_and_queued_for_the_current_rules() {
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
         INSERT INTO projects (id, name, path) VALUES (1, 'p', '/p');
         INSERT INTO features (id, project_id, title, status, archived_at) VALUES
             (1, 1, 'walked', 'archived', '2026-09-01 10:00:00'),
             (2, 1, 'archived, not walked', 'archived', '2026-11-30 10:00:00'),
             (3, 1, 'active', 'active', NULL);
         INSERT INTO agent_sessions (id, feature_id, agent_type) VALUES (1, 1, 'session');
         INSERT INTO agent_messages (session_id, role, content, message_type) VALUES
             (1, 'tool', 'output', 'tool_result');
         -- Stamped after its last message, as the sweep does.
         UPDATE features SET compacted_at = '2026-10-01 03:00:00' WHERE id = 1;",
    )
    .execute(&pool)
    .await
    .unwrap();

    migrator.run(&pool).await.unwrap();

    let rows: Vec<FeatureRow> = sqlx::query_as(
        "SELECT id, status, archived_at, compacted_at, content_compacted_at \
             FROM features ORDER BY id",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(
        rows,
        vec![
            (
                1,
                "archived".into(),
                Some("2026-09-01 10:00:00".into()),
                None,
                Some("2026-10-01 03:00:00".into()),
            ),
            (
                2,
                "archived".into(),
                Some("2026-11-30 10:00:00".into()),
                None,
                None,
            ),
            (3, "active".into(), None, None, None),
        ]
    );
    let content: String = sqlx::query_scalar("SELECT content FROM agent_messages")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(content, "output");
    let violations: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM pragma_foreign_key_check")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(violations, 0);
}
