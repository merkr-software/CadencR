//! `mesh_device_grants`: device tokens peers provisioned through this
//! machine, sealed, handed out again by every device bundle.

use sqlx::SqlitePool;

use super::seal;
use crate::error::AppError;

fn context(device_uuid: &str, node_id: &str) -> String {
    format!("grant:{device_uuid}:{node_id}")
}

pub async fn get(
    pool: &SqlitePool,
    pepper: &[u8],
    device_uuid: &str,
    node_id: &str,
) -> Result<Option<String>, AppError> {
    let sealed: Option<String> = sqlx::query_scalar(
        "SELECT token FROM mesh_device_grants WHERE device_uuid = ? AND node_id = ?",
    )
    .bind(device_uuid)
    .bind(node_id)
    .fetch_optional(pool)
    .await?;
    sealed
        .map(|sealed| seal::unseal(pepper, &context(device_uuid, node_id), &sealed))
        .transpose()
}

pub async fn put(
    pool: &SqlitePool,
    pepper: &[u8],
    device_uuid: &str,
    node_id: &str,
    token: &str,
) -> Result<(), AppError> {
    sqlx::query(
        "INSERT INTO mesh_device_grants (device_uuid, node_id, token) VALUES (?, ?, ?) \
         ON CONFLICT(device_uuid, node_id) DO UPDATE SET \
             token = excluded.token, created_at = datetime('now')",
    )
    .bind(device_uuid)
    .bind(node_id)
    .bind(seal::seal(pepper, &context(device_uuid, node_id), token)?)
    .execute(pool)
    .await?;
    Ok(())
}

/// Forget the grant of one device on one machine (it is being replaced).
pub async fn forget(pool: &SqlitePool, device_uuid: &str, node_id: &str) -> Result<(), AppError> {
    sqlx::query("DELETE FROM mesh_device_grants WHERE device_uuid = ? AND node_id = ?")
        .bind(device_uuid)
        .bind(node_id)
        .execute(pool)
        .await?;
    Ok(())
}

pub async fn delete_device(pool: &SqlitePool, device_uuid: &str) -> Result<(), AppError> {
    sqlx::query("DELETE FROM mesh_device_grants WHERE device_uuid = ?")
        .bind(device_uuid)
        .execute(pool)
        .await?;
    Ok(())
}

pub async fn delete_node(pool: &SqlitePool, node_id: &str) -> Result<(), AppError> {
    sqlx::query("DELETE FROM mesh_device_grants WHERE node_id = ?")
        .bind(node_id)
        .execute(pool)
        .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn grants_round_trip_sealed_and_are_forgotten_by_device_or_node() {
        let pool = crate::shared::test_query_plan::migrated_pool().await;
        put(&pool, b"p", "dev", "node", "tok").await.unwrap();
        put(&pool, b"p", "dev", "other", "tok2").await.unwrap();
        let stored: String = sqlx::query_scalar("SELECT token FROM mesh_device_grants LIMIT 1")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert!(!stored.contains("tok"));
        assert_eq!(
            get(&pool, b"p", "dev", "node").await.unwrap().as_deref(),
            Some("tok")
        );
        delete_node(&pool, "node").await.unwrap();
        assert_eq!(get(&pool, b"p", "dev", "node").await.unwrap(), None);
        delete_device(&pool, "dev").await.unwrap();
        assert_eq!(get(&pool, b"p", "dev", "other").await.unwrap(), None);
    }
}
