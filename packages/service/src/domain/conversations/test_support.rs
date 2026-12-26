//! What the tests of several domains start from.

use sqlx::SqlitePool;

/// Migrated pool plus one project and one conversation.
pub(crate) async fn fixture() -> (SqlitePool, i64, i64) {
    let pool = crate::shared::test_db::migrated_pool().await;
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
