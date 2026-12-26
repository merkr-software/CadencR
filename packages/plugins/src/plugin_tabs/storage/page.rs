//! A page's store (`plugin_page_storage`): one per plugin, for the workspace.
//! The caller already validated the key and the value's size.

use sqlx::SqlitePool;

use super::MAX_KEYS;
use crate::error::AppError;

pub(super) async fn list(pool: &SqlitePool, plugin_id: &str) -> Result<Vec<String>, AppError> {
    Ok(
        sqlx::query_scalar("SELECT key FROM plugin_page_storage WHERE plugin_id = ? ORDER BY key")
            .bind(plugin_id)
            .fetch_all(pool)
            .await?,
    )
}

pub(super) async fn get(
    pool: &SqlitePool,
    plugin_id: &str,
    key: &str,
) -> Result<Option<String>, AppError> {
    Ok(
        sqlx::query_scalar("SELECT value FROM plugin_page_storage WHERE plugin_id = ? AND key = ?")
            .bind(plugin_id)
            .bind(key)
            .fetch_optional(pool)
            .await?,
    )
}

/// `false` when the store is full and `key` is new.
pub(super) async fn put(
    pool: &SqlitePool,
    plugin_id: &str,
    key: &str,
    text: &str,
) -> Result<bool, AppError> {
    let mut tx = pool.begin().await?;
    let (count, exists): (i64, bool) = sqlx::query_as(
        "SELECT COUNT(*), COALESCE(MAX(key = ?), 0) FROM plugin_page_storage WHERE plugin_id = ?",
    )
    .bind(key)
    .bind(plugin_id)
    .fetch_one(&mut *tx)
    .await?;
    if !exists && count >= MAX_KEYS {
        return Ok(false);
    }
    sqlx::query(
        "INSERT INTO plugin_page_storage (plugin_id, key, value) VALUES (?, ?, ?) \
         ON CONFLICT (plugin_id, key) \
         DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP",
    )
    .bind(plugin_id)
    .bind(key)
    .bind(text)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(true)
}

pub(super) async fn delete(pool: &SqlitePool, plugin_id: &str, key: &str) -> Result<(), AppError> {
    sqlx::query("DELETE FROM plugin_page_storage WHERE plugin_id = ? AND key = ?")
        .bind(plugin_id)
        .bind(key)
        .execute(pool)
        .await?;
    Ok(())
}
