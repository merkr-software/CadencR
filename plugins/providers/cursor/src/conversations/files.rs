//! Where Cursor keeps the conversations of a folder.
//!
//! - `chats/<md5 of the folder>/<id>/`: chats of the interactive CLI (and of
//!   `agent -p`), with a `meta.json` only since recent versions. Cursor also
//!   saves sub-agents there.
//! - `acp-sessions/<id>/`: sessions of `agent acp`, whose `meta.json` names
//!   the folder. `session/load` opens these only (see `resume.rs`).

use std::ffi::OsString;
use std::path::{Component, Path, PathBuf};

use md5::{Digest, Md5};
use serde_json::Value;

pub const STORE_FILE: &str = "store.db";
pub const META_FILE: &str = "meta.json";

/// Cursor's configuration folder.
#[derive(Debug, Clone)]
pub struct CursorHome(PathBuf);

impl CursorHome {
    /// Same lookup as the CLI, on macOS and Linux alike: `CURSOR_CONFIG_DIR`,
    /// `$XDG_CONFIG_HOME/cursor`, then `~/.cursor`.
    pub fn from_env() -> Option<Self> {
        Self::resolve(|name| std::env::var_os(name))
    }

    fn resolve(variable: impl Fn(&str) -> Option<OsString>) -> Option<Self> {
        let folder = |name| {
            variable(name)
                .filter(|value| !value.to_string_lossy().trim().is_empty())
                .map(PathBuf::from)
        };
        folder("CURSOR_CONFIG_DIR")
            .or_else(|| folder("XDG_CONFIG_HOME").map(|config| config.join("cursor")))
            .or_else(|| folder("HOME").map(|home| home.join(".cursor")))
            .map(Self)
    }

    #[cfg(test)]
    pub fn at(path: impl Into<PathBuf>) -> Self {
        Self(path.into())
    }

    pub fn acp_sessions(&self) -> PathBuf {
        self.0.join("acp-sessions")
    }

    pub fn all_chats(&self) -> PathBuf {
        self.0.join("chats")
    }

    /// The folder of the chats that ran in `directory`, as Cursor spells it.
    pub fn chats_of(&self, directory: &Path) -> PathBuf {
        let digest = Md5::digest(directory.as_os_str().as_encoded_bytes());
        self.all_chats().join(hex(&digest))
    }
}

/// The paths Cursor may have recorded for `directory`: as given, and resolved
/// (a process started in a linked folder sees the resolved one).
pub fn spellings(directory: &Path) -> Vec<PathBuf> {
    let given: PathBuf = directory.components().collect();
    match directory.canonicalize() {
        Ok(resolved) if resolved != given => vec![given, resolved],
        _ => vec![given],
    }
}

/// Ids come from the host and name a folder: a single plain component only.
pub fn is_plain_id(id: &str) -> bool {
    let mut components = Path::new(id).components();
    matches!(components.next(), Some(Component::Normal(name)) if name == id)
        && components.next().is_none()
}

/// The folders under `parent` that hold a store, by id. A missing `parent`
/// holds none: Cursor creates it with its first conversation.
pub fn stores_in(parent: &Path) -> std::io::Result<Vec<(String, PathBuf)>> {
    let entries = match std::fs::read_dir(parent) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error),
    };
    let mut stores = Vec::new();
    for entry in entries {
        let entry = entry?;
        let folder = entry.path();
        if let Ok(id) = entry.file_name().into_string() {
            if folder.join(STORE_FILE).is_file() {
                stores.push((id, folder));
            }
        }
    }
    stores.sort();
    Ok(stores)
}

/// What a conversation's `meta.json` records. All of it is optional: older
/// versions wrote no such file for chats, and Cursor itself ignores a broken one.
#[derive(Debug, Default)]
pub struct Sidecar {
    pub cwd: Option<PathBuf>,
    pub title: Option<String>,
    pub updated_at_ms: Option<u64>,
}

impl Sidecar {
    pub fn read(folder: &Path) -> Self {
        let Some(meta) = std::fs::read(folder.join(META_FILE))
            .ok()
            .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        else {
            return Self::default();
        };
        let text = |key: &str| {
            meta.get(key)
                .and_then(Value::as_str)
                .filter(|text| !text.trim().is_empty())
        };
        Self {
            cwd: text("cwd").map(PathBuf::from),
            title: text("title").map(ToOwned::to_owned),
            updated_at_ms: meta.get("updatedAtMs").and_then(Value::as_u64),
        }
    }

    /// Whether the recorded folder is the one `spellings` names.
    pub fn ran_in(&self, spellings: &[PathBuf]) -> bool {
        let Some(cwd) = self.cwd.as_ref() else {
            return false;
        };
        spellings.contains(cwd)
            || cwd
                .canonicalize()
                .is_ok_and(|resolved| spellings.contains(&resolved))
    }
}

pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

#[cfg(test)]
mod tests {
    use super::{is_plain_id, spellings, stores_in, CursorHome, Sidecar};
    use std::path::{Path, PathBuf};

    fn resolved(variables: &[(&str, &str)]) -> Option<PathBuf> {
        CursorHome::resolve(|name| {
            variables
                .iter()
                .find(|(key, _)| *key == name)
                .map(|(_, value)| value.into())
        })
        .map(|home| home.0)
    }

    #[test]
    fn follows_the_cli_lookup_order() {
        let all = [
            ("CURSOR_CONFIG_DIR", "/custom"),
            ("XDG_CONFIG_HOME", "/xdg"),
            ("HOME", "/home/me"),
        ];
        assert_eq!(resolved(&all), Some("/custom".into()));
        assert_eq!(resolved(&all[1..]), Some("/xdg/cursor".into()));
        assert_eq!(resolved(&all[2..]), Some("/home/me/.cursor".into()));
        assert_eq!(
            resolved(&[("CURSOR_CONFIG_DIR", " "), ("HOME", "/home/me")]),
            Some("/home/me/.cursor".into())
        );
        assert_eq!(resolved(&[]), None);
    }

    #[test]
    fn hashes_the_folder_like_cursor() {
        assert_eq!(
            CursorHome::at("/c").chats_of(Path::new("/repo")),
            Path::new("/c/chats/6530f9eb448d96e7552a3c3a29b6cd2b")
        );
    }

    #[test]
    fn accepts_only_ids_that_name_one_folder() {
        assert!(is_plain_id("16a57e37-784d-4af6-bff3-6ccacedd57db"));
        for id in ["", ".", "..", "../x", "a/b", "/a", "a/"] {
            assert!(!is_plain_id(id), "{id:?}");
        }
    }

    #[test]
    fn matches_a_folder_through_links() {
        let root = tempfile::tempdir().unwrap();
        let root = root.path().canonicalize().unwrap();
        let (real, link) = (root.join("real"), root.join("link"));
        std::fs::create_dir(&real).unwrap();
        std::os::unix::fs::symlink(&real, &link).unwrap();
        assert_eq!(spellings(&link), [link.clone(), real.clone()]);
        assert_eq!(spellings(&root.join("gone/")), [root.join("gone")]);

        let recorded = |cwd: &Path| Sidecar {
            cwd: Some(cwd.to_path_buf()),
            ..Sidecar::default()
        };
        assert!(recorded(&link).ran_in(&spellings(&real)));
        assert!(recorded(&real).ran_in(&spellings(&link)));
        assert!(!recorded(&root).ran_in(&spellings(&real)));
        assert!(!Sidecar::default().ran_in(&spellings(&real)));
    }

    #[test]
    fn a_folder_cursor_never_created_holds_nothing() {
        let root = tempfile::tempdir().unwrap();
        assert!(stores_in(&root.path().join("chats")).unwrap().is_empty());
        std::fs::create_dir_all(root.path().join("chats/no-store")).unwrap();
        assert!(stores_in(&root.path().join("chats")).unwrap().is_empty());
    }
}
