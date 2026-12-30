//! What the tests of several domains start from.

use std::sync::atomic::{AtomicI64, Ordering};

use sqlx::SqlitePool;

/// Migrated pool plus one project and one conversation. The ids its sessions
/// get are used by no other fixture: stream readers, runtime holds and the warm
/// slot are kept per session id for the whole process, so two tests both on
/// session 1 would wait for, or replace, each other's.
pub async fn fixture() -> (SqlitePool, i64, i64) {
    static NEXT_SESSIONS: AtomicI64 = AtomicI64::new(1);
    let pool = crate::shared::test_db::migrated_pool().await;
    // A migration that rebuilds the table would leave a row, and SQLite reads the first.
    sqlx::query("DELETE FROM sqlite_sequence WHERE name = 'agent_sessions'")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO sqlite_sequence (name, seq) VALUES ('agent_sessions', ?)")
        .bind(NEXT_SESSIONS.fetch_add(1, Ordering::Relaxed) * 1_000_000)
        .execute(&pool)
        .await
        .unwrap();
    let project_id: i64 =
        sqlx::query_scalar("INSERT INTO projects (name, path) VALUES (?, ?) RETURNING id")
            .bind("Proj")
            .bind("/tmp/proj")
            .fetch_one(&pool)
            .await
            .unwrap();
    let feature_id: i64 =
        sqlx::query_scalar("INSERT INTO features (project_id, title) VALUES (?, ?) RETURNING id")
            .bind(project_id)
            .bind("Conversation")
            .fetch_one(&pool)
            .await
            .unwrap();
    (pool, project_id, feature_id)
}
