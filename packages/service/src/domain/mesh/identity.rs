//! This machine's identity: `node.json` in the data directory.
//!
//! The desktop app's service and `cadencr serve` resolve the same data
//! directory, so they are one machine. A QA run's `--data-dir` is another.
//! The file is owner-only (0600) and replaced atomically; the first one to
//! exist wins, so two services starting together cannot split the identity.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::error::AppError;
use crate::shared::atomic_file::write_atomic_private;
use crate::shared::discard::cleanup;
use crate::shared::no_replace_rename::rename_no_replace;
use crate::shared::secure_fs::open_owner_only_read;

const FILE_VERSION: u32 = 1;
const FILE_NAME: &str = "node.json";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NodeIdentity {
    pub version: u32,
    pub id: String,
    /// The name the user gave this machine; `None` uses its own name.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
}

/// `<data>/node.json` for this process's data roots.
pub fn default_path() -> Result<PathBuf, AppError> {
    crate::shared::app_paths::data_dir()
        .map(|dir| dir.join(FILE_NAME))
        .map_err(|error| AppError::internal(format!("cannot locate the data directory: {error}")))
}

/// The identity at `path`, created with a fresh id when there is none.
pub fn load_or_create(path: &Path) -> Result<NodeIdentity, AppError> {
    if let Some(identity) = read(path)? {
        return Ok(identity);
    }
    let fresh = NodeIdentity {
        version: FILE_VERSION,
        id: crate::shared::cross_machine_id::new_uuid(),
        name: None,
    };
    create_once(path, &serialize(&fresh)?)?;
    read(path)?.ok_or_else(|| {
        AppError::internal(format!("{} vanished while it was created", path.display()))
    })
}

/// The machine key file beside the identity file at `node_file`
/// (`<data>/node.key` for `<data>/node.json`).
pub fn key_path(node_file: &Path) -> PathBuf {
    node_file.with_extension("key")
}

/// Write `contents` to `path` (owner-only) unless a file is already there:
/// the first writer wins and a later one leaves it untouched, so two
/// processes starting together keep one value. Read the file back after.
pub(super) fn create_once(path: &Path, contents: &str) -> Result<(), AppError> {
    let name = path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    let staged = path.with_file_name(format!(".{name}.{}.new", uuid::Uuid::new_v4()));
    write_atomic_private(&staged, contents)?;
    let renamed = rename_no_replace(&staged, path);
    if renamed.is_err() {
        cleanup(std::fs::remove_file(&staged), "remove a staged mesh file");
    }
    match renamed {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => Ok(()),
        Err(error) => Err(AppError::internal(format!(
            "cannot create {}: {error}",
            path.display()
        ))),
    }
}

/// Give the identity at `path` the name `name` (`None`: its own name). The
/// file must still hold `id`, the identity this process runs as: a missing or
/// replaced file is reported instead of being recreated under another id.
pub fn rename(path: &Path, id: &str, name: Option<String>) -> Result<(), AppError> {
    let mut identity = read(path)?.ok_or_else(|| {
        AppError::internal(format!(
            "{} is missing; restart CadencR to recreate it",
            path.display()
        ))
    })?;
    if identity.id != id {
        return Err(AppError::internal(format!(
            "{} now names machine {}, not {id}; restart CadencR to use it",
            path.display(),
            identity.id
        )));
    }
    identity.name = name;
    write_atomic_private(path, &serialize(&identity)?)
}

/// The owner-only file at `path`, or `None` when there is none.
pub(super) fn open_existing(path: &Path) -> Result<Option<std::fs::File>, AppError> {
    match open_owner_only_read(path) {
        Ok(file) => Ok(Some(file)),
        Err(error)
            if error
                .downcast_ref::<std::io::Error>()
                .is_some_and(|io| io.kind() == std::io::ErrorKind::NotFound) =>
        {
            Ok(None)
        }
        Err(error) => Err(AppError::internal(format!("{error:#}"))),
    }
}

fn read(path: &Path) -> Result<Option<NodeIdentity>, AppError> {
    let Some(file) = open_existing(path)? else {
        return Ok(None);
    };
    let identity: NodeIdentity = serde_json::from_reader(std::io::BufReader::new(file))
        .map_err(|error| corrupt(path, error))?;
    if identity.version != FILE_VERSION {
        return Err(corrupt(
            path,
            format!("unsupported version {}", identity.version),
        ));
    }
    uuid::Uuid::parse_str(&identity.id).map_err(|error| corrupt(path, error))?;
    Ok(Some(identity))
}

fn serialize(identity: &NodeIdentity) -> Result<String, AppError> {
    serde_json::to_string_pretty(identity)
        .map_err(|error| AppError::internal(format!("cannot serialize the node identity: {error}")))
}

/// Never replaced silently: a new id would make this machine a stranger to
/// every peer that knows it.
fn corrupt(path: &Path, error: impl std::fmt::Display) -> AppError {
    AppError::internal(format!(
        "{} is unreadable ({error}); fix or remove it to give this machine a new identity",
        path.display()
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_identity_is_created_once_and_kept() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(FILE_NAME);
        let first = load_or_create(&path).unwrap();
        assert_eq!(
            uuid::Uuid::parse_str(&first.id).unwrap().get_version_num(),
            4
        );
        assert_eq!(first.name, None);
        assert_eq!(load_or_create(&path).unwrap(), first);
        let leftovers = std::fs::read_dir(dir.path()).unwrap().count();
        assert_eq!(leftovers, 1, "no staged file is left behind");
    }

    #[cfg(unix)]
    #[test]
    fn the_file_is_owner_only() {
        use std::os::unix::fs::PermissionsExt as _;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(FILE_NAME);
        load_or_create(&path).unwrap();
        let mode = std::fs::metadata(&path).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o600);
    }

    #[test]
    fn a_rename_keeps_the_id() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(FILE_NAME);
        let identity = load_or_create(&path).unwrap();
        rename(&path, &identity.id, Some("Studio".into())).unwrap();
        let renamed = load_or_create(&path).unwrap();
        assert_eq!(renamed.id, identity.id);
        assert_eq!(renamed.name.as_deref(), Some("Studio"));
        rename(&path, &identity.id, None).unwrap();
        assert_eq!(load_or_create(&path).unwrap(), identity);
    }

    #[test]
    fn a_rename_never_recreates_the_identity_under_another_id() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(FILE_NAME);
        let running = load_or_create(&path).unwrap();
        std::fs::remove_file(&path).unwrap();
        let missing = rename(&path, &running.id, Some("Studio".into())).unwrap_err();
        assert!(missing.to_string().contains("missing"), "{missing}");
        assert!(!path.exists());

        let other = load_or_create(&path).unwrap();
        let replaced = rename(&path, &running.id, Some("Studio".into())).unwrap_err();
        assert!(replaced.to_string().contains(&other.id), "{replaced}");
        assert_eq!(load_or_create(&path).unwrap(), other);
    }

    #[test]
    fn an_existing_identity_wins_over_a_concurrent_creation() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(FILE_NAME);
        let ids: Vec<String> = std::thread::scope(|scope| {
            let handles: Vec<_> = (0..8)
                .map(|_| scope.spawn(|| load_or_create(&path).unwrap().id))
                .collect();
            handles
                .into_iter()
                .map(|handle| handle.join().unwrap())
                .collect()
        });
        assert!(ids.iter().all(|id| id == &ids[0]), "{ids:?}");
    }

    #[test]
    fn a_corrupt_file_is_reported_not_replaced() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(FILE_NAME);
        std::fs::write(&path, "{").unwrap();
        let error = load_or_create(&path).unwrap_err().to_string();
        assert!(error.contains("unreadable"), "{error}");
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "{");
    }
}
