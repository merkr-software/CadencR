use sqlx::SqlitePool;

use crate::error::AppError;

/// Distinct labels of `project_id`'s conversations, archived ones included, so
/// the label editor can suggest them without loading the archived rows.
pub async fn list_labels_by_project(
    pool: &SqlitePool,
    project_id: i64,
) -> Result<Vec<String>, AppError> {
    let labels = sqlx::query_scalar(
        "SELECT DISTINCT TRIM(label) AS name FROM features \
         WHERE project_id = ? AND status <> 'provisional' AND TRIM(label) <> '' ORDER BY name",
    )
    .bind(project_id)
    .fetch_all(pool)
    .await?;
    Ok(labels)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn labels_are_distinct_and_include_archived_conversations() {
        let pool = SqlitePool::connect(":memory:").await.unwrap();
        sqlx::query(
            "CREATE TABLE features (id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL, \
             status TEXT NOT NULL, label TEXT)",
        )
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO features (id, project_id, status, label) VALUES \
             (1, 1, 'active', 'Review'), \
             (2, 1, 'archived', 'Blocked'), \
             (3, 1, 'archived', ' Review '), \
             (4, 1, 'archived', NULL), \
             (5, 1, 'active', '  '), \
             (6, 2, 'archived', 'Elsewhere')",
        )
        .execute(&pool)
        .await
        .unwrap();

        assert_eq!(
            list_labels_by_project(&pool, 1).await.unwrap(),
            ["Blocked", "Review"]
        );
        assert!(list_labels_by_project(&pool, 3).await.unwrap().is_empty());
    }
}
