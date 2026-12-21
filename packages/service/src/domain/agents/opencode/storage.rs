//! Read-only access to the external OpenCode 2.x session store.

use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
use sqlx::{Connection, SqliteConnection, SqlitePool};
use std::path::{Path, PathBuf};
use std::time::Duration;
use tokio::sync::OnceCell;

/// OpenCode's database: `OPENCODE_DB` (absolute, or relative to the data
/// directory), else `opencode.db` in the data directory.
fn session_database() -> Option<PathBuf> {
    let data = crate::domain::imports::opencode_data_dir()?;
    match std::env::var_os("OPENCODE_DB").map(PathBuf::from) {
        Some(path) if path.as_os_str() == ":memory:" => None,
        Some(path) if path.is_absolute() => Some(path),
        Some(path) => Some(data.join(path)),
        None => Some(data.join("opencode.db")),
    }
}

pub struct SessionDatabase {
    path: PathBuf,
    pool: OnceCell<SqlitePool>,
}

impl SessionDatabase {
    pub fn resolve() -> Option<Self> {
        session_database().map(Self::new)
    }

    fn new(path: PathBuf) -> Self {
        Self {
            path,
            pool: OnceCell::new(),
        }
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    fn options(&self) -> SqliteConnectOptions {
        SqliteConnectOptions::new()
            .filename(&self.path)
            .read_only(true)
            .busy_timeout(Duration::from_millis(500))
            .pragma("query_only", "true")
    }

    /// A workspace can route the session elsewhere. Defer those to the API.
    pub async fn recorded_directory(&self, session: &str) -> Result<Option<String>, sqlx::Error> {
        let mut connection = SqliteConnection::connect_with(&self.options()).await?;
        let directory = sqlx::query_scalar(
            "SELECT directory FROM session_v2 WHERE id = ? AND workspace_id IS NULL",
        )
        .bind(session)
        .fetch_optional(&mut connection)
        .await;
        connection.close().await?;
        directory
    }

    /// The activity watcher reuses a single connection, opened on its first poll.
    pub async fn activity(&self, session: &str) -> Result<Option<(i64, i64)>, sqlx::Error> {
        let pool = self
            .pool
            .get_or_try_init(|| {
                SqlitePoolOptions::new()
                    .max_connections(1)
                    .connect_with(self.options())
            })
            .await?;
        let times: Option<(Option<i64>, Option<i64>)> =
            sqlx::query_as("SELECT time_busy, time_idle FROM session_v2 WHERE id = ?")
                .bind(session)
                .fetch_optional(pool)
                .await?;
        Ok(times.and_then(|(busy, idle)| busy.zip(idle)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_missing_store_is_never_created_and_can_recover_on_the_next_poll() {
        let directory = tempfile::tempdir().unwrap();
        let db = SessionDatabase::new(directory.path().join("opencode.db"));
        assert!(db.recorded_directory("ses_1").await.is_err());
        assert!(db.activity("ses_1").await.is_err());
        assert!(!db.path().exists());

        let options = SqliteConnectOptions::new()
            .filename(db.path())
            .create_if_missing(true);
        let mut writer = SqliteConnection::connect_with(&options).await.unwrap();
        sqlx::query("CREATE TABLE session_v2 (id TEXT, directory TEXT, workspace_id TEXT, time_busy INTEGER, time_idle INTEGER)")
            .execute(&mut writer).await.unwrap();
        sqlx::query("INSERT INTO session_v2 VALUES ('ses_1', '/repo', NULL, 11, 12), ('ses_2', '/other', 'remote', 17, NULL)")
            .execute(&mut writer).await.unwrap();
        assert_eq!(
            db.recorded_directory("ses_1").await.unwrap().as_deref(),
            Some("/repo")
        );
        assert_eq!(db.recorded_directory("ses_2").await.unwrap(), None);
        assert!(db.pool.get().is_none());
        assert_eq!(db.activity("ses_1").await.unwrap(), Some((11, 12)));
        assert_eq!(db.activity("ses_2").await.unwrap(), None);
        assert_eq!(db.activity("missing").await.unwrap(), None);
        sqlx::query("UPDATE session_v2 SET time_idle = 21 WHERE id = 'ses_2'")
            .execute(&mut writer)
            .await
            .unwrap();
        assert_eq!(db.activity("ses_2").await.unwrap(), Some((17, 21)));
    }
}
