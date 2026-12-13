use sqlx::migrate::Migrator;
use sqlx::sqlite::SqlitePoolOptions;
use sqlx::SqlitePool;

const VERSION: i64 = 20261213120000;

/// id, status, body, ended_at, reply_seq.
type WaitRow = (i64, String, Option<String>, Option<String>, Option<i64>);

async fn pool_before_waiting() -> (SqlitePool, Migrator) {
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

async fn scalar(pool: &SqlitePool, sql: &'static str) -> i64 {
    sqlx::query_scalar(sql).fetch_one(pool).await.unwrap()
}

/// The table is rebuilt to accept `waiting`: every wait keeps its id, status,
/// body and place; a wait whose conversation is gone goes; new ids and places
/// still come after every id and place issued before; the constraints and the
/// cascade hold.
#[tokio::test]
async fn waits_survive_the_rebuild_that_accepts_waiting() {
    let (pool, migrator) = pool_before_waiting().await;
    sqlx::raw_sql(
        "PRAGMA foreign_keys = ON;
         INSERT INTO projects (id, name, path) VALUES (1, 'p', '/p');
         INSERT INTO features (id, project_id, title, status) VALUES (11, 1, 'f', 'active');
         INSERT INTO agent_sessions (id, feature_id, agent_type, status)
             VALUES (8, 11, 'session', 'idle'), (9, 11, 'session', 'idle');
         INSERT INTO mesh_peer_reply_waits
             (id, node_id, source_session_uuid, session_id, request_message_id, status, body,
              ended_at, reply_seq)
         VALUES (3, 'node-a', 's1', 8, 70, 'completed', 'done', '2026-12-12 10:00:00', 52),
                (4, 'node-a', 's1', 8, 71, 'armed', NULL, NULL, NULL),
                (6, 'node-b', 's2', 9, 72, 'failed', 'crashed', '2026-12-12 10:01:00', 53);
         UPDATE sqlite_sequence SET seq = 40 WHERE name = 'mesh_peer_reply_waits';
         PRAGMA foreign_keys = OFF;
         INSERT INTO mesh_peer_reply_waits
             (id, node_id, source_session_uuid, session_id, request_message_id, status, body,
              reply_seq)
         VALUES (7, 'node-a', 's9', 999, 73, 'completed', 'orphan', 60);
         PRAGMA foreign_keys = ON;",
    )
    .execute(&pool)
    .await
    .unwrap();

    migrator.run(&pool).await.unwrap();

    let rows: Vec<WaitRow> = sqlx::query_as(
        "SELECT id, status, body, ended_at, reply_seq FROM mesh_peer_reply_waits ORDER BY id",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(
        rows,
        [
            (
                3,
                "completed".into(),
                Some("done".into()),
                Some("2026-12-12 10:00:00".into()),
                Some(52)
            ),
            (4, "armed".into(), None, None, None),
            (
                6,
                "failed".into(),
                Some("crashed".into()),
                Some("2026-12-12 10:01:00".into()),
                Some(53)
            ),
        ]
    );
    // The orphan's place (60) is never handed out again, nor any id issued.
    let seq = scalar(
        &pool,
        "SELECT seq FROM sqlite_sequence WHERE name = 'mesh_peer_reply_waits'",
    )
    .await;
    assert_eq!(seq, 60);
    assert_eq!(
        scalar(
            &pool,
            "SELECT COUNT(*) FROM sqlite_sequence WHERE name LIKE 'mesh_peer_reply_waits%'"
        )
        .await,
        1
    );

    sqlx::query(
        "UPDATE mesh_peer_reply_waits SET status = 'waiting', body = 'partial' WHERE id = 4",
    )
    .execute(&pool)
    .await
    .unwrap();
    let unknown = sqlx::query("UPDATE mesh_peer_reply_waits SET status = 'maybe' WHERE id = 4")
        .execute(&pool);
    assert!(unknown.await.unwrap_err().to_string().contains("CHECK"));
    let again = sqlx::query(
        "INSERT INTO mesh_peer_reply_waits
             (node_id, source_session_uuid, session_id, request_message_id)
         VALUES ('node-a', 's1', 8, 71)",
    )
    .execute(&pool)
    .await;
    assert!(again.unwrap_err().to_string().contains("UNIQUE"));
    let next: i64 = sqlx::query_scalar(
        "INSERT INTO mesh_peer_reply_waits
             (node_id, source_session_uuid, session_id, request_message_id)
         VALUES ('node-a', 's1', 8, 74) RETURNING id",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(next, 61);
    let indexes = scalar(
        &pool,
        "SELECT COUNT(*) FROM sqlite_master WHERE type = 'index'
         AND name IN ('idx_mesh_peer_reply_waits_session', 'idx_mesh_peer_reply_waits_message',
                      'idx_mesh_peer_reply_waits_seq', 'idx_mesh_peer_reply_waits_follow')",
    )
    .await;
    assert_eq!(indexes, 4);

    sqlx::query("DELETE FROM agent_sessions WHERE id = 9")
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(
        scalar(
            &pool,
            "SELECT COUNT(*) FROM mesh_peer_reply_waits WHERE session_id = 9"
        )
        .await,
        0,
        "the cascade holds"
    );
    assert_eq!(
        scalar(&pool, "SELECT COUNT(*) FROM pragma_foreign_key_check").await,
        0
    );
}

/// A database where no wait was ever armed has no sequence row: none is
/// left behind under the rebuild's name, and ids start at 1.
#[tokio::test]
async fn an_empty_table_is_rebuilt_without_a_sequence() {
    let (pool, migrator) = pool_before_waiting().await;
    migrator.run(&pool).await.unwrap();
    assert_eq!(
        scalar(&pool, "SELECT COUNT(*) FROM sqlite_sequence WHERE name LIKE 'mesh_peer_reply_waits%' AND seq > 0").await,
        0
    );
    sqlx::raw_sql(
        "INSERT INTO projects (id, name, path) VALUES (1, 'p', '/p');
         INSERT INTO features (id, project_id, title, status) VALUES (11, 1, 'f', 'active');
         INSERT INTO agent_sessions (id, feature_id, agent_type, status)
             VALUES (8, 11, 'session', 'idle');",
    )
    .execute(&pool)
    .await
    .unwrap();
    let first: i64 = sqlx::query_scalar(
        "INSERT INTO mesh_peer_reply_waits
             (node_id, source_session_uuid, session_id, request_message_id)
         VALUES ('node-a', 's1', 8, 1) RETURNING id",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(first, 1);
}
