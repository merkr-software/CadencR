//! Editor path resolution across workspace files, symlinks, main-repository
//! fallbacks, deleted Cadencr worktrees, and arbitrary files on disk.
//!
//! Two access scopes stay sharply separated:
//! - [`PathAccessScope::PluginConfined`] — custom-tab plugins holding
//!   `files:read` stay strictly inside `roots.editor_root` (no outside paths,
//!   no symlink escapes, no `..` traversal).
//! - [`PathAccessScope::User`] — the authenticated Cadencr user may inspect
//!   symlinks inside a worktree, files in the main repository, files remapped
//!   from deleted worktrees, and any readable file on disk.

use std::convert::Infallible;
use std::path::{Path, PathBuf};

use axum::extract::FromRequestParts;
use axum::http::request::Parts;
use axum::http::StatusCode;
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

mod fs_helpers;

use self::fs_helpers::{
    broken_symlink_app_error, expand_tilde, fallback_candidates, has_parent_dir,
    normalize_relative_tree_dir, probe_canonical, probe_path_access, resolve_write_target,
    CanonicalProbe,
};
pub use self::fs_helpers::{validate_path, validate_path_for_write};
use crate::domain::projects::service::EditorRoots;
use crate::error::AppError;
use crate::shared::worktree_paths;

/// Whether a request comes from the authenticated Cadencr user or a sandboxed
/// custom-tab plugin (`x-cadencr-plugin-token`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PathAccessScope {
    User,
    PluginConfined,
}

impl<S: Send + Sync> FromRequestParts<S> for PathAccessScope {
    type Rejection = Infallible;

    async fn from_request_parts(parts: &mut Parts, _state: &S) -> Result<Self, Self::Rejection> {
        Ok(parts
            .extensions
            .get::<PathAccessScope>()
            .copied()
            .unwrap_or(PathAccessScope::User))
    }
}

/// Where a resolved path lives relative to the feature's active editor root.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum PathOrigin {
    /// Inside the feature's active editor root (worktree or main project).
    Workspace,
    /// Inside the project's main repository (outside the feature's worktree).
    MainRepository,
    /// Outside both the worktree and the project's main repository.
    External,
}

/// Result of resolving an editor path on disk along with access metadata.
#[derive(Debug, Clone)]
pub struct ResolvedEditorPath {
    pub canonical: PathBuf,
    pub is_dir: bool,
    pub origin: PathOrigin,
    pub readonly: bool,
    /// True when the literal requested path did not exist and resolution fell
    /// back to a matching file (main repo, deleted worktree remap, or
    /// repo-relative leading slash).
    pub remapped: bool,
}

/// Result of resolving a directory for `/api/editor/tree`.
#[derive(Debug, Clone)]
pub struct ResolvedTreeDir {
    /// Canonical directory to pass to `std::fs::read_dir`.
    pub canonical: PathBuf,
    /// Logical path relative to `editor_root` (empty for root `"."`). Preserved
    /// so entries inside a symlinked folder keep paths like `local_only/a.md`.
    pub logical_prefix: PathBuf,
}

/// Resolve an existing file or directory to its canonical path without running
/// write-permission probes. Use this for read-only byte streams (images,
/// documents) and Neovim opens that do not need `readonly`/`origin` metadata.
pub fn resolve_canonical_for_read(
    roots: &EditorRoots,
    requested: &str,
    scope: PathAccessScope,
) -> Result<(PathBuf, bool), AppError> {
    resolve_canonical_with_env(roots, requested, scope, None, None)
}

/// Resolve an existing file or directory for reading/previewing/revealing,
/// including `is_dir`, `origin`, `readonly`, and `remapped` metadata.
pub fn resolve_for_read(
    roots: &EditorRoots,
    requested: &str,
    scope: PathAccessScope,
) -> Result<ResolvedEditorPath, AppError> {
    resolve_for_read_with_env(roots, requested, scope, None, None)
}

fn resolve_canonical_with_env(
    roots: &EditorRoots,
    requested: &str,
    scope: PathAccessScope,
    home_override: Option<&Path>,
    worktrees_override: Option<&Path>,
) -> Result<(PathBuf, bool), AppError> {
    if requested.contains('\0') {
        return Err(AppError::BadRequest("Invalid file path".into()));
    }

    if scope == PathAccessScope::PluginConfined {
        let canonical = validate_path(&roots.editor_root, requested)?;
        return Ok((canonical, false));
    }

    let lazy_home = if home_override.is_none() && (requested == "~" || requested.starts_with("~/"))
    {
        dirs::home_dir()
    } else {
        None
    };
    let expanded = expand_tilde(requested, home_override.or(lazy_home.as_deref()));
    let direct_target = if expanded.is_absolute() {
        expanded.clone()
    } else {
        roots.editor_root.join(&expanded)
    };

    match probe_canonical(&direct_target)? {
        CanonicalProbe::Found(canonical) => return Ok((canonical, false)),
        CanonicalProbe::BrokenSymlink { path, target } => {
            return Err(broken_symlink_app_error(
                &path,
                target.as_deref(),
                StatusCode::NOT_FOUND,
            ));
        }
        CanonicalProbe::Missing => {}
    }

    let lazy_wt_root = if worktrees_override.is_none() && expanded.is_absolute() {
        worktree_paths::default_worktrees_root().ok()
    } else {
        None
    };
    if let Some(canonical) = fallback_candidates(
        roots,
        &expanded,
        worktrees_override.or(lazy_wt_root.as_deref()),
    )? {
        return Ok((canonical, true));
    }

    Err(AppError::NotFound(format!(
        "Path not found: {}",
        direct_target.display()
    )))
}

fn resolve_for_read_with_env(
    roots: &EditorRoots,
    requested: &str,
    scope: PathAccessScope,
    home_override: Option<&Path>,
    worktrees_override: Option<&Path>,
) -> Result<ResolvedEditorPath, AppError> {
    let (canonical, remapped) =
        resolve_canonical_with_env(roots, requested, scope, home_override, worktrees_override)?;
    if scope == PathAccessScope::PluginConfined {
        let (is_dir, readonly) = probe_path_access(&canonical);
        return Ok(ResolvedEditorPath {
            canonical,
            is_dir,
            origin: PathOrigin::Workspace,
            readonly,
            remapped: false,
        });
    }
    Ok(build_resolved(roots, canonical, remapped))
}

fn build_resolved(roots: &EditorRoots, canonical: PathBuf, remapped: bool) -> ResolvedEditorPath {
    let origin = if roots.worktree_unavailable {
        if canonical.starts_with(&roots.project_root) {
            PathOrigin::MainRepository
        } else {
            PathOrigin::External
        }
    } else if canonical.starts_with(&roots.editor_root) {
        PathOrigin::Workspace
    } else if canonical.starts_with(&roots.project_root) {
        PathOrigin::MainRepository
    } else {
        PathOrigin::External
    };
    let (is_dir, path_readonly) = probe_path_access(&canonical);
    // When a feature's worktree has been removed, edits cannot save against a
    // missing worktree; open read-only instead of trapping users in unsavable edits.
    let readonly = path_readonly || roots.worktree_unavailable;
    let remapped = remapped || (roots.worktree_unavailable && origin == PathOrigin::MainRepository);
    ResolvedEditorPath {
        canonical,
        is_dir,
        origin,
        readonly,
        remapped,
    }
}

/// Resolve a file path for saving from the editor.
///
/// Existing files (including symlinks inside a worktree and external files)
/// resolve to their canonical target so atomic `O_NOFOLLOW` publication edits
/// the real file in place without replacing symlinks. Missing files validate
/// their parent directory and refuse dangling symlinks or `..` traversal.
/// Plugin-scoped requests stay strictly confined to `roots.editor_root`.
pub fn resolve_for_save(
    roots: &EditorRoots,
    requested: &str,
    scope: PathAccessScope,
) -> Result<PathBuf, AppError> {
    resolve_for_save_with_env(roots, requested, scope, None, None)
}

fn resolve_for_save_with_env(
    roots: &EditorRoots,
    requested: &str,
    scope: PathAccessScope,
    home_override: Option<&Path>,
    worktrees_override: Option<&Path>,
) -> Result<PathBuf, AppError> {
    if scope == PathAccessScope::PluginConfined {
        return validate_path_for_write(&roots.editor_root, requested);
    }
    if matches!(requested, "" | ".")
        || requested.ends_with('/')
        || requested.ends_with("/.")
        || requested.contains('\0')
    {
        return Err(AppError::BadRequest("Invalid file path".into()));
    }

    let lazy_home = if home_override.is_none() && (requested == "~" || requested.starts_with("~/"))
    {
        dirs::home_dir()
    } else {
        None
    };
    let expanded = expand_tilde(requested, home_override.or(lazy_home.as_deref()));
    let direct_target = if expanded.is_absolute() {
        expanded.clone()
    } else {
        roots.editor_root.join(&expanded)
    };

    match probe_canonical(&direct_target)? {
        CanonicalProbe::Found(canonical) => {
            if canonical.is_dir() {
                return Err(AppError::BadRequest(
                    "Cannot save over a directory".to_string(),
                ));
            }
            return Ok(canonical);
        }
        CanonicalProbe::BrokenSymlink { path, target } => {
            return Err(broken_symlink_app_error(
                &path,
                target.as_deref(),
                StatusCode::BAD_REQUEST,
            ));
        }
        CanonicalProbe::Missing => {}
    }

    let lazy_wt_root = if worktrees_override.is_none() && expanded.is_absolute() {
        worktree_paths::default_worktrees_root().ok()
    } else {
        None
    };
    if let Some(canonical) = fallback_candidates(
        roots,
        &expanded,
        worktrees_override.or(lazy_wt_root.as_deref()),
    )? {
        if canonical.is_dir() {
            return Err(AppError::BadRequest(
                "Cannot save over a directory".to_string(),
            ));
        }
        return Ok(canonical);
    }

    if has_parent_dir(&expanded) {
        return Err(AppError::BadRequest("Invalid file path".into()));
    }
    resolve_write_target(&roots.editor_root, &direct_target, false)
}

/// Resolve a directory for `/api/editor/tree`.
///
/// Plugins stay strictly confined inside `editor_root`. Authenticated users may
/// expand symlinked directories inside `editor_root` (such as a worktree
/// symlink `local_only -> /main-repo/local_only`), keeping logical paths under
/// `editor_root` so children open as `local_only/<child>`.
pub fn resolve_tree_dir(
    editor_root: &Path,
    dir_path: &str,
    scope: PathAccessScope,
) -> Result<ResolvedTreeDir, AppError> {
    if dir_path.contains('\0') {
        return Err(AppError::BadRequest("Invalid directory path".into()));
    }
    if scope == PathAccessScope::PluginConfined {
        let canonical = validate_path(editor_root, dir_path)?;
        let logical_prefix = canonical
            .strip_prefix(editor_root)
            .unwrap_or_else(|_| Path::new(""))
            .to_path_buf();
        return Ok(ResolvedTreeDir {
            canonical,
            logical_prefix,
        });
    }

    let logical_prefix = normalize_relative_tree_dir(dir_path)?;
    if logical_prefix.as_os_str().is_empty() {
        return Ok(ResolvedTreeDir {
            canonical: editor_root.to_path_buf(),
            logical_prefix,
        });
    }
    let target = editor_root.join(&logical_prefix);
    let canonical = match probe_canonical(&target)? {
        CanonicalProbe::Found(path) => path,
        CanonicalProbe::BrokenSymlink { path, target } => {
            return Err(broken_symlink_app_error(
                &path,
                target.as_deref(),
                StatusCode::NOT_FOUND,
            ));
        }
        CanonicalProbe::Missing => {
            return Err(AppError::NotFound(format!(
                "Path not found: {}",
                target.display()
            )));
        }
    };
    Ok(ResolvedTreeDir {
        canonical,
        logical_prefix,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::TempDir;

    fn canonical_tempdir() -> TempDir {
        tempfile::tempdir_in(std::env::temp_dir().canonicalize().unwrap()).unwrap()
    }

    fn make_roots(base: &Path) -> (EditorRoots, PathBuf, PathBuf) {
        let project_root = base.join("main-repo");
        let editor_root = base.join("worktrees/my-proj/wt-active");
        fs::create_dir_all(&project_root).unwrap();
        fs::create_dir_all(&editor_root).unwrap();
        let project_root = fs::canonicalize(project_root).unwrap();
        let editor_root = fs::canonicalize(editor_root).unwrap();
        let roots = EditorRoots {
            editor_root: editor_root.clone(),
            project_root: project_root.clone(),
            project_name: "my-proj".into(),
            worktree_unavailable: false,
        };
        (roots, project_root, editor_root)
    }

    #[test]
    fn resolves_workspace_main_repo_and_external_files_for_user() {
        let base = canonical_tempdir();
        let (roots, project_root, editor_root) = make_roots(base.path());

        let wt_file = editor_root.join("src/app.ts");
        fs::create_dir_all(wt_file.parent().unwrap()).unwrap();
        fs::write(&wt_file, "export const x = 1;").unwrap();

        let main_only = project_root.join("local_only/notes.md");
        fs::create_dir_all(main_only.parent().unwrap()).unwrap();
        fs::write(&main_only, "# Notes").unwrap();

        let ext_file = base.path().join("outside/plan.md");
        fs::create_dir_all(ext_file.parent().unwrap()).unwrap();
        fs::write(&ext_file, "# Plan").unwrap();

        let r_ws =
            resolve_for_read_with_env(&roots, "src/app.ts", PathAccessScope::User, None, None)
                .unwrap();
        assert_eq!(r_ws.origin, PathOrigin::Workspace);
        assert!(!r_ws.remapped);
        assert!(!r_ws.readonly);
        assert!(!r_ws.is_dir);

        let r_main_abs = resolve_for_read_with_env(
            &roots,
            main_only.to_str().unwrap(),
            PathAccessScope::User,
            None,
            None,
        )
        .unwrap();
        assert_eq!(r_main_abs.canonical, main_only);
        assert_eq!(r_main_abs.origin, PathOrigin::MainRepository);
        assert!(!r_main_abs.remapped);

        let r_main_rel = resolve_for_read_with_env(
            &roots,
            "local_only/notes.md",
            PathAccessScope::User,
            None,
            None,
        )
        .unwrap();
        assert_eq!(r_main_rel.canonical, main_only);
        assert_eq!(r_main_rel.origin, PathOrigin::MainRepository);
        assert!(r_main_rel.remapped);

        let r_ext = resolve_for_read_with_env(
            &roots,
            ext_file.to_str().unwrap(),
            PathAccessScope::User,
            None,
            None,
        )
        .unwrap();
        assert_eq!(r_ext.canonical, ext_file);
        assert_eq!(r_ext.origin, PathOrigin::External);
        assert!(!r_ext.remapped);

        let r_tilde = resolve_for_read_with_env(
            &roots,
            "~/outside/plan.md",
            PathAccessScope::User,
            Some(base.path()),
            None,
        )
        .unwrap();
        assert_eq!(r_tilde.canonical, ext_file);
        assert_eq!(r_tilde.origin, PathOrigin::External);

        let r_slash =
            resolve_for_read_with_env(&roots, "/src/app.ts", PathAccessScope::User, None, None)
                .unwrap();
        assert_eq!(r_slash.canonical, wt_file);
        assert_eq!(r_slash.origin, PathOrigin::Workspace);
        assert!(r_slash.remapped);
    }

    #[test]
    fn remaps_deleted_worktree_paths_to_active_worktree_or_main_repo() {
        let base = canonical_tempdir();
        let (roots, project_root, editor_root) = make_roots(base.path());
        let wt_root = base.path().join("worktrees");

        let live = editor_root.join("README.md");
        fs::write(&live, "hello").unwrap();
        let main_only = project_root.join("local_only/spec.md");
        fs::create_dir_all(main_only.parent().unwrap()).unwrap();
        fs::write(&main_only, "spec").unwrap();

        let deleted_wt_readme = wt_root.join("my-proj/wt-deleted/README.md");
        let r1 = resolve_for_read_with_env(
            &roots,
            deleted_wt_readme.to_str().unwrap(),
            PathAccessScope::User,
            None,
            Some(&wt_root),
        )
        .unwrap();
        assert_eq!(r1.canonical, live);
        assert_eq!(r1.origin, PathOrigin::Workspace);
        assert!(r1.remapped);

        let deleted_wt_local = wt_root.join("my-proj/wt-deleted/local_only/spec.md");
        let r2 = resolve_for_read_with_env(
            &roots,
            deleted_wt_local.to_str().unwrap(),
            PathAccessScope::User,
            None,
            Some(&wt_root),
        )
        .unwrap();
        assert_eq!(r2.canonical, main_only);
        assert_eq!(r2.origin, PathOrigin::MainRepository);
        assert!(r2.remapped);
    }

    #[test]
    fn unavailable_worktree_opens_read_only_and_remapped() {
        let base = canonical_tempdir();
        let (mut roots, project_root, _) = make_roots(base.path());
        roots.editor_root = project_root.clone();
        roots.worktree_unavailable = true;

        let readme = project_root.join("README.md");
        fs::write(&readme, "hello").unwrap();

        let r = resolve_for_read_with_env(&roots, "README.md", PathAccessScope::User, None, None)
            .unwrap();
        assert_eq!(r.canonical, readme);
        assert_eq!(r.origin, PathOrigin::MainRepository);
        assert!(r.remapped);
        assert!(r.readonly);
    }

    #[cfg(unix)]
    #[test]
    fn symlinks_work_for_user_and_stay_confined_for_plugins() {
        use std::os::unix::fs::{symlink, PermissionsExt};

        let base = canonical_tempdir();
        let (roots, project_root, editor_root) = make_roots(base.path());

        let main_local = project_root.join("local_only");
        fs::create_dir_all(&main_local).unwrap();
        let main_file = main_local.join("work.md");
        fs::write(&main_file, "initial").unwrap();

        let link_dir = editor_root.join("local_only");
        symlink(&main_local, &link_dir).unwrap();

        let r_user = resolve_for_read_with_env(
            &roots,
            "local_only/work.md",
            PathAccessScope::User,
            None,
            None,
        )
        .unwrap();
        assert_eq!(r_user.canonical, main_file);
        assert_eq!(r_user.origin, PathOrigin::MainRepository);
        assert!(!r_user.readonly);

        let err_plugin = resolve_for_read_with_env(
            &roots,
            "local_only/work.md",
            PathAccessScope::PluginConfined,
            None,
            None,
        )
        .unwrap_err();
        assert!(err_plugin.to_string().contains("outside"));

        let save_target = resolve_for_save_with_env(
            &roots,
            "local_only/work.md",
            PathAccessScope::User,
            None,
            None,
        )
        .unwrap();
        assert_eq!(save_target, main_file);
        assert!(resolve_for_save_with_env(
            &roots,
            "local_only/work.md",
            PathAccessScope::PluginConfined,
            None,
            None,
        )
        .is_err());

        // Broken symlink reports coded EDITOR_BROKEN_SYMLINK with link path details.
        let dangling = editor_root.join("dangling.md");
        symlink(project_root.join("does-not-exist.md"), &dangling).unwrap();
        let err_dangling =
            resolve_for_read_with_env(&roots, "dangling.md", PathAccessScope::User, None, None)
                .unwrap_err();
        assert_eq!(err_dangling.coded_error_or(""), "EDITOR_BROKEN_SYMLINK");
        assert!(err_dangling.to_string().contains("Broken symbolic link"));
        let err_save_dangling =
            resolve_for_save_with_env(&roots, "dangling.md", PathAccessScope::User, None, None)
                .unwrap_err();
        assert_eq!(
            err_save_dangling.coded_error_or(""),
            "EDITOR_BROKEN_SYMLINK"
        );

        // Path through a broken directory symlink also reports EDITOR_BROKEN_SYMLINK.
        let dangling_dir = editor_root.join("dangling_dir");
        symlink(project_root.join("missing_dir"), &dangling_dir).unwrap();
        let err_nested = resolve_for_read_with_env(
            &roots,
            "dangling_dir/notes.md",
            PathAccessScope::User,
            None,
            None,
        )
        .unwrap_err();
        assert_eq!(err_nested.coded_error_or(""), "EDITOR_BROKEN_SYMLINK");

        // Read-only file AND writable file inside read-only directory report readonly = true.
        let ro_file = editor_root.join("ro.txt");
        fs::write(&ro_file, "locked").unwrap();
        fs::set_permissions(&ro_file, fs::Permissions::from_mode(0o444)).unwrap();
        let r_ro =
            resolve_for_read_with_env(&roots, "ro.txt", PathAccessScope::User, None, None).unwrap();
        assert!(r_ro.readonly);
        fs::set_permissions(&ro_file, fs::Permissions::from_mode(0o644)).unwrap();

        let ro_dir = editor_root.join("ro_dir");
        fs::create_dir(&ro_dir).unwrap();
        let in_ro_dir = ro_dir.join("child.txt");
        fs::write(&in_ro_dir, "in locked dir").unwrap();
        fs::set_permissions(&ro_dir, fs::Permissions::from_mode(0o555)).unwrap();
        let r_ro_dir = resolve_for_read_with_env(
            &roots,
            "ro_dir/child.txt",
            PathAccessScope::User,
            None,
            None,
        )
        .unwrap();
        assert!(r_ro_dir.readonly);
        fs::set_permissions(&ro_dir, fs::Permissions::from_mode(0o755)).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn tree_dir_expands_symlink_for_user_and_confines_plugin() {
        let base = canonical_tempdir();
        let (roots, project_root, _) = make_roots(base.path());

        let main_local = project_root.join("local_only");
        fs::create_dir_all(&main_local).unwrap();
        std::os::unix::fs::symlink(&main_local, roots.editor_root.join("local_only")).unwrap();

        let user_dir =
            resolve_tree_dir(&roots.editor_root, "local_only", PathAccessScope::User).unwrap();
        assert_eq!(user_dir.canonical, main_local);
        assert_eq!(user_dir.logical_prefix, PathBuf::from("local_only"));

        assert!(resolve_tree_dir(
            &roots.editor_root,
            "local_only",
            PathAccessScope::PluginConfined
        )
        .is_err());
        assert!(resolve_tree_dir(&roots.editor_root, "../escape", PathAccessScope::User).is_err());
        assert!(resolve_tree_dir(&roots.editor_root, "/tmp", PathAccessScope::User).is_err());
    }
}
