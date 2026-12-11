use sqlx::migrate::Migrator;
use sqlx::sqlite::SqlitePoolOptions;
use sqlx::SqlitePool;

const VERSION: i64 = 20261211100000;

async fn pool_before_mesh() -> (SqlitePool, Migrator) {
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
    (pool, migrator)
}

fn is_v4_uuid(value: &str) -> bool {
    uuid::Uuid::parse_str(value)
        .is_ok_and(|id| id.get_version_num() == 4 && id.hyphenated().to_string() == value)
}

/// Existing conversations and sessions get distinct v4 uuids; every child row
/// and foreign key survives.
#[tokio::test]
async fn existing_rows_are_backfilled_with_distinct_uuids() {
    let (pool, migrator) = pool_before_mesh().await;
    sqlx::raw_sql(
        "PRAGMA foreign_keys = ON;
         INSERT INTO projects (id, name, path) VALUES (1, 'p', '/p');
         INSERT INTO features (id, project_id, title, status) VALUES
             (1, 1, 'active', 'active'), (2, 1, 'archived', 'archived');
         INSERT INTO agent_sessions (id, feature_id, agent_type) VALUES
             (1, 1, 'session'), (2, 1, 'session'), (3, 2, 'session');
         INSERT INTO agent_messages (session_id, role, content, message_type) VALUES
             (1, 'user', 'hi', 'user_message');",
    )
    .execute(&pool)
    .await
    .unwrap();

    migrator.run(&pool).await.unwrap();

    for table in ["features", "agent_sessions"] {
        let uuids: Vec<String> = sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
            "SELECT uuid FROM {table} ORDER BY id"
        )))
        .fetch_all(&pool)
        .await
        .unwrap();
        assert!(
            uuids.iter().all(|uuid| is_v4_uuid(uuid)),
            "{table}: {uuids:?}"
        );
        let distinct: std::collections::HashSet<_> = uuids.iter().collect();
        assert_eq!(distinct.len(), uuids.len(), "{table}");
    }
    let messages: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM agent_messages")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(messages, 1);
    let violations: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM pragma_foreign_key_check")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(violations, 0);
}

/// An insert without a uuid gets one; an explicit one is kept; a set uuid
/// can neither change nor repeat.
#[tokio::test]
async fn new_rows_always_get_a_stable_unique_uuid() {
    let (pool, migrator) = pool_before_mesh().await;
    migrator.run(&pool).await.unwrap();
    let explicit = "0b7d5c2e-6f1a-4c3b-9d8e-1a2b3c4d5e6f";
    sqlx::raw_sql(sqlx::AssertSqlSafe(format!(
        "INSERT INTO projects (id, name, path) VALUES (1, 'p', '/p');
         INSERT INTO features (id, project_id, title) VALUES (1, 1, 'implicit');
         INSERT INTO features (id, project_id, title, uuid) VALUES (2, 1, 'explicit', '{explicit}');
         INSERT INTO agent_sessions (id, feature_id, agent_type) VALUES (1, 1, 'session');"
    )))
    .execute(&pool)
    .await
    .unwrap();

    let implicit: String = sqlx::query_scalar("SELECT uuid FROM features WHERE id = 1")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert!(is_v4_uuid(&implicit));
    let kept: String = sqlx::query_scalar("SELECT uuid FROM features WHERE id = 2")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(kept, explicit);
    let session: String = sqlx::query_scalar("SELECT uuid FROM agent_sessions WHERE id = 1")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert!(is_v4_uuid(&session));

    let changed = sqlx::query("UPDATE features SET uuid = 'other' WHERE id = 1")
        .execute(&pool)
        .await;
    assert!(changed.unwrap_err().to_string().contains("cannot change"));
    let cleared = sqlx::query("UPDATE agent_sessions SET uuid = NULL WHERE id = 1")
        .execute(&pool)
        .await;
    assert!(cleared.unwrap_err().to_string().contains("cannot change"));
    let duplicate =
        sqlx::query("INSERT INTO features (project_id, title, uuid) VALUES (1, 'dup', ?)")
            .bind(explicit)
            .execute(&pool)
            .await;
    assert!(duplicate.unwrap_err().to_string().contains("UNIQUE"));
}

/// At most one row describes this machine, and it never has a base URL.
#[tokio::test]
async fn mesh_nodes_hold_one_self_row_without_a_base_url() {
    let (pool, migrator) = pool_before_mesh().await;
    migrator.run(&pool).await.unwrap();
    let insert = "INSERT INTO mesh_nodes (id, name, os, arch, cadencr_version, is_self, base_url) \
                  VALUES (?, 'n', 'macos', 'aarch64', '1.0.0', ?, ?)";
    let run = |id: &'static str, is_self: i64, base_url: Option<&'static str>| {
        sqlx::query(insert)
            .bind(id)
            .bind(is_self)
            .bind(base_url)
            .execute(&pool)
    };
    run("a", 1, None).await.unwrap();
    assert!(run("b", 1, None).await.is_err(), "a second self row");
    assert!(
        run("c", 1, Some("https://x")).await.is_err(),
        "self with a URL"
    );
    run("d", 0, Some("https://peer:5006")).await.unwrap();
    run("e", 0, None).await.unwrap();
    let bad_json = sqlx::query(
        "INSERT INTO mesh_nodes (id, name, os, arch, cadencr_version, capabilities) \
         VALUES ('f', 'n', 'linux', 'x86_64', '1.0.0', 'not json')",
    )
    .execute(&pool)
    .await;
    assert!(bad_json.is_err());
}
