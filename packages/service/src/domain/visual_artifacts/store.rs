//! Visual rows: the visual, owned by a conversation, and its immutable
//! versions. Writes go through the single-connection write pool.

use sqlx::SqlitePool;

use super::model::VisualVersionDto;

/// Store a new visual with its first version; returns the visual's id.
#[bon::builder]
pub(crate) async fn create_visual(
    pool: &SqlitePool,
    feature_id: i64,
    session_id: i64,
    title: &str,
    html: &str,
) -> Result<i64, sqlx::Error> {
    let mut tx = pool.begin().await?;
    let visual_id: i64 = sqlx::query_scalar(
        "INSERT INTO visual_artifacts (feature_id, created_by_session_id)
         VALUES (?, ?) RETURNING id",
    )
    .bind(feature_id)
    .bind(session_id)
    .fetch_one(&mut *tx)
    .await?;
    sqlx::query(
        "INSERT INTO visual_artifact_versions
             (visual_id, version, parent_version, session_id, title, html)
         VALUES (?, 1, NULL, ?, ?, ?)",
    )
    .bind(visual_id)
    .bind(session_id)
    .bind(title)
    .bind(html)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(visual_id)
}

/// Store a new version of `visual_id` edited from `parent_version`; returns
/// its number, one past the visual's highest, allocated by the insert itself
/// so two edits never claim the same number.
#[bon::builder]
pub(crate) async fn add_version(
    pool: &SqlitePool,
    visual_id: i64,
    parent_version: i64,
    session_id: i64,
    title: &str,
    html: &str,
) -> Result<i64, sqlx::Error> {
    let mut tx = pool.begin().await?;
    let version: i64 = sqlx::query_scalar(
        "INSERT INTO visual_artifact_versions
             (visual_id, version, parent_version, session_id, title, html)
         SELECT ?, COALESCE(MAX(version), 0) + 1, ?, ?, ?, ?
         FROM visual_artifact_versions WHERE visual_id = ?
         RETURNING version",
    )
    .bind(visual_id)
    .bind(parent_version)
    .bind(session_id)
    .bind(title)
    .bind(html)
    .bind(visual_id)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(version)
}

/// One stored version, if the visual has it.
pub(crate) async fn version(
    pool: &SqlitePool,
    visual_id: i64,
    version: i64,
) -> Result<Option<VisualVersionDto>, sqlx::Error> {
    sqlx::query_as(
        "SELECT visual_id, version, title, html, created_at
         FROM visual_artifact_versions WHERE visual_id = ? AND version = ?",
    )
    .bind(visual_id)
    .bind(version)
    .fetch_optional(pool)
    .await
}

/// The visual's highest version number; `None` when the visual does not exist.
pub(crate) async fn latest_version(
    pool: &SqlitePool,
    visual_id: i64,
) -> Result<Option<i64>, sqlx::Error> {
    sqlx::query_scalar("SELECT MAX(version) FROM visual_artifact_versions WHERE visual_id = ?")
        .bind(visual_id)
        .fetch_one(pool)
        .await
}

/// The project of the conversation the visual belongs to; `None` when the
/// visual does not exist.
pub(crate) async fn visual_project(
    pool: &SqlitePool,
    visual_id: i64,
) -> Result<Option<i64>, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT f.project_id FROM visual_artifacts v
         JOIN features f ON f.id = v.feature_id
         WHERE v.id = ?",
    )
    .bind(visual_id)
    .fetch_optional(pool)
    .await
}

#[cfg(test)]
pub(crate) mod test_support {
    use sqlx::SqlitePool;

    /// A migrated database with project 7 holding conversations 42 (session
    /// 777) and 43 (session 778), and project 8 holding conversation 50
    /// (session 800).
    pub(crate) async fn visual_pool() -> SqlitePool {
        let pool = crate::shared::test_db::migrated_pool().await;
        sqlx::raw_sql(
            "INSERT INTO projects (id, name, path) VALUES (7, 'Proj', '/tmp/proj'), (8, 'Other', '/tmp/other');
             INSERT INTO features (id, project_id, title) VALUES (42, 7, 'Source'), (43, 7, 'Fork'), (50, 8, 'Elsewhere');
             INSERT INTO agent_sessions (id, feature_id, agent_type, status)
             VALUES (777, 42, 'session', 'running'), (778, 43, 'session', 'running'), (800, 50, 'session', 'running');",
        )
        .execute(&pool)
        .await
        .unwrap();
        pool
    }
}

#[cfg(test)]
mod tests {
    use super::test_support::visual_pool;
    use super::*;

    async fn create(pool: &SqlitePool) -> i64 {
        create_visual()
            .pool(pool)
            .feature_id(42)
            .session_id(777)
            .title("Build times")
            .html("<p>v1</p>")
            .call()
            .await
            .unwrap()
    }

    async fn edit(pool: &SqlitePool, visual_id: i64, parent: i64, html: &str) -> i64 {
        add_version()
            .pool(pool)
            .visual_id(visual_id)
            .parent_version(parent)
            .session_id(778)
            .title("Build times")
            .html(html)
            .call()
            .await
            .unwrap()
    }

    async fn parent_of(pool: &SqlitePool, visual_id: i64, version: i64) -> Option<i64> {
        sqlx::query_scalar(
            "SELECT parent_version FROM visual_artifact_versions WHERE visual_id = ? AND version = ?",
        )
        .bind(visual_id)
        .bind(version)
        .fetch_one(pool)
        .await
        .unwrap()
    }

    #[tokio::test]
    async fn a_new_visual_starts_at_version_one_without_a_parent() {
        let pool = visual_pool().await;
        let visual_id = create(&pool).await;

        let stored = version(&pool, visual_id, 1).await.unwrap().unwrap();
        assert_eq!(
            (
                stored.visual_id,
                stored.version,
                stored.title.as_str(),
                stored.html.as_str()
            ),
            (visual_id, 1, "Build times", "<p>v1</p>")
        );
        assert!(!stored.created_at.is_empty());
        assert_eq!(parent_of(&pool, visual_id, 1).await, None);
        assert_eq!(latest_version(&pool, visual_id).await.unwrap(), Some(1));
        assert_eq!(visual_project(&pool, visual_id).await.unwrap(), Some(7));
        assert_eq!(version(&pool, visual_id, 2).await.unwrap(), None);
    }

    #[tokio::test]
    async fn versions_count_up_per_visual_and_can_branch_from_an_older_one() {
        let pool = visual_pool().await;
        let first = create(&pool).await;
        let second = create(&pool).await;

        assert_eq!(edit(&pool, first, 1, "<p>v2</p>").await, 2);
        assert_eq!(edit(&pool, first, 2, "<p>v3</p>").await, 3);
        // A rewound or forked conversation edits version 1 again: a sibling
        // of version 2, numbered after every existing version.
        assert_eq!(edit(&pool, first, 1, "<p>v1b</p>").await, 4);
        // The other visual's numbering is its own.
        assert_eq!(edit(&pool, second, 1, "<p>other</p>").await, 2);

        assert_eq!(parent_of(&pool, first, 3).await, Some(2));
        assert_eq!(parent_of(&pool, first, 4).await, Some(1));
        assert_eq!(latest_version(&pool, first).await.unwrap(), Some(4));
        let branched = version(&pool, first, 4).await.unwrap().unwrap();
        assert_eq!(branched.html, "<p>v1b</p>");
    }

    #[tokio::test]
    async fn an_unknown_visual_has_no_project_and_no_version() {
        let pool = visual_pool().await;
        assert_eq!(visual_project(&pool, 999).await.unwrap(), None);
        assert_eq!(latest_version(&pool, 999).await.unwrap(), None);
    }

    #[tokio::test]
    async fn deleting_the_conversation_deletes_its_visuals() {
        let pool = visual_pool().await;
        let visual_id = create(&pool).await;
        edit(&pool, visual_id, 1, "<p>v2</p>").await;

        crate::domain::features::repository::delete_feature(&pool, 42)
            .await
            .unwrap();

        assert_eq!(visual_project(&pool, visual_id).await.unwrap(), None);
        let versions: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM visual_artifact_versions")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(versions, 0);
    }

    #[tokio::test]
    async fn deleting_a_session_keeps_the_versions_it_wrote() {
        let pool = visual_pool().await;
        let visual_id = create(&pool).await;
        edit(&pool, visual_id, 1, "<p>v2</p>").await;

        sqlx::query("DELETE FROM agent_sessions WHERE id = 778")
            .execute(&pool)
            .await
            .unwrap();

        let authors: Vec<Option<i64>> = sqlx::query_scalar(
            "SELECT session_id FROM visual_artifact_versions WHERE visual_id = ? ORDER BY version",
        )
        .bind(visual_id)
        .fetch_all(&pool)
        .await
        .unwrap();
        assert_eq!(authors, vec![Some(777), None]);
        assert_eq!(latest_version(&pool, visual_id).await.unwrap(), Some(2));
    }
}
