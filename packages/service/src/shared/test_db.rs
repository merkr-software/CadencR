//! Fresh databases for domain tests that start from the current schema.
//! Migration, query plan and file-backed tests keep their own setup.

use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
use sqlx::{SqliteConnection, SqlitePool};
use tokio::sync::{Mutex, OnceCell};

use super::migrate::{run_migrations, MigrationContext};

/// Build from scratch for the template and for query plans, which should
/// see the original layout before SQLite compacts the database.
pub(crate) async fn fresh_pool() -> SqlitePool {
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect("sqlite::memory:")
        .await
        .unwrap();
    run_migrations(&MigrationContext::pool_only(&pool))
        .await
        .unwrap();
    pool
}

/// Migrate the template once per test binary. Keep only the template
/// connection, detached from the first test's pool and Tokio runtime.
async fn template() -> &'static Mutex<SqliteConnection> {
    static TEMPLATE: OnceCell<Mutex<SqliteConnection>> = OnceCell::const_new();
    TEMPLATE
        .get_or_init(|| async {
            let pool = fresh_pool().await;
            let connection = pool.acquire().await.unwrap().detach();
            Mutex::new(connection)
        })
        .await
}

/// Like `SqlitePool::connect("sqlite::memory:")`, share the database across
/// connections within one pool. Give every invocation its own database.
pub(crate) async fn migrated_pool() -> SqlitePool {
    copy_pool(SqlitePoolOptions::new()).await
}

/// Keep fixtures that rely on a single connection serialized.
pub(crate) async fn single_connection_pool() -> SqlitePool {
    copy_pool(SqlitePoolOptions::new().max_connections(1)).await
}

async fn copy_pool(pool_options: SqlitePoolOptions) -> SqlitePool {
    let template = template().await;
    let uri = format!(
        "file:fixture-{}?mode=memory&cache=shared",
        uuid::Uuid::new_v4()
    );
    // Keep the destination open while SQLite copies the schema, triggers,
    // indexes and seed rows. The last connection closing discards the copy.
    let options = SqliteConnectOptions::new()
        .filename(&uri)
        .in_memory(true)
        .shared_cache(true);
    let pool = pool_options.connect_with(options).await.unwrap();
    sqlx::query("VACUUM INTO ?")
        .bind(uri)
        .execute(&mut *template.lock().await)
        .await
        .expect("copy the migrated in-memory database");
    pool
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_copy_keeps_the_migrated_schema_and_history() {
        async fn schema(pool: &SqlitePool) -> Vec<(String, String, String, Option<String>)> {
            sqlx::query_as(
                "SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY type, name",
            )
            .fetch_all(pool)
            .await
            .unwrap()
        }
        async fn history(pool: &SqlitePool) -> Vec<(i64, bool, Vec<u8>)> {
            sqlx::query_as(
                "SELECT version, success, checksum FROM _sqlx_migrations ORDER BY version",
            )
            .fetch_all(pool)
            .await
            .unwrap()
        }
        let fresh = fresh_pool().await;
        let copy = single_connection_pool().await;
        assert_eq!(copy.options().get_max_connections(), 1);
        assert_eq!(schema(&copy).await, schema(&fresh).await);
        assert_eq!(history(&copy).await, history(&fresh).await);
    }

    #[tokio::test]
    async fn copies_are_isolated_but_connections_in_one_copy_share_writes() {
        let (first, second) = tokio::join!(migrated_pool(), migrated_pool());
        let mut writer = first.acquire().await.unwrap();
        sqlx::query("INSERT INTO projects (name, path) VALUES ('fixture', '/fixture')")
            .execute(&mut *writer)
            .await
            .unwrap();

        for (pool, expected) in [(&first, 1_i64), (&second, 0)] {
            let mut reader = pool.acquire().await.unwrap();
            let file: String =
                sqlx::query_scalar("SELECT file FROM pragma_database_list WHERE name = 'main'")
                    .fetch_one(&mut *reader)
                    .await
                    .unwrap();
            assert!(file.is_empty(), "fixture wrote to {file}");
            let foreign_keys: bool = sqlx::query_scalar("PRAGMA foreign_keys")
                .fetch_one(&mut *reader)
                .await
                .unwrap();
            assert!(foreign_keys);
            let count: i64 =
                sqlx::query_scalar("SELECT count(*) FROM projects WHERE path = '/fixture'")
                    .fetch_one(&mut *reader)
                    .await
                    .unwrap();
            assert_eq!(count, expected);
        }
    }
}
