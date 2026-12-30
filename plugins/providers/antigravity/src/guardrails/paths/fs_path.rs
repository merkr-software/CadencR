//! Lexical normalization, single-pass symlink-aware physical resolution, and
//! platform-aware path comparison helpers (leaf module with std-only deps).

use std::collections::VecDeque;
use std::ffi::OsString;
use std::fs;
use std::io;
use std::path::{Component, Path, PathBuf};

const MAX_SYMLINK_HOPS: usize = 32;

/// Normalize `.` and `..` components lexically without touching the filesystem.
pub(crate) fn lexical_normalize(path: &Path) -> PathBuf {
    let is_abs = path.is_absolute();
    let mut out = PathBuf::new();
    for comp in path.components() {
        match comp {
            Component::CurDir => {}
            Component::ParentDir => {
                if matches!(out.components().next_back(), Some(Component::Normal(_))) {
                    out.pop();
                } else if !is_abs {
                    out.push(Component::ParentDir);
                }
            }
            other => out.push(other.as_os_str()),
        }
    }
    if out.as_os_str().is_empty() {
        if is_abs {
            PathBuf::from("/")
        } else {
            PathBuf::from(".")
        }
    } else {
        out
    }
}

enum QueueEntry {
    Parent,
    Normal(OsString),
}

/// Resolve an absolute path (potentially containing `..` after symlink
/// components) in a single POSIX-order walk, returning `(follow, nofollow)`.
///
/// Symlinks are resolved *before* collapsing following `..` components so
/// `workspace/link/..` resolves relative to `link`'s real target rather than
/// cancelling lexically back into `workspace`.
///
/// When `follow_on_delete` is true (e.g., trailing `/` or glob), `nofollow`
/// matches `follow`. Returns `None` on symlink loops or unreadable symlinks/
/// permission errors on traversal.
pub(crate) fn resolve_physical_paths(
    abs_path: &Path,
    follow_on_delete: bool,
) -> (Option<PathBuf>, Option<PathBuf>) {
    if !abs_path.is_absolute() {
        return (None, None);
    }
    // Fast path: if the path has no `..` components, try a single lstat +
    // canonicalize before falling back to component-by-component traversal.
    if !has_parent_dir(abs_path) {
        if let Some(pair) = fast_resolve_no_parent(abs_path, follow_on_delete) {
            return pair;
        }
    }
    walk_physical_paths(abs_path, follow_on_delete)
}

/// Single-target physical resolution (always follows final symlink).
pub(crate) fn resolve_physical_path(abs_path: &Path) -> Option<PathBuf> {
    resolve_physical_paths(abs_path, true).0
}

fn has_parent_dir(path: &Path) -> bool {
    path.components().any(|c| matches!(c, Component::ParentDir))
}

fn fast_resolve_no_parent(
    abs_path: &Path,
    follow_on_delete: bool,
) -> Option<(Option<PathBuf>, Option<PathBuf>)> {
    match fs::symlink_metadata(abs_path) {
        Ok(meta) if !meta.file_type().is_symlink() => {
            let canon = fs::canonicalize(abs_path).ok()?;
            Some((Some(canon.clone()), Some(canon)))
        }
        Ok(_) => None, // Final component is a symlink: use component walker.
        Err(err) if err.kind() == io::ErrorKind::NotFound => {
            let parent = abs_path.parent()?;
            let name = abs_path.file_name()?;
            let canon_parent = fs::canonicalize(parent).ok()?;
            let resolved = canon_parent.join(name);
            let _ = follow_on_delete;
            Some((Some(resolved.clone()), Some(resolved)))
        }
        Err(_) => None,
    }
}

fn walk_physical_paths(
    abs_path: &Path,
    follow_on_delete: bool,
) -> (Option<PathBuf>, Option<PathBuf>) {
    let mut queue = VecDeque::new();
    push_path_components(&mut queue, abs_path, false);

    let mut resolved = PathBuf::from("/");
    let mut nofollow: Option<PathBuf> = None;
    let mut hops = 0usize;
    while let Some(entry) = queue.pop_front() {
        match entry {
            QueueEntry::Parent => {
                resolved.pop();
            }
            QueueEntry::Normal(name) => {
                let is_final = queue.is_empty();
                resolved.push(&name);
                match fs::symlink_metadata(&resolved) {
                    Ok(meta) if meta.file_type().is_symlink() => {
                        if is_final && !follow_on_delete && nofollow.is_none() {
                            nofollow = Some(resolved.clone());
                        }
                        hops += 1;
                        if hops > MAX_SYMLINK_HOPS {
                            return (None, nofollow);
                        }
                        let Ok(target) = fs::read_link(&resolved) else {
                            return (None, nofollow);
                        };
                        if target.is_absolute() {
                            resolved = PathBuf::from("/");
                        } else {
                            resolved.pop();
                        }
                        push_path_components(&mut queue, &target, true);
                    }
                    Ok(_) => {}
                    Err(err)
                        if matches!(
                            err.kind(),
                            io::ErrorKind::NotFound | io::ErrorKind::NotADirectory
                        ) =>
                    {
                        drain_remaining(&mut resolved, queue);
                        break;
                    }
                    Err(_) => {
                        // Fail closed on unexpected traversal errors (e.g. EACCES),
                        // while lexical checks on the caller's target still apply.
                        return (None, nofollow);
                    }
                }
            }
        }
    }
    let nf = if follow_on_delete {
        Some(resolved.clone())
    } else {
        Some(nofollow.unwrap_or_else(|| resolved.clone()))
    };
    (Some(resolved), nf)
}

fn push_path_components(queue: &mut VecDeque<QueueEntry>, path: &Path, front: bool) {
    let entries = path.components().filter_map(|comp| match comp {
        Component::RootDir | Component::Prefix(_) | Component::CurDir => None,
        Component::ParentDir => Some(QueueEntry::Parent),
        Component::Normal(name) => Some(QueueEntry::Normal(name.to_os_string())),
    });
    if front {
        for entry in entries.rev() {
            queue.push_front(entry);
        }
    } else {
        queue.extend(entries);
    }
}

fn drain_remaining(resolved: &mut PathBuf, queue: VecDeque<QueueEntry>) {
    for entry in queue {
        match entry {
            QueueEntry::Parent => {
                resolved.pop();
            }
            QueueEntry::Normal(name) => resolved.push(name),
        }
    }
}

/// Platform-aware path prefix check (case-insensitive on macOS APFS).
pub(crate) fn path_starts_with(path: &Path, base: &Path) -> bool {
    #[cfg(target_os = "macos")]
    {
        let mut p_it = path.components();
        for b_comp in base.components() {
            let Some(p_comp) = p_it.next() else {
                return false;
            };
            if !components_eq_ci(p_comp, b_comp) {
                return false;
            }
        }
        true
    }
    #[cfg(not(target_os = "macos"))]
    {
        path.starts_with(base)
    }
}

/// Platform-aware path equality (case-insensitive on macOS APFS).
pub(crate) fn path_eq(a: &Path, b: &Path) -> bool {
    #[cfg(target_os = "macos")]
    {
        path_starts_with(a, b) && path_starts_with(b, a)
    }
    #[cfg(not(target_os = "macos"))]
    {
        a == b
    }
}

/// Strip `base` from `path` (case-insensitive on macOS APFS), returning the
/// remaining relative components when `path` is equal to or under `base`.
pub(crate) fn strip_path_prefix(path: &Path, base: &Path) -> Option<PathBuf> {
    if !path_starts_with(path, base) {
        return None;
    }
    let skip = base.components().count();
    let mut rel = PathBuf::new();
    for comp in path.components().skip(skip) {
        rel.push(comp.as_os_str());
    }
    Some(rel)
}

#[cfg(target_os = "macos")]
fn components_eq_ci(a: Component<'_>, b: Component<'_>) -> bool {
    match (a.as_os_str().to_str(), b.as_os_str().to_str()) {
        (Some(sa), Some(sb)) => sa.eq_ignore_ascii_case(sb),
        _ => a == b,
    }
}
