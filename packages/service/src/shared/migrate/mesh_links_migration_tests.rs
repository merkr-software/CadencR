use sqlx::migrate::Migrator;
use sqlx::sqlite::SqlitePoolOptions;
use sqlx::SqlitePool;

const VERSION: i64 = 20261211120000;

async fn pool_before_links() -> (SqlitePool, Migrator) {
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

/// Paired and revoked devices get distinct uuids; their push subscriptions,
/// audit rows and the peer rows of `mesh_nodes` survive.
#[tokio::test]
async fn existing_devices_get_distinct_uuids_and_children_survive() {
    let (pool, migrator) = pool_before_links().await;
    sqlx::raw_sql(
        "PRAGMA foreign_keys = ON;
         INSERT INTO remote_devices (id, token_hash, label) VALUES (1, 'h1', 'phone');
         INSERT INTO remote_devices (id, token_hash, label, revoked_at)
             VALUES (2, 'h2', 'old', datetime('now'));
         INSERT INTO push_subscriptions (device_id, endpoint, p256dh, auth)
             VALUES (1, 'https://push.example/1', 'k', 'a');
         INSERT INTO remote_audit (event, device_id) VALUES ('pair', 1);
         INSERT INTO mesh_nodes (id, name, os, arch, cadencr_version, base_url)
             VALUES ('peer', 'Box', 'linux', 'x86_64', '1.0.0', 'https://10.0.0.2:5006');",
    )
    .execute(&pool)
    .await
    .unwrap();

    migrator.run(&pool).await.unwrap();

    let uuids: Vec<String> = sqlx::query_scalar("SELECT uuid FROM remote_devices ORDER BY id")
        .fetch_all(&pool)
        .await
        .unwrap();
    assert_eq!(uuids.len(), 2);
    assert!(uuids.iter().all(|uuid| is_v4_uuid(uuid)), "{uuids:?}");
    assert_ne!(uuids[0], uuids[1]);
    let children: (i64, i64) = sqlx::query_as(
        "SELECT (SELECT COUNT(*) FROM push_subscriptions), (SELECT COUNT(*) FROM remote_audit)",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(children, (1, 1));
    let peer: (Option<String>, Option<String>) =
        sqlx::query_as("SELECT base_url, outbound_token FROM mesh_nodes WHERE id = 'peer'")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(peer, (Some("https://10.0.0.2:5006".into()), None));
    let violations: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM pragma_foreign_key_check")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(violations, 0);
}

/// A new device gets a uuid unless one is given (a provisioned device keeps
/// its own); a set uuid never changes; several rows may share one.
#[tokio::test]
async fn device_uuids_are_assigned_kept_and_immutable() {
    let (pool, migrator) = pool_before_links().await;
    migrator.run(&pool).await.unwrap();
    let shared = "0b7d5c2e-6f1a-4c3b-9d8e-1a2b3c4d5e6f";
    sqlx::raw_sql(sqlx::AssertSqlSafe(format!(
        "INSERT INTO remote_devices (id, token_hash) VALUES (1, 'h1');
         INSERT INTO remote_devices (id, token_hash, uuid, provisioned_by)
             VALUES (2, 'h2', '{shared}', 'node-a'), (3, 'h3', '{shared}', 'node-b');"
    )))
    .execute(&pool)
    .await
    .unwrap();
    let implicit: String = sqlx::query_scalar("SELECT uuid FROM remote_devices WHERE id = 1")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert!(is_v4_uuid(&implicit));
    let changed = sqlx::query("UPDATE remote_devices SET uuid = 'x' WHERE id = 2")
        .execute(&pool)
        .await;
    assert!(changed.unwrap_err().to_string().contains("cannot change"));
}

/// Revocations hold one row per subject and only known kinds; node tokens
/// are unique by hash and carry JSON scopes.
#[tokio::test]
async fn revocations_and_node_tokens_enforce_their_shape() {
    let (pool, migrator) = pool_before_links().await;
    migrator.run(&pool).await.unwrap();
    let revoke = "INSERT INTO mesh_revocations (kind, subject, revoked_at, origin_node_id) \
                  VALUES (?, 's', '2026-12-11T10:00:00.000Z', 'n')";
    sqlx::query(revoke)
        .bind("device")
        .execute(&pool)
        .await
        .unwrap();
    assert!(sqlx::query(revoke)
        .bind("device")
        .execute(&pool)
        .await
        .is_err());
    assert!(sqlx::query(revoke)
        .bind("user")
        .execute(&pool)
        .await
        .is_err());
    let token = "INSERT INTO mesh_node_tokens (node_id, token_hash, scopes) VALUES ('n', ?, ?)";
    sqlx::query(token)
        .bind("h")
        .bind(r#"["mesh.sync"]"#)
        .execute(&pool)
        .await
        .unwrap();
    assert!(sqlx::query(token)
        .bind("h")
        .bind("[]")
        .execute(&pool)
        .await
        .is_err());
    assert!(sqlx::query(token)
        .bind("h2")
        .bind("nope")
        .execute(&pool)
        .await
        .is_err());
    let bad_urls = sqlx::query(
        "INSERT INTO mesh_nodes (id, name, os, arch, cadencr_version, urls) \
         VALUES ('x', 'n', 'linux', 'x86_64', '1', 'not json')",
    )
    .execute(&pool)
    .await;
    assert!(bad_urls.is_err());
}
