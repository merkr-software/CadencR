//! `conversation_summaries.db`, the index `agy` keeps of its conversations.

use std::collections::HashSet;
use std::path::{Path, PathBuf};

use cadencr_provider_sdk::ProviderError;
use chrono::DateTime;
use serde_json::Value;
use sqlx::sqlite::{SqliteConnectOptions, SqliteConnection};
use sqlx::{AssertSqlSafe, ConnectOptions, Connection};

use crate::events::uuid_segment;
use crate::mcp_inventory::file_uri_path;

const REQUIRED: [&str; 2] = ["conversation_id", "workspace_uris"];

#[derive(Debug, PartialEq, Eq)]
pub(super) struct Summary {
    pub(super) id: String,
    pub(super) cwd: PathBuf,
    pub(super) title: Option<String>,
    /// RFC 3339. Opening a conversation also changes it.
    pub(super) modified_at: Option<String>,
}

#[derive(sqlx::FromRow)]
struct Row {
    id: String,
    workspaces: String,
    title: String,
    preview: String,
    modified: String,
}

/// Conversations with content that no other one started, the latest first.
/// `agy -p` marks its own as not top-level: they are left out, as in
/// `session/list`.
pub(super) async fn top_level(index: &Path) -> Result<Vec<Summary>, ProviderError> {
    if !index.try_exists()? {
        return Ok(Vec::new());
    }
    let rows = match rows(index).await {
        Ok(rows) => rows,
        // `agy` can start or stop between the look at its files and the read.
        Err(_) => rows(index).await.map_err(|error| {
            ProviderError::new(format!(
                "Could not read Antigravity's conversation index: {error}"
            ))
        })?,
    };
    Ok(rows.into_iter().filter_map(summary).collect())
}

async fn rows(index: &Path) -> Result<Vec<Row>, sqlx::Error> {
    let mut connection = open(index).await?;
    let columns: HashSet<String> =
        sqlx::query_scalar("SELECT name FROM pragma_table_info('conversation_summaries')")
            .fetch_all(&mut connection)
            .await?
            .into_iter()
            .collect();
    if let Some(missing) = REQUIRED.into_iter().find(|name| !columns.contains(*name)) {
        return Err(sqlx::Error::ColumnNotFound(missing.to_owned()));
    }
    let rows = sqlx::query_as(AssertSqlSafe(query(&columns)))
        .fetch_all(&mut connection)
        .await?;
    connection.close().await?;
    Ok(rows)
}

/// `agy` keeps the index in WAL mode. Its `-wal` and `-shm` files exist while
/// it runs: a read-only connection then sees its latest writes, and only
/// leaves SQLite's reader marks in `-shm`. Otherwise the database file is
/// complete, and an immutable connection reads it without creating either.
async fn open(index: &Path) -> Result<SqliteConnection, sqlx::Error> {
    let beside = |suffix: &str| {
        let mut path = index.as_os_str().to_owned();
        path.push(suffix);
        PathBuf::from(path)
    };
    let in_use =
        beside("-shm").exists() && std::fs::metadata(beside("-wal")).is_ok_and(|wal| wal.len() > 0);
    SqliteConnectOptions::new()
        .filename(index)
        .read_only(true)
        .immutable(!in_use)
        .disable_statement_logging()
        .connect()
        .await
}

/// Releases of `agy` add columns: a missing one takes its neutral value.
fn query(columns: &HashSet<String>) -> String {
    let column = |name: &'static str, missing: &'static str| {
        if columns.contains(name) {
            name
        } else {
            missing
        }
    };
    let text = |name, alias| {
        format!(
            "COALESCE(CAST({} AS TEXT), '') AS {alias}",
            column(name, "''")
        )
    };
    format!(
        "SELECT {}, {}, {}, {}, {} FROM conversation_summaries \
         WHERE COALESCE({}, 0) = 0 AND COALESCE({}, 0) = 0 \
         AND COALESCE({}, '') = '' AND COALESCE({}, '') = '' AND COALESCE({}, 1) > 0 \
         ORDER BY modified DESC",
        text("conversation_id", "id"),
        text("workspace_uris", "workspaces"),
        text("title", "title"),
        text("preview", "preview"),
        text("last_modified_time", "modified"),
        column("non_top_level", "0"),
        column("nesting_depth", "0"),
        column("parent_conversation_id", "''"),
        column("spawner_conversation_id", "''"),
        column("step_count", "1"),
    )
}

fn summary(row: Row) -> Option<Summary> {
    if !uuid_segment(&row.id) {
        eprintln!("Skipped an Antigravity conversation with an unrecognized ID");
        return None;
    }
    let Some(cwd) = working_directory(&row.workspaces) else {
        eprintln!(
            "Skipped Antigravity conversation {}: it names no local folder",
            row.id
        );
        return None;
    };
    Some(Summary {
        id: row.id,
        cwd,
        title: first_line(&row.title).or_else(|| first_line(&row.preview)),
        modified_at: DateTime::parse_from_str(&row.modified, "%Y-%m-%d %H:%M:%S%.f%:z")
            .ok()
            .map(|time| time.to_rfc3339()),
    })
}

/// The first workspace folder is the `cwd` `session/list` gives; the others
/// are additional directories.
fn working_directory(workspaces: &str) -> Option<PathBuf> {
    let workspaces: Value = serde_json::from_str(workspaces).ok()?;
    file_uri_path(workspaces.get(0)?.as_str()?)
}

fn first_line(text: &str) -> Option<String> {
    text.lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .map(str::to_owned)
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";

    async fn writer(path: &Path) -> SqliteConnection {
        SqliteConnectOptions::new()
            .filename(path)
            .create_if_missing(true)
            .journal_mode(sqlx::sqlite::SqliteJournalMode::Wal)
            .connect()
            .await
            .unwrap()
    }

    async fn run(connection: &mut SqliteConnection, sql: &str) {
        sqlx::raw_sql(AssertSqlSafe(sql.to_owned()))
            .execute(connection)
            .await
            .unwrap();
    }

    fn files(directory: &Path) -> Vec<String> {
        let mut names: Vec<_> = std::fs::read_dir(directory)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .collect();
        names.sort();
        names
    }

    #[tokio::test]
    async fn an_older_schema_is_read_and_an_unknown_one_is_an_error() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("index.db");
        assert_eq!(top_level(&path).await.unwrap(), []);
        let mut agy = writer(&path).await;
        run(
            &mut agy,
            &format!(
                "CREATE TABLE conversation_summaries (conversation_id text, workspace_uris text);
                 INSERT INTO conversation_summaries VALUES
                 ('{ID}', '[\"file:///work/shared%20lib\",\"file:///other\"]'),
                 ('../escape', '[\"file:///work\"]'),
                 ('bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb', 'not json'),
                 ('cccccccc-cccc-4ccc-cccc-cccccccccccc', '[\"https://remote/repo\"]')"
            ),
        )
        .await;
        assert_eq!(
            top_level(&path).await.unwrap(),
            [Summary {
                id: ID.into(),
                cwd: "/work/shared lib".into(),
                title: None,
                modified_at: None,
            }]
        );
        run(
            &mut agy,
            "ALTER TABLE conversation_summaries RENAME COLUMN workspace_uris TO folders",
        )
        .await;
        let error = top_level(&path).await.unwrap_err().to_string();
        assert!(error.contains("workspace_uris"), "{error}");
    }

    #[tokio::test]
    async fn reads_beside_a_running_agy_and_writes_nothing_at_rest() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("index.db");
        let mut agy = writer(&path).await;
        run(
            &mut agy,
            &format!(
                "CREATE TABLE conversation_summaries (conversation_id text, title text,
                 preview text, workspace_uris text, last_modified_time datetime);
                 INSERT INTO conversation_summaries VALUES ('{ID}', '', '\n First line \nmore',
                 '[\"file:///work\"]', '2026-01-02 03:04:05.6+00:00')"
            ),
        )
        .await;
        let expected = [Summary {
            id: ID.into(),
            cwd: "/work".into(),
            title: Some("First line".into()),
            modified_at: Some("2026-01-02T03:04:05.600+00:00".into()),
        }];
        assert_eq!(files(temp.path()).len(), 3, "agy runs");
        assert_eq!(top_level(&path).await.unwrap(), expected);
        assert_eq!(files(temp.path()).len(), 3, "agy still runs");

        agy.close().await.unwrap();
        assert_eq!(files(temp.path()), ["index.db"]);
        let before = std::fs::read(&path).unwrap();
        assert_eq!(top_level(&path).await.unwrap(), expected);
        assert_eq!(files(temp.path()), ["index.db"]);
        assert_eq!(std::fs::read(&path).unwrap(), before);
    }
}
