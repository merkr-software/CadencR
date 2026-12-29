//! One conversation's `store.db`, read without touching Cursor's files.
//!
//! Two tables: `meta`, whose single row is the conversation's description
//! (JSON, hex-encoded), and `blobs`, content addressed by SHA-256. The
//! description names the latest root blob; see `transcript.rs` for the rest.
//!
//! Cursor writes in WAL mode and often leaves its `-wal` file behind. Even a
//! read-only connection would write to the `-shm` file next to it, so a store
//! with pending changes is copied to a private folder and read there.

use std::path::{Path, PathBuf};
use std::time::SystemTime;

use cadencr_provider_sdk::ProviderError;
use futures_util::TryStreamExt;
use serde_json::Value;
use sqlx::sqlite::{SqliteConnectOptions, SqliteConnection};
use sqlx::{Connection, Row};
use tempfile::TempDir;

use super::files::{hex, STORE_FILE};

/// How often a store Cursor changes while it is copied is copied again.
const COPY_ATTEMPTS: usize = 3;
/// SQLite's pending changes: write-ahead log, or rollback journal.
const PENDING_SUFFIXES: [&str; 2] = ["-wal", "-journal"];

pub struct Store {
    connection: SqliteConnection,
    pub description: Description,
    /// Deleted with the store.
    _copy: Option<TempDir>,
}

/// The conversation's own description.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Description {
    pub name: Option<String>,
    pub created_at_ms: Option<u64>,
    pub is_subagent: bool,
    root: Option<String>,
}

impl Description {
    fn parse(raw: &[u8]) -> Option<Self> {
        let decoded = if raw.starts_with(b"{") {
            raw.to_vec()
        } else {
            unhex(raw)?
        };
        let value: Value = serde_json::from_slice(&decoded).ok()?;
        let text = |key: &str| {
            value
                .get(key)
                .and_then(Value::as_str)
                .filter(|text| !text.trim().is_empty())
                .map(ToOwned::to_owned)
        };
        Some(Self {
            // Cursor's placeholder until it names the conversation.
            name: text("name").filter(|name| name != "New Agent"),
            created_at_ms: value.get("createdAt").and_then(Value::as_u64),
            is_subagent: value.get("subagentInfo").is_some_and(Value::is_object),
            root: text("latestRootBlobId"),
        })
    }
}

impl Store {
    /// Open the store in a conversation's `folder`.
    pub async fn open(folder: &Path) -> Result<Self, ProviderError> {
        let file = folder.join(STORE_FILE);
        let (mut connection, copy) = if pending_files(&file).is_empty() {
            // Nothing pending: the file alone is complete. `immutable` is what
            // lets SQLite open a WAL store read-only without creating files.
            let options = SqliteConnectOptions::new()
                .filename(&file)
                .read_only(true)
                .immutable(true);
            (connect(&options).await?, None)
        } else {
            let copy = copy_settled(&file)?;
            let options = SqliteConnectOptions::new().filename(copy.path().join(STORE_FILE));
            (connect(&options).await?, Some(copy))
        };
        let raw: Vec<u8> = sqlx::query("SELECT CAST(value AS BLOB) FROM meta WHERE key = '0'")
            .fetch_optional(&mut connection)
            .await
            .map_err(unreadable)?
            .ok_or_else(|| unknown_format("no description"))?
            .try_get(0)
            .map_err(unreadable)?;
        let description =
            Description::parse(&raw).ok_or_else(|| unknown_format("its description"))?;
        Ok(Self {
            connection,
            description,
            _copy: copy,
        })
    }

    /// The conversation's latest state; `None` before its first prompt.
    pub async fn root(&mut self) -> Result<Option<Vec<u8>>, ProviderError> {
        match self.description.root.clone() {
            Some(id) => self.blob_named(&id).await,
            None => Ok(None),
        }
    }

    /// The blob a message refers to by its raw digest.
    pub async fn blob(&mut self, digest: &[u8]) -> Result<Vec<u8>, ProviderError> {
        self.blob_named(&hex(digest))
            .await?
            .ok_or_else(|| unknown_format("a missing part"))
    }

    async fn blob_named(&mut self, id: &str) -> Result<Option<Vec<u8>>, ProviderError> {
        sqlx::query("SELECT CAST(data AS BLOB) FROM blobs WHERE id = ?1")
            .bind(id)
            .fetch_optional(&mut self.connection)
            .await
            .map_err(unreadable)?
            .map(|row| row.try_get(0).map_err(unreadable))
            .transpose()
    }

    /// Every JSON blob, oldest first: the messages exchanged with the model,
    /// including those a compaction has since dropped from its context.
    pub async fn json_blobs(&mut self, mut visit: impl FnMut(Value)) -> Result<(), ProviderError> {
        let mut rows = sqlx::query(
            "SELECT CAST(data AS BLOB) FROM blobs \
             WHERE substr(CAST(data AS BLOB), 1, 1) = x'7b' ORDER BY rowid",
        )
        .fetch(&mut self.connection);
        while let Some(row) = rows.try_next().await.map_err(unreadable)? {
            let data: &[u8] = row.try_get(0).map_err(unreadable)?;
            // A file the agent read can start with `{` too: not a message.
            if let Ok(value) = serde_json::from_slice(data) {
                visit(value);
            }
        }
        Ok(())
    }

    /// Write a complete, standalone copy to `target`, which must not exist.
    pub async fn copy_to(&mut self, target: &Path) -> Result<(), ProviderError> {
        let target = target
            .to_str()
            .ok_or_else(|| ProviderError::new("Cursor's folder has a non-UTF-8 name"))?;
        sqlx::query("VACUUM INTO ?1")
            .bind(target)
            .execute(&mut self.connection)
            .await
            .map(|_| ())
            .map_err(|error| {
                ProviderError::new(format!("could not copy Cursor's conversation: {error}"))
            })
    }
}

async fn connect(options: &SqliteConnectOptions) -> Result<SqliteConnection, ProviderError> {
    SqliteConnection::connect_with(options)
        .await
        .map_err(unreadable)
}

fn unreadable(error: sqlx::Error) -> ProviderError {
    ProviderError::new(format!("could not read Cursor's conversation: {error}"))
}

pub fn unknown_format(what: &str) -> ProviderError {
    ProviderError::new(format!(
        "Cursor saved this conversation in a format this connector does not know ({what})"
    ))
}

fn sibling(file: &Path, suffix: &str) -> PathBuf {
    let mut name = file.as_os_str().to_owned();
    name.push(suffix);
    PathBuf::from(name)
}

fn pending_files(file: &Path) -> Vec<&'static str> {
    PENDING_SUFFIXES
        .into_iter()
        .filter(|suffix| {
            std::fs::metadata(sibling(file, suffix)).is_ok_and(|metadata| metadata.len() > 0)
        })
        .collect()
}

/// Copy the store with its pending changes, again if Cursor wrote meanwhile:
/// the files only make sense together.
fn copy_settled(file: &Path) -> Result<TempDir, ProviderError> {
    for _ in 0..COPY_ATTEMPTS {
        let before = stamps(file);
        let folder = tempfile::Builder::new()
            .prefix("cadencr-cursor-")
            .tempdir()?;
        let target = folder.path().join(STORE_FILE);
        std::fs::copy(file, &target)?;
        for suffix in pending_files(file) {
            match std::fs::copy(sibling(file, suffix), sibling(&target, suffix)) {
                // Checkpointed meanwhile: the stamps differ, so copy again.
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                copied => {
                    copied?;
                }
            }
        }
        if stamps(file) == before {
            return Ok(folder);
        }
    }
    Err(ProviderError::new("Cursor is writing to this conversation"))
}

type Stamp = Option<(u64, Option<SystemTime>)>;

fn stamps(file: &Path) -> Vec<Stamp> {
    std::iter::once("")
        .chain(PENDING_SUFFIXES)
        .map(|suffix| {
            let metadata = std::fs::metadata(sibling(file, suffix)).ok()?;
            Some((metadata.len(), metadata.modified().ok()))
        })
        .collect()
}

fn unhex(text: &[u8]) -> Option<Vec<u8>> {
    let digit = |byte: u8| char::from(byte).to_digit(16);
    let pairs = text.chunks_exact(2);
    if !pairs.remainder().is_empty() {
        return None;
    }
    pairs
        .map(|pair| u8::try_from(digit(pair[0])? * 16 + digit(pair[1])?).ok())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::{unhex, Description};

    #[test]
    fn reads_a_description_plain_or_hex_encoded() {
        let json = br#"{"name":"Fix","createdAt":5,"latestRootBlobId":"ab","new":1}"#;
        let hex: String = json.iter().map(|byte| format!("{byte:02x}")).collect();
        let expected = Description {
            name: Some("Fix".into()),
            created_at_ms: Some(5),
            is_subagent: false,
            root: Some("ab".into()),
        };
        assert_eq!(Description::parse(json), Some(expected));
        assert_eq!(Description::parse(hex.as_bytes()), Description::parse(json));
        assert_eq!(Description::parse(b"zz"), None);
        assert_eq!(unhex(b"abc"), None);
    }

    #[test]
    fn cursors_placeholder_is_not_a_name() {
        let parsed = Description::parse(br#"{"name":"New Agent","subagentInfo":{}}"#).unwrap();
        assert_eq!(parsed.name, None);
        assert!(parsed.is_subagent);
    }
}
