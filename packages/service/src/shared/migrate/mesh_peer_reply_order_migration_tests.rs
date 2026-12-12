use sqlx::migrate::Migrator;
use sqlx::sqlite::SqlitePoolOptions;
use sqlx::SqlitePool;

const VERSION: i64 = 20261212120000;

async fn pool_before_order() -> (SqlitePool, Migrator) {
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

/// Ended waits keep their id as their cursor place, armed ones get one when
/// they end; of two waits a race left on one message, the first stays.
#[tokio::test]
async fn ended_waits_keep_their_place_and_duplicates_go() {
    let (pool, migrator) = pool_before_order().await;
    sqlx::raw_sql(
        "PRAGMA foreign_keys = ON;
         INSERT INTO projects (id, name, path) VALUES (1, 'p', '/p');
         INSERT INTO features (id, project_id, title, status) VALUES (11, 1, 'f', 'active');
         INSERT INTO agent_sessions (id, feature_id, agent_type, status)
             VALUES (8, 11, 'session', 'idle');
         INSERT INTO mesh_peer_reply_waits
             (id, node_id, source_session_uuid, session_id, request_message_id, status, body)
         VALUES (3, 'node-a', 's1', 8, 70, 'completed', 'done'),
                (4, 'node-a', 's1', 8, 71, 'armed', NULL),
                (5, 'node-a', 's1', 8, 71, 'armed', NULL),
                (6, 'node-b', 's2', 8, 71, 'failed', 'crashed');",
    )
    .execute(&pool)
    .await
    .unwrap();

    migrator.run(&pool).await.unwrap();

    let rows: Vec<(i64, String, Option<i64>)> =
        sqlx::query_as("SELECT id, status, reply_seq FROM mesh_peer_reply_waits ORDER BY id")
            .fetch_all(&pool)
            .await
            .unwrap();
    assert_eq!(
        rows,
        [
            (3, "completed".into(), Some(3)),
            (4, "armed".into(), None),
            (6, "failed".into(), Some(6)),
        ]
    );
    let again = sqlx::query(
        "INSERT INTO mesh_peer_reply_waits
             (node_id, source_session_uuid, session_id, request_message_id)
         VALUES ('node-a', 's1', 8, 71)",
    )
    .execute(&pool)
    .await;
    assert!(again.unwrap_err().to_string().contains("UNIQUE"));
    let violations: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM pragma_foreign_key_check")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(violations, 0);
}
