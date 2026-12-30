//! OpenCode's saved conversations, in the SQLite databases of its data
//! directory.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::time::Duration;

use async_trait::async_trait;
use chrono::{DateTime, Utc};
use serde_json::{json, Value};
use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions, SqliteRow};
use sqlx::{Row, SqlitePool};

use super::types::{is_naming_request, ImportedMessage};
use crate::adapter::{ConversationHistorySource, RuntimeError, SavedConversation, SavedTranscript};
use crate::error::AppError;
use crate::opencode::bindings;
use crate::shared::path_rebase::same_folder;

/// OpenCode 2.x tables, read beside the 1.x ones.
mod v2;

/// The title of a session OpenCode has not named, followed by its date.
const PLACEHOLDER_TITLE: &str = "New session - ";

pub struct OpenCodeHistory;

#[async_trait]
impl ConversationHistorySource for OpenCodeHistory {
    async fn list_conversations(
        &self,
        directories: &[PathBuf],
    ) -> Result<Vec<SavedConversation>, RuntimeError> {
        let mut out = Vec::new();
        let mut databases = Databases::find()?;
        while let Some(path) = databases.next() {
            out.extend(databases.read(&path, list_in_db(&path, directories).await));
        }
        databases.finish(out.into_iter().flatten().collect())
    }

    async fn read_conversation(
        &self,
        _profile: Option<&str>,
        cwd: &Path,
        session_id: &str,
    ) -> Result<Option<SavedTranscript>, RuntimeError> {
        let mut databases = Databases::find()?;
        while let Some(path) = databases.next() {
            let read = read_in_db(&path, cwd, session_id).await;
            if let Some(transcript) = databases.read(&path, read).flatten() {
                return Ok(Some(transcript));
            }
        }
        databases.finish(None)
    }
}

/// OpenCode's databases, one per release channel. One that cannot be read (an
/// old channel's) is skipped as long as another can.
struct Databases {
    paths: std::vec::IntoIter<PathBuf>,
    any_read: bool,
    error: Option<RuntimeError>,
}

impl Databases {
    fn find() -> Result<Self, RuntimeError> {
        let paths =
            opencode_db_files().map_err(|error| RuntimeError::Generic(error.to_string()))?;
        Ok(Self {
            paths: paths.into_iter(),
            any_read: false,
            error: None,
        })
    }

    fn next(&mut self) -> Option<PathBuf> {
        self.paths.next()
    }

    fn read<T>(&mut self, path: &Path, result: Result<T, AppError>) -> Option<T> {
        match result {
            Ok(found) => {
                self.any_read = true;
                Some(found)
            }
            Err(error) => {
                tracing::warn!(db = %path.display(), %error, "failed to read an OpenCode database");
                self.error = Some(RuntimeError::Generic(format!(
                    "read {}: {error}",
                    path.display()
                )));
                None
            }
        }
    }

    fn finish<T>(self, found: T) -> Result<T, RuntimeError> {
        match self.error {
            Some(error) if !self.any_read => Err(error),
            _ => Ok(found),
        }
    }
}

/// The table a session is in: 1.x or 2.x.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Schema {
    V1,
    V2,
}

/// The tables of a database, the ones to trust first: a 2.x database keeps
/// the 1.x tables it migrated from, and a 1.x session its own do not hold yet
/// (a migration still running) counts too.
async fn schemas(pool: &SqlitePool) -> Result<Vec<Schema>, AppError> {
    let mut out = Vec::new();
    if v2::has_table(pool, "session_v2").await? {
        out.push(Schema::V2);
    }
    if v2::has_table(pool, "session").await? {
        out.push(Schema::V1);
    }
    Ok(out)
}

/// Which messages of a session to load.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Messages {
    All,
    /// The first prompt only: what a list row needs.
    FirstPrompt,
}

impl Messages {
    /// SQL's "no limit" is a negative one.
    fn limit(self) -> i64 {
        match self {
            Self::All => -1,
            Self::FirstPrompt => 1,
        }
    }
}

async fn list_in_db(
    db_path: &Path,
    directories: &[PathBuf],
) -> Result<Vec<SavedConversation>, AppError> {
    let pool = open_readonly_pool(db_path).await?;
    let directories: Vec<_> = directories
        .iter()
        .map(|path| path.to_string_lossy())
        .collect();
    let directories = json!(directories).to_string();
    let mut known = HashSet::new();
    let mut out = Vec::new();
    for schema in schemas(&pool).await? {
        let sessions = match schema {
            Schema::V1 => sqlx::query(
                "SELECT id, directory, title, model, time_created, time_updated FROM session
                 WHERE directory IN (SELECT value FROM json_each(?)) AND parent_id IS NULL
                   AND EXISTS (SELECT 1 FROM message WHERE session_id = session.id)",
            ),
            Schema::V2 => sqlx::query(
                "SELECT id, directory, title, model, time_created, time_updated FROM session_v2
                 WHERE directory IN (SELECT value FROM json_each(?)) AND parent_id IS NULL
                   AND EXISTS (SELECT 1 FROM session_message
                               WHERE session_id = session_v2.id AND type IN ('user', 'assistant'))",
            ),
        }
        .bind(&directories)
        .fetch_all(&pool)
        .await?;
        for session in sessions {
            let mut conversation = conversation(&session, schema)?;
            if !known.insert(conversation.session_id.clone()) {
                continue;
            }
            let id = &conversation.session_id;
            let prompt = load_messages(&pool, schema, id, Messages::FirstPrompt).await?;
            if set_title(&mut conversation, &prompt) {
                out.push(conversation);
            }
        }
    }
    Ok(out)
}

async fn read_in_db(
    db_path: &Path,
    cwd: &Path,
    session_id: &str,
) -> Result<Option<SavedTranscript>, AppError> {
    let pool = open_readonly_pool(db_path).await?;
    for schema in schemas(&pool).await? {
        let session = match schema {
            Schema::V1 => sqlx::query("SELECT * FROM session WHERE id = ? AND parent_id IS NULL"),
            Schema::V2 => {
                sqlx::query("SELECT * FROM session_v2 WHERE id = ? AND parent_id IS NULL")
            }
        }
        .bind(session_id)
        .fetch_optional(&pool)
        .await?;
        let Some(session) = session else {
            continue;
        };
        let mut conversation = conversation(&session, schema)?;
        if !same_folder(&conversation.cwd, cwd) {
            return Ok(None);
        }
        let messages = load_messages(&pool, schema, session_id, Messages::All).await?;
        if messages.is_empty() || !set_title(&mut conversation, &messages) {
            return Ok(None);
        }
        return Ok(Some(SavedTranscript {
            conversation,
            messages,
        }));
    }
    Ok(None)
}

/// A row of either session table, titled as OpenCode does.
fn conversation(session: &SqliteRow, schema: Schema) -> Result<SavedConversation, AppError> {
    let id: String = session.try_get("id")?;
    let directory: String = session.try_get("directory")?;
    let model: Option<String> = session.try_get("model")?;
    let model = match schema {
        Schema::V1 => (bindings().session_model)(model),
        Schema::V2 => model.and_then(|raw| v2::session_model(&raw, &id)),
    };
    let started_at = int_timestamp_field(session, "time_created");
    let updated_at = int_timestamp_field(session, "time_updated").or(started_at.clone());
    Ok(SavedConversation::builder(id, directory)
        .maybe_title(session.try_get::<Option<String>, _>("title")?)
        .maybe_model(model)
        .maybe_started_at(started_at)
        .maybe_updated_at(updated_at)
        .build())
}

/// Title a session OpenCode has not named after its first prompt. False for
/// one of Cadencr's own naming runs, which only that prompt gives away.
fn set_title(conversation: &mut SavedConversation, messages: &[ImportedMessage]) -> bool {
    let prompt = messages
        .iter()
        .find(|message| message.role == "user" && !message.content.trim().is_empty())
        .map(|message| message.content.as_str());
    if prompt.is_some_and(is_naming_request) {
        return false;
    }
    let named = conversation
        .title
        .as_deref()
        .is_some_and(|title| !title.trim().is_empty() && !title.starts_with(PLACEHOLDER_TITLE));
    if let Some(prompt) = prompt.filter(|_| !named) {
        conversation.title = Some(prompt.to_owned());
    }
    true
}

async fn load_messages(
    pool: &SqlitePool,
    schema: Schema,
    session_id: &str,
    which: Messages,
) -> Result<Vec<ImportedMessage>, AppError> {
    match schema {
        Schema::V1 => load_v1_messages(pool, session_id, which).await,
        Schema::V2 => v2::load_messages(pool, session_id, which).await,
    }
}

fn opencode_db_files() -> Result<Vec<PathBuf>, AppError> {
    let Some(dir) = super::opencode_data_dir() else {
        return Ok(Vec::new());
    };
    let entries = match std::fs::read_dir(&dir) {
        Ok(entries) => entries,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(err) => return Err(AppError::internal(format!("read {}: {err}", dir.display()))),
    };
    Ok(entries
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| {
            path.file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|name| name.starts_with("opencode") && name.ends_with(".db"))
        })
        .collect())
}

async fn open_readonly_pool(db_path: &Path) -> Result<SqlitePool, AppError> {
    let options = SqliteConnectOptions::new()
        .filename(db_path)
        .read_only(true)
        .foreign_keys(false)
        .busy_timeout(Duration::from_millis(5000))
        .pragma("query_only", "true");
    Ok(SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(options)
        .await?)
}

async fn load_v1_messages(
    pool: &SqlitePool,
    session_id: &str,
    which: Messages,
) -> Result<Vec<ImportedMessage>, AppError> {
    let rows = sqlx::query(
        "SELECT id, time_created, data
         FROM message
         WHERE session_id = ?1 AND (?2 < 0 OR json_extract(data, '$.role') = 'user')
         ORDER BY time_created ASC, id ASC
         LIMIT ?2",
    )
    .bind(session_id)
    .bind(which.limit())
    .fetch_all(pool)
    .await?;

    let mut out = Vec::new();
    let append_message = bindings().append_message;
    for row in rows {
        let message_id: String = row.try_get("id")?;
        let data: String = row.try_get("data")?;
        let message_time = int_timestamp_field(&row, "time_created");
        let mut message_json: Value = serde_json::from_str(&data).unwrap_or_else(|_| json!({}));
        ensure_object_field(&mut message_json, "id", json!(message_id));
        ensure_object_field(&mut message_json, "sessionID", json!(session_id));
        if let Some(ts) = message_time.clone() {
            ensure_object_field(&mut message_json, "created_at", json!(ts));
        }
        let parts = load_message_parts(pool, session_id, &message_id).await?;
        if !parts.is_empty() {
            ensure_object_field(&mut message_json, "parts", Value::Array(parts));
        }
        append_message(&message_json, &mut out);
    }
    Ok(out)
}

async fn load_message_parts(
    pool: &SqlitePool,
    session_id: &str,
    message_id: &str,
) -> Result<Vec<Value>, AppError> {
    let rows = sqlx::query(
        "SELECT data
         FROM part
         WHERE session_id = ? AND message_id = ?
         ORDER BY time_created ASC, id ASC",
    )
    .bind(session_id)
    .bind(message_id)
    .fetch_all(pool)
    .await?;
    Ok(rows
        .into_iter()
        .filter_map(|row| row.try_get::<String, _>("data").ok())
        .filter_map(|raw| serde_json::from_str::<Value>(&raw).ok())
        .collect())
}

fn ensure_object_field(value: &mut Value, key: &str, field: Value) {
    if let Some(object) = value.as_object_mut() {
        object.entry(key.to_string()).or_insert(field);
    }
}

fn int_timestamp_field(row: &SqliteRow, field: &str) -> Option<String> {
    let millis = row.try_get::<Option<i64>, _>(field).ok().flatten()?;
    DateTime::<Utc>::from_timestamp_millis(millis).map(|dt| dt.to_rfc3339())
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn exec(pool: &SqlitePool, sql: &str) {
        sqlx::query(sqlx::AssertSqlSafe(sql))
            .execute(pool)
            .await
            .unwrap();
    }

    /// Every listed conversation of `/repo`, read whole. The row and the
    /// transcript describe it the same way.
    async fn read_all(db: &Path) -> Vec<SavedTranscript> {
        let repo = PathBuf::from("/repo");
        let mut out = Vec::new();
        for row in list_in_db(db, std::slice::from_ref(&repo)).await.unwrap() {
            let read = read_in_db(db, &repo, &row.session_id).await.unwrap();
            let transcript = read.expect("a listed conversation reads");
            assert_eq!(transcript.conversation, row);
            out.push(transcript);
        }
        out
    }

    #[tokio::test]
    async fn list_project_conversations_reads_opencode_sqlite_messages_and_parts() {
        let db = tempfile::NamedTempFile::new().unwrap();
        let url = format!("sqlite://{}", db.path().display());
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect(&url)
            .await
            .unwrap();

        exec(
            &pool,
            r#"CREATE TABLE session (
                id TEXT PRIMARY KEY,
                directory TEXT NOT NULL,
                title TEXT NOT NULL,
                parent_id TEXT,
                model TEXT,
                time_created INTEGER,
                time_updated INTEGER
            )"#,
        )
        .await;
        exec(
            &pool,
            r#"CREATE TABLE message (
                id TEXT PRIMARY KEY,
                session_id TEXT NOT NULL,
                time_created INTEGER,
                data TEXT NOT NULL
            )"#,
        )
        .await;
        exec(
            &pool,
            r#"CREATE TABLE part (
                id TEXT PRIMARY KEY,
                message_id TEXT NOT NULL,
                session_id TEXT NOT NULL,
                time_created INTEGER,
                data TEXT NOT NULL
            )"#,
        )
        .await;

        exec(&pool, "INSERT INTO session (id, directory, title, model, time_created, time_updated) VALUES ('ses_1', '/repo', 'OpenCode title', '{\"providerID\":\"openai\",\"modelID\":\"gpt-5.3-codex\"}', 1770000000000, 1770000005000)").await;
        exec(&pool, "INSERT INTO message (id, session_id, time_created, data) VALUES ('msg_1', 'ses_1', 1770000001000, '{\"role\":\"user\"}')").await;
        exec(&pool, "INSERT INTO message (id, session_id, time_created, data) VALUES ('msg_2', 'ses_1', 1770000002000, '{\"role\":\"assistant\",\"providerID\":\"openai\",\"modelID\":\"gpt-5.3-codex\"}')").await;
        exec(&pool, "INSERT INTO part (id, message_id, session_id, time_created, data) VALUES ('part_1', 'msg_1', 'ses_1', 1770000001000, '{\"id\":\"part_1\",\"type\":\"text\",\"text\":\"hello\"}')").await;
        exec(&pool, "INSERT INTO part (id, message_id, session_id, time_created, data) VALUES ('part_2', 'msg_2', 'ses_1', 1770000002000, '{\"id\":\"part_2\",\"type\":\"tool\",\"tool\":\"bash\",\"callID\":\"call_1\",\"state\":{\"input\":{\"command\":\"ls\"},\"output\":\"ok\"}}')").await;
        drop(pool);

        let conversations = read_all(db.path()).await;

        assert_eq!(conversations.len(), 1);
        let conv = &conversations[0];
        assert_eq!(
            (
                conv.conversation.session_id.as_str(),
                conv.conversation.title.as_deref(),
                conv.conversation.model.as_deref()
            ),
            (
                "ses_1",
                Some("OpenCode title"),
                Some("openai/gpt-5.3-codex")
            )
        );
        assert_eq!(
            (conv.messages.len(), conv.messages[0].content.as_str()),
            (2, "hello")
        );
        assert_eq!(conv.messages[1].tool_name.as_deref(), Some("Bash"));
        assert_eq!(
            conv.messages[1].model.as_deref(),
            Some("openai/gpt-5.3-codex")
        );
    }

    /// A 2.x database still holding the 1.x tables it migrated from: its own
    /// tables win, a 1.x session it does not hold yet is still listed.
    #[tokio::test]
    async fn a_v2_database_lists_its_sessions_and_unmigrated_v1_ones() {
        let db = tempfile::NamedTempFile::new().unwrap();
        let url = format!("sqlite://{}", db.path().display());
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect(&url)
            .await
            .unwrap();
        for sql in [
            "CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT NOT NULL, title TEXT NOT NULL, parent_id TEXT, model TEXT, time_created INTEGER, time_updated INTEGER)",
            "CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, time_created INTEGER, data TEXT NOT NULL)",
            "CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT NOT NULL, session_id TEXT NOT NULL, time_created INTEGER, data TEXT NOT NULL)",
            "CREATE TABLE session_v2 (id TEXT PRIMARY KEY, directory TEXT NOT NULL, title TEXT, parent_id TEXT, model TEXT, time_created INTEGER, time_updated INTEGER)",
            "CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL, seq INTEGER NOT NULL, time_created INTEGER, data TEXT NOT NULL)",
            "INSERT INTO session VALUES ('ses_old', '/repo', 'Migrated', NULL, NULL, 1, 2)",
            "INSERT INTO message VALUES ('m_old', 'ses_old', 1, '{\"role\":\"user\"}')",
            "INSERT INTO part VALUES ('p_old', 'm_old', 'ses_old', 1, '{\"id\":\"p_old\",\"type\":\"text\",\"text\":\"stale copy\"}')",
            "INSERT INTO session VALUES ('ses_v1', '/repo', 'New session - 2026-04-18', NULL, NULL, 1, 2)",
            "INSERT INTO message VALUES ('m_v1', 'ses_v1', 1, '{\"role\":\"user\"}')",
            "INSERT INTO part VALUES ('p_v1', 'm_v1', 'ses_v1', 1, '{\"id\":\"p_v1\",\"type\":\"text\",\"text\":\"v1 only\"}')",
            "INSERT INTO session_v2 VALUES ('ses_old', '/repo', 'Migrated', NULL, '{\"id\":\"big-pickle\",\"providerID\":\"opencode\"}', 1, 3)",
            "INSERT INTO session_message VALUES ('u1', 'ses_old', 'user', 1, 1, '{\"text\":\"from v2\",\"files\":[]}')",
            "INSERT INTO session_message VALUES ('i1', 'ses_old', 'idle', 2, 2, '{}')",
            "CREATE TABLE session_part (id INTEGER PRIMARY KEY, message_id TEXT NOT NULL, session_id TEXT NOT NULL, ordinal INTEGER NOT NULL, data TEXT NOT NULL)",
            "INSERT INTO session_message VALUES ('a1', 'ses_old', 'assistant', 3, 3, '{\"content\":[{\"type\":\"text\",\"text\":\"inline tail\"}]}')",
            "INSERT INTO session_part VALUES (1, 'a1', 'ses_old', 1, '{\"type\":\"text\",\"text\":\"second part\"}')",
            "INSERT INTO session_part VALUES (2, 'a1', 'ses_old', 0, '{\"type\":\"text\",\"text\":\"first part\"}')",
            "INSERT INTO session VALUES ('ses_naming', '/repo', 'New session - 2026', NULL, NULL, 1, 2)",
            "INSERT INTO message VALUES ('m_n', 'ses_naming', 1, '{\"role\":\"user\"}')",
            "INSERT INTO part VALUES ('p_n', 'm_n', 'ses_naming', 1, '{\"id\":\"p_n\",\"type\":\"text\",\"text\":\"Now name this session. User''s first message: x\"}')",
            "INSERT INTO session VALUES ('ses_empty', '/repo', 'No message', NULL, NULL, 1, 2)",
            "INSERT INTO session_v2 VALUES ('ses_child', '/repo', 'Child', 'ses_old', NULL, 1, 3)",
            "INSERT INTO session_v2 VALUES ('ses_other', '/elsewhere', 'Other', NULL, NULL, 1, 3)",
        ] {
            exec(&pool, sql).await;
        }
        drop(pool);

        let conversations = read_all(db.path()).await;

        let summary: Vec<_> = conversations
            .iter()
            .map(|conv| {
                (
                    conv.conversation.session_id.as_str(),
                    conv.messages[0].content.as_str(),
                )
            })
            .collect();
        assert_eq!(summary, vec![("ses_old", "from v2"), ("ses_v1", "v1 only")]);
        assert_eq!(
            conversations[0].conversation.model.as_deref(),
            Some("opencode/big-pickle")
        );
        let contents: Vec<_> = conversations[0]
            .messages
            .iter()
            .map(|message| message.content.as_str())
            .collect();
        assert_eq!(
            contents,
            vec!["from v2", "first part", "second part", "inline tail"],
            "idle rows are not messages; part rows come first, by ordinal"
        );
        assert_eq!(
            conversations[1].conversation.title.as_deref(),
            Some("v1 only"),
            "an unnamed session is titled after its first prompt"
        );
    }
}
