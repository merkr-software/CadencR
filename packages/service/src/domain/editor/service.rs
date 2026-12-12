use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};

use crate::error::AppError;
use crate::shared::ignore_watch::GitIgnoreRules;

// Content search and file/directory search live in their own modules to keep
// this file focused on path validation and gitignore helpers.
#[cfg(test)]
pub use super::content_search::content_search;
pub use super::content_search::content_search_cancellable;
pub use super::file_search::{fuzzy_search_files, recent_files};

/// Validate that `relative_path` joined under `project_root` (already
/// canonical) stays within the project directory. Returns the canonical
/// absolute path.
pub fn validate_path(project_root: &Path, relative_path: &str) -> Result<PathBuf, AppError> {
    let target = project_root.join(relative_path);
    let canonical = std::fs::canonicalize(&target).map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            AppError::NotFound(format!("Path not found: {}", target.display()))
        } else {
            AppError::BadRequest(format!("Cannot access path: {e}"))
        }
    })?;

    if !canonical.starts_with(project_root) {
        return Err(AppError::BadRequest(
            "Path is outside the project directory".to_string(),
        ));
    }

    Ok(canonical)
}

/// Validate path for writing — the file may not exist yet, so we canonicalize
/// the parent directory instead. `project_root` must already be canonical.
pub fn validate_path_for_write(
    project_root: &Path,
    relative_path: &str,
) -> Result<PathBuf, AppError> {
    let target = project_root.join(relative_path);

    if matches!(relative_path, "" | ".")
        || relative_path.ends_with('/')
        || relative_path.ends_with("/.")
        || relative_path.contains('\0')
        || Path::new(relative_path)
            .components()
            .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return Err(AppError::BadRequest("Invalid file path".into()));
    }
    let parent = target
        .parent()
        .ok_or_else(|| AppError::BadRequest("Invalid file path".to_string()))?;

    let canonical_parent = std::fs::canonicalize(parent).map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            AppError::NotFound(format!("Parent directory not found: {}", parent.display()))
        } else {
            AppError::BadRequest(format!("Cannot access path: {e}"))
        }
    })?;

    if !canonical_parent.is_dir() {
        return Err(AppError::BadRequest("Parent is not a directory".into()));
    }
    if !canonical_parent.starts_with(project_root) {
        return Err(AppError::BadRequest(
            "Path is outside the project directory".to_string(),
        ));
    }

    let file_name = target
        .file_name()
        .ok_or_else(|| AppError::BadRequest("Invalid file name".to_string()))?;

    Ok(canonical_parent.join(file_name))
}

/// Sniff and decode from the same bounded descriptor, even if a watcher
/// replaces the path during the read.
pub(super) fn read_text(path: &Path) -> Result<String, AppError> {
    use std::io::Read;
    let failure = |error: std::io::Error| match error.kind() {
        std::io::ErrorKind::NotFound => AppError::NotFound("File not found".into()),
        _ => AppError::BadRequest(format!("Cannot read file: {error}")),
    };
    let (file, _) =
        cadencr_plugin_core::open_regular_bounded(path, super::save::MAX_BYTES).map_err(failure)?;
    let mut reader = file.take(super::save::MAX_BYTES + 1);
    let mut bytes = Vec::new();
    reader
        .by_ref()
        .take(8192)
        .read_to_end(&mut bytes)
        .map_err(failure)?;
    if bytes.contains(&0) {
        return Err(AppError::BadRequest("Binary files cannot be opened".into()));
    }
    reader.read_to_end(&mut bytes).map_err(failure)?;
    if reader.limit() == 0 {
        return Err(AppError::BadRequest("File exceeds 100MB size limit".into()));
    }
    String::from_utf8(bytes).map_err(|_| AppError::BadRequest("File is not valid UTF-8".into()))
}

/// Git's ignore rules for an editor root, shared by the file tree and the
/// file watcher so both judge a path the same way, and the same way as the
/// watch's directory walks: nested `.gitignore` files, `info/exclude` and the
/// global excludes file, as Git applies them.
pub fn ignore_rules(project_path: &Path) -> Arc<GitIgnoreRules> {
    if let Some(rules) = lock_ignore_rules().get(project_path) {
        return rules.clone();
    }
    // Reads the git config and the global excludes file: not under the lock
    // every root's tree requests and watchers take.
    let fresh = Arc::new(GitIgnoreRules::new());
    lock_ignore_rules()
        .entry(project_path.to_path_buf())
        .or_insert(fresh)
        .clone()
}

/// A `.gitignore` under `project_path` changed: its directory's rules are
/// read again on next use. No walk of the tree.
pub fn ignore_file_changed(project_path: &Path, path: &Path) {
    ignore_rules(project_path).rules_file_changed(path);
}

/// Forget the rules read for `project_path` (its watcher stopped).
pub fn clear_ignore_rules(project_path: &Path) {
    lock_ignore_rules().remove(project_path);
}

fn lock_ignore_rules() -> MutexGuard<'static, HashMap<PathBuf, Arc<GitIgnoreRules>>> {
    static CACHE: OnceLock<Mutex<HashMap<PathBuf, Arc<GitIgnoreRules>>>> = OnceLock::new();
    CACHE
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn read_preserves_exact_bytes_and_rejects_binary_invalid_or_non_file_inputs() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("input");
        let text = "é\r\n".repeat(3000);
        std::fs::write(&path, text.as_bytes()).unwrap();
        assert_eq!(read_text(&path).unwrap(), text);
        for bytes in [b"abc\0".as_slice(), &[255]] {
            std::fs::write(&path, bytes).unwrap();
            assert!(read_text(&path).is_err());
        }
        assert!(read_text(temp.path()).is_err());
    }

    #[test]
    fn writes_require_a_file_name_and_an_existing_in_project_directory() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        std::fs::write(root.join("file"), b"content").unwrap();
        for path in [
            "",
            ".",
            "..",
            "file/.",
            "file/",
            "file/nested",
            "../file",
            "missing/new",
            "foo/../file",
            "file\0",
        ] {
            assert!(validate_path_for_write(&root, path).is_err(), "{path:?}");
        }
        let absolute = root.join("file");
        assert_eq!(
            validate_path_for_write(&root, absolute.to_str().unwrap()).unwrap(),
            absolute
        );
        assert_eq!(
            validate_path_for_write(&root, "./new").unwrap(),
            root.join("new")
        );
        let outside = tempfile::tempdir().unwrap();
        assert!(
            validate_path_for_write(&root, outside.path().join("file").to_str().unwrap()).is_err()
        );
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(outside.path(), root.join("escape")).unwrap();
            assert!(validate_path_for_write(&root, "escape/file").is_err());
        }
    }

    #[test]
    fn nothing_is_ignored_without_a_repository() {
        let tmp = tempfile::tempdir().unwrap();
        let root = std::fs::canonicalize(tmp.path()).unwrap();
        std::fs::write(root.join(".gitignore"), "node_modules/\n").unwrap();
        let rules = ignore_rules(&root);
        assert!(!rules.is_ignored(&root.join("node_modules"), true));
    }

    /// A nested `.gitignore` anchors its patterns to its own directory: the
    /// former single matcher rooted every file at the project root.
    #[test]
    fn nested_rules_apply_relative_to_their_directory_after_root_rules() {
        let tmp = tempfile::tempdir().unwrap();
        let root = std::fs::canonicalize(tmp.path()).unwrap();
        std::fs::create_dir_all(root.join(".git")).unwrap();
        std::fs::create_dir_all(root.join("packages/app")).unwrap();
        std::fs::write(root.join(".gitignore"), "*.log\n").unwrap();
        std::fs::write(root.join("packages/app/.gitignore"), "!keep.log\n/dist\n").unwrap();

        let rules = ignore_rules(&root);
        assert!(!rules.is_ignored(&root.join("packages/app/keep.log"), false));
        assert!(rules.is_ignored(&root.join("packages/app/drop.log"), false));
        assert!(rules.is_ignored(&root.join("packages/app/dist"), true));
        assert!(!rules.is_ignored(&root.join("dist"), true));
        clear_ignore_rules(&root);
    }

    #[test]
    fn a_changed_gitignore_is_seen_through_the_shared_rules() {
        let tmp = tempfile::tempdir().unwrap();
        let root = std::fs::canonicalize(tmp.path()).unwrap();
        std::fs::create_dir_all(root.join(".git")).unwrap();
        assert!(!ignore_rules(&root).is_ignored(&root.join("out"), true));
        std::fs::write(root.join(".gitignore"), "out/\n").unwrap();
        ignore_file_changed(&root, &root.join(".gitignore"));
        assert!(ignore_rules(&root).is_ignored(&root.join("out"), true));
        clear_ignore_rules(&root);
    }
}
