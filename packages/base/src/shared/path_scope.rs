//! Paths a client names inside a folder it was given.

use std::io::ErrorKind;
use std::path::{Component, Path, PathBuf};

use crate::error::AppError;

/// Validate that `relative_path` joined under `project_root` (already
/// canonical) stays within the project directory. Returns the canonical
/// absolute path.
pub fn validate_path(project_root: &Path, relative_path: &str) -> Result<PathBuf, AppError> {
    let target = project_root.join(relative_path);
    let canonical = std::fs::canonicalize(&target).map_err(|e| {
        if e.kind() == ErrorKind::NotFound {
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
    if is_invalid_write_path(relative_path) {
        return Err(AppError::BadRequest("Invalid file path".into()));
    }
    let target = project_root.join(relative_path);
    resolve_write_target(project_root, &target, true)
}

fn is_invalid_write_path(path: &str) -> bool {
    matches!(path, "" | ".")
        || path.ends_with('/')
        || path.ends_with("/.")
        || path.contains('\0')
        || has_parent_dir(Path::new(path))
}

/// Canonicalize `target`'s parent directory for creating/writing a file,
/// optionally confining it inside `project_root`.
pub fn resolve_write_target(
    project_root: &Path,
    target: &Path,
    confine_to_root: bool,
) -> Result<PathBuf, AppError> {
    let parent = target
        .parent()
        .ok_or_else(|| AppError::BadRequest("Invalid file path".to_string()))?;

    let canonical_parent = std::fs::canonicalize(parent).map_err(|e| {
        if e.kind() == ErrorKind::NotFound {
            AppError::NotFound(format!("Parent directory not found: {}", parent.display()))
        } else {
            AppError::BadRequest(format!("Cannot access path: {e}"))
        }
    })?;

    if !canonical_parent.is_dir() {
        return Err(AppError::BadRequest("Parent is not a directory".into()));
    }
    if confine_to_root && !canonical_parent.starts_with(project_root) {
        return Err(AppError::BadRequest(
            "Path is outside the project directory".to_string(),
        ));
    }

    let file_name = target
        .file_name()
        .ok_or_else(|| AppError::BadRequest("Invalid file name".to_string()))?;

    Ok(canonical_parent.join(file_name))
}

pub fn has_parent_dir(path: &Path) -> bool {
    path.components().any(|c| matches!(c, Component::ParentDir))
}
