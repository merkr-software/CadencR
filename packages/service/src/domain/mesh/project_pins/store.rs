//! `mesh_project_pins` and `mesh_project_pin_baselines`.

use sqlx::SqlitePool;

use super::super::wire::ProjectPinRecord;
use crate::error::AppError;

const RECORD_COLUMNS: &str = "origin_key AS origin, node_id, changed_at, changed_by";

pub async fn list(pool: &SqlitePool) -> Result<Vec<ProjectPinRecord>, AppError> {
    Ok(sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "SELECT {RECORD_COLUMNS} FROM mesh_project_pins ORDER BY origin_key"
    )))
    .fetch_all(pool)
    .await?)
}

pub async fn get(pool: &SqlitePool, origin: &str) -> Result<Option<ProjectPinRecord>, AppError> {
    Ok(sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "SELECT {RECORD_COLUMNS} FROM mesh_project_pins WHERE origin_key = ?"
    )))
    .bind(origin)
    .fetch_optional(pool)
    .await?)
}

/// Store `record` unless the one held wins over it (`rule::wins`, in SQL).
/// Returns whether it was stored.
pub async fn store_if_newer(
    pool: &SqlitePool,
    record: &ProjectPinRecord,
) -> Result<bool, AppError> {
    let stored = sqlx::query(
        "INSERT INTO mesh_project_pins (origin_key, node_id, changed_at, changed_by) \
         VALUES (?, ?, ?, ?) \
         ON CONFLICT(origin_key) DO UPDATE SET node_id = excluded.node_id, \
           changed_at = excluded.changed_at, changed_by = excluded.changed_by \
         WHERE (excluded.changed_at, excluded.changed_by, excluded.node_id) \
             > (mesh_project_pins.changed_at, mesh_project_pins.changed_by, \
                mesh_project_pins.node_id)",
    )
    .bind(&record.origin)
    .bind(&record.node_id)
    .bind(&record.changed_at)
    .bind(&record.changed_by)
    .execute(pool)
    .await?;
    Ok(stored.rows_affected() > 0)
}

/// A local project with an origin, as reconciling reads it.
#[derive(Debug, Clone, sqlx::FromRow)]
pub struct LocalProject {
    pub id: i64,
    /// Names its settings file.
    pub name: String,
    pub origin_identity: String,
    /// The baseline's origin and value, when one is recorded.
    pub baseline_origin: Option<String>,
    pub baseline: Option<String>,
}

const LOCAL_SELECT: &str = "SELECT p.id, p.name, p.origin_identity, \
       b.origin_key AS baseline_origin, b.node_id AS baseline \
     FROM projects p LEFT JOIN mesh_project_pin_baselines b ON b.project_id = p.id \
     WHERE p.origin_identity IS NOT NULL";

pub async fn local_projects(pool: &SqlitePool) -> Result<Vec<LocalProject>, AppError> {
    Ok(
        sqlx::query_as(sqlx::AssertSqlSafe(format!("{LOCAL_SELECT} ORDER BY p.id")))
            .fetch_all(pool)
            .await?,
    )
}

pub async fn set_baseline(
    pool: &SqlitePool,
    project_id: i64,
    origin: &str,
    node_id: &str,
) -> Result<(), AppError> {
    sqlx::query(
        "INSERT INTO mesh_project_pin_baselines (project_id, origin_key, node_id) \
         VALUES (?, ?, ?) ON CONFLICT(project_id) DO UPDATE SET \
           origin_key = excluded.origin_key, node_id = excluded.node_id",
    )
    .bind(project_id)
    .bind(origin)
    .bind(node_id)
    .execute(pool)
    .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::super::rule::tests::{record, A, B};
    use super::*;

    /// The SQL keeps the record `rule::wins` keeps, whatever the order.
    #[tokio::test]
    async fn the_store_keeps_the_winning_record_in_any_order() {
        let early = record(A, "2026-12-12T09:00:00.000Z", B);
        let late = record("", "2026-12-12T09:00:01.000Z", A);
        let tie = record(B, "2026-12-12T09:00:01.000Z", B);
        for order in [
            [&early, &late, &tie],
            [&tie, &late, &early],
            [&late, &tie, &early],
        ] {
            let pool = crate::shared::test_query_plan::migrated_pool().await;
            for record in order {
                let held = get(&pool, &record.origin).await.unwrap();
                assert_eq!(
                    store_if_newer(&pool, record).await.unwrap(),
                    super::super::rule::wins(record, held.as_ref())
                );
            }
            assert_eq!(list(&pool).await.unwrap(), vec![tie.clone()]);
        }
    }
}
