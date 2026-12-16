//! Filesystem probing, symlink diagnostics, fallback path remapping, and
//! read-only checks backing [`super`].

use std::io::ErrorKind;
use std::path::{Component, Path, PathBuf};

use axum::http::StatusCode;

use super::super::save;
use crate::domain::projects::service::EditorRoots;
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
pub(super) fn resolve_write_target(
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

pub(super) enum CanonicalProbe {
    Found(PathBuf),
    BrokenSymlink {
        path: PathBuf,
        target: Option<PathBuf>,
    },
    Missing,
}

pub(super) fn normalize_relative_tree_dir(dir_path: &str) -> Result<PathBuf, AppError> {
    if dir_path.is_empty() || dir_path == "." {
        return Ok(PathBuf::new());
    }
    let path = Path::new(dir_path);
    if path.is_absolute() {
        return Err(AppError::BadRequest(
            "Directory path must be relative to the project root".into(),
        ));
    }
    let mut clean = PathBuf::new();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::Normal(part) => clean.push(part),
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(AppError::BadRequest("Invalid directory path".into()));
            }
        }
    }
    Ok(clean)
}

pub(super) fn probe_canonical(path: &Path) -> Result<CanonicalProbe, AppError> {
    match std::fs::canonicalize(path) {
        Ok(canonical) => Ok(CanonicalProbe::Found(canonical)),
        Err(e) if e.kind() == ErrorKind::NotFound => {
            if let Some((link_path, target)) = find_broken_symlink(path) {
                Ok(CanonicalProbe::BrokenSymlink {
                    path: link_path,
                    target,
                })
            } else {
                Ok(CanonicalProbe::Missing)
            }
        }
        Err(e) => Err(AppError::BadRequest(format!("Cannot access path: {e}"))),
    }
}

pub(super) fn broken_symlink_app_error(
    path: &Path,
    target: Option<&Path>,
    status: StatusCode,
) -> AppError {
    let detail = match target {
        Some(target) => format!(
            "Broken symbolic link: {} -> {}",
            path.display(),
            target.display()
        ),
        None => format!("Broken symbolic link: {}", path.display()),
    };
    AppError::coded(status, "EDITOR_BROKEN_SYMLINK", detail).with_public_details(
        serde_json::json!({
            "resolved_path": path.to_string_lossy(),
        }),
    )
}

pub(super) fn fallback_candidates(
    roots: &EditorRoots,
    expanded: &Path,
    worktrees_root: Option<&Path>,
) -> Result<Option<PathBuf>, AppError> {
    // 1. Worktree -> main repository fallback for relative paths missing in the
    //    worktree (e.g. gitignored `local_only/notes.md`).
    if !expanded.is_absolute() && !has_parent_dir(expanded) {
        if let Some(canonical) = try_in_roots(roots, expanded, false)? {
            return Ok(Some(canonical));
        }
    }

    if !expanded.is_absolute() {
        return Ok(None);
    }

    // 2. Deleted Cadencr worktree remap: an archived conversation citing
    //    `<worktrees>/<project>/<deleted-wt>/<rel>` resolves `<rel>` against
    //    the active editor root (or main repo).
    if let Some(rel) = strip_deleted_worktree_prefix(expanded, &roots.project_name, worktrees_root)
    {
        if let Some(canonical) = try_in_roots(roots, &rel, true)? {
            return Ok(Some(canonical));
        }
    }

    // 3. Leading-slash repo-relative path (e.g. `/packages/desktop/src/App.tsx`).
    if let Ok(stripped) = expanded.strip_prefix("/") {
        if !stripped.as_os_str().is_empty() && !has_parent_dir(stripped) {
            if let Some(canonical) = try_in_roots(roots, stripped, true)? {
                return Ok(Some(canonical));
            }
        }
    }

    Ok(None)
}

fn try_in_roots(
    roots: &EditorRoots,
    rel: &Path,
    try_editor_root: bool,
) -> Result<Option<PathBuf>, AppError> {
    if try_editor_root {
        if let Some(canonical) = try_canonicalize(&roots.editor_root.join(rel))? {
            return Ok(Some(canonical));
        }
    }
    if roots.editor_root != roots.project_root {
        if let Some(canonical) = try_canonicalize(&roots.project_root.join(rel))? {
            return Ok(Some(canonical));
        }
    }
    Ok(None)
}

fn strip_deleted_worktree_prefix(
    path: &Path,
    project_name: &str,
    worktrees_root: Option<&Path>,
) -> Option<PathBuf> {
    if project_name.is_empty() || !path.components().any(|c| c.as_os_str() == project_name) {
        return None;
    }
    let wt_root = worktrees_root?;
    if let Some(remainder) = strip_under_worktrees_root(path, wt_root, project_name) {
        return Some(remainder);
    }
    if let Ok(canon) = std::fs::canonicalize(wt_root) {
        if canon != wt_root {
            return strip_under_worktrees_root(path, &canon, project_name);
        }
    }
    None
}

fn strip_under_worktrees_root(path: &Path, root: &Path, project_name: &str) -> Option<PathBuf> {
    let after_project = path.strip_prefix(root.join(project_name)).ok()?;
    let mut components = after_project.components();
    let Some(Component::Normal(_worktree_name)) = components.next() else {
        return None;
    };
    let remainder: PathBuf = components.collect();
    if !remainder.as_os_str().is_empty() && !has_parent_dir(&remainder) {
        Some(remainder)
    } else {
        None
    }
}

pub(super) fn expand_tilde(requested: &str, home_dir: Option<&Path>) -> PathBuf {
    if let Some(home) = home_dir {
        if requested == "~" {
            return home.to_path_buf();
        }
        if let Some(rest) = requested.strip_prefix("~/") {
            return home.join(rest);
        }
    }
    PathBuf::from(requested)
}

pub(super) fn has_parent_dir(path: &Path) -> bool {
    path.components().any(|c| matches!(c, Component::ParentDir))
}

fn try_canonicalize(path: &Path) -> Result<Option<PathBuf>, AppError> {
    match std::fs::canonicalize(path) {
        Ok(canonical) => Ok(Some(canonical)),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Err(e) => Err(AppError::BadRequest(format!("Cannot access path: {e}"))),
    }
}

fn find_broken_symlink(path: &Path) -> Option<(PathBuf, Option<PathBuf>)> {
    // Walk from `path` upward while entries are missing so both a dangling file
    // symlink (`broken_link`) and a path through a dangling folder symlink
    // (`broken_dir/notes.md`) produce a clear symlink diagnostic.
    let mut cursor = Some(path);
    while let Some(current) = cursor {
        match std::fs::symlink_metadata(current) {
            Ok(meta) if meta.file_type().is_symlink() => {
                // Verify the symlink itself is actually broken (dangling target).
                if std::fs::metadata(current).is_err() {
                    let target = std::fs::read_link(current).ok();
                    return Some((current.to_path_buf(), target));
                }
                return None;
            }
            Ok(_) => return None,
            Err(e) if e.kind() == ErrorKind::NotFound => cursor = current.parent(),
            Err(_) => return None,
        }
    }
    None
}

pub(super) fn probe_path_access(canonical: &Path) -> (bool, bool) {
    let Ok(meta) = std::fs::metadata(canonical) else {
        return (false, true);
    };
    let is_dir = meta.is_dir();
    if is_dir || !save::is_writable_in_place_metadata(&meta) {
        return (is_dir, true);
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        // Match `save/unix.rs` + `save/permissions.rs`: both the target file and
        // its parent directory (for staging + rename) must be writable, and the
        // current effective UID must match owner so atomic replace can preserve it.
        if rustix::fs::access(canonical, rustix::fs::Access::WRITE_OK).is_err() {
            return (false, true);
        }
        if canonical
            .parent()
            .is_none_or(|parent| rustix::fs::access(parent, rustix::fs::Access::WRITE_OK).is_err())
        {
            return (false, true);
        }
        // SAFETY: POSIX `geteuid()` takes no arguments and cannot fail.
        if meta.uid() != unsafe { libc::geteuid() } {
            return (false, true);
        }
    }
    (false, false)
}
