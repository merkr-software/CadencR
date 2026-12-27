use std::path::Path;

use crate::error::AppError;

// Content search and file/directory search live in their own modules to keep
// this file focused on classifying entries and reading text.
#[cfg(test)]
pub(super) use super::content_search::content_search;
pub(super) use super::content_search::content_search_cancellable;
pub(super) use super::file_search::{fuzzy_search_files, recent_files};
pub(super) use super::path_resolve::{validate_path, validate_path_for_write};

/// Classify a directory entry as `(is_dir, is_symlink)` while following
/// symlinks to determine whether a symlink points to a directory (dangling
/// symlinks report `(false, true)` instead of failing the listing).
pub(super) fn classify_entry(file_type: Option<std::fs::FileType>, path: &Path) -> (bool, bool) {
    let is_symlink = file_type.is_some_and(|ft| ft.is_symlink());
    let is_dir = if is_symlink {
        std::fs::metadata(path).map(|m| m.is_dir()).unwrap_or(false)
    } else {
        file_type.is_some_and(|ft| ft.is_dir())
    };
    (is_dir, is_symlink)
}

fn non_text_file_error(display_path: &str, code: &'static str, message: &str) -> AppError {
    AppError::coded(axum::http::StatusCode::BAD_REQUEST, code, message).with_public_details(
        serde_json::json!({
            "resolved_path": display_path,
        }),
    )
}

/// Sniff and decode from the same bounded descriptor, even if a watcher
/// replaces the path during the read.
pub(super) fn read_text(path: &Path, display_path: &str) -> Result<String, AppError> {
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
        return Err(non_text_file_error(
            display_path,
            "EDITOR_BINARY_FILE",
            "Binary files cannot be opened",
        ));
    }
    reader.read_to_end(&mut bytes).map_err(failure)?;
    if reader.limit() == 0 {
        return Err(AppError::BadRequest("File exceeds 100MB size limit".into()));
    }
    String::from_utf8(bytes).map_err(|_| {
        non_text_file_error(
            display_path,
            "EDITOR_NON_UTF8_FILE",
            "File is not valid UTF-8",
        )
    })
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
        assert_eq!(read_text(&path, "input").unwrap(), text);
        for bytes in [b"abc\0".as_slice(), &[255]] {
            std::fs::write(&path, bytes).unwrap();
            assert!(read_text(&path, "input").is_err());
        }
        assert!(read_text(temp.path(), ".").is_err());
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
}
