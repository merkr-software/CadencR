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

use std::path::{Path, PathBuf};

use axum::extract::FromRequestParts;
use axum::http::request::Parts;
use axum::http::StatusCode;
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

mod fs_helpers;

use self::fs_helpers::{
    broken_symlink_app_error, expand_tilde, fallback_candidates, normalize_relative_tree_dir,
    probe_canonical, probe_path_access, CanonicalProbe,
};
use crate::error::AppError;
use crate::shared::path_scope::{has_parent_dir, resolve_write_target};
pub(crate) use crate::shared::path_scope::{validate_path, validate_path_for_write};
use crate::shared::worktree_paths;
use cadencr_projects::projects::service::EditorRoots;

/// Whether a request comes from the authenticated Cadencr user or a sandboxed
/// custom-tab plugin (`x-cadencr-plugin-token`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PathAccessScope {
    User,
    PluginConfined,
}

impl<S: Send + Sync> FromRequestParts<S> for PathAccessScope {
    type Rejection = AppError;

    async fn from_request_parts(parts: &mut Parts, _state: &S) -> Result<Self, Self::Rejection> {
        parts
            .extensions
            .get::<PathAccessScope>()
            .copied()
            .ok_or_else(|| {
                AppError::coded(
                    StatusCode::FORBIDDEN,
                    "EDITOR_SCOPE_MISSING",
                    "Missing authenticated path access scope",
                )
            })
    }
}

/// Format a canonical path for API responses and error details without leaking
/// host filesystem prefixes to sandboxed plugins.
pub(crate) fn public_resolved_path(
    roots: &EditorRoots,
    canonical: &Path,
    scope: PathAccessScope,
) -> String {
    match scope {
        PathAccessScope::User => canonical.to_string_lossy().into_owned(),
        PathAccessScope::PluginConfined => canonical
            .strip_prefix(&roots.editor_root)
            .ok()
            .map(|rel| rel.to_string_lossy().replace('\\', "/"))
            .unwrap_or_default(),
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
pub(crate) struct ResolvedEditorPath {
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
pub(crate) struct ResolvedTreeDir {
    /// Canonical directory to pass to `std::fs::read_dir`.
    pub canonical: PathBuf,
    /// Logical path relative to `editor_root` (empty for root `"."`). Preserved
    /// so entries inside a symlinked folder keep paths like `local_only/a.md`.
    pub logical_prefix: PathBuf,
}

/// Resolve an existing file or directory to its canonical path without running
/// write-permission probes. Use this for read-only byte streams (images,
/// documents) and Neovim opens that do not need `readonly`/`origin` metadata.
///
/// When `allow_fallback` is `false`, only literal paths (and existing symlinks)
/// resolve; missing files return `404` without falling back to the main
/// repository, deleted worktrees, or leading-slash repo paths.
pub fn resolve_canonical_for_read(
    roots: &EditorRoots,
    requested: &str,
    scope: PathAccessScope,
    allow_fallback: bool,
) -> Result<(PathBuf, bool), AppError> {
    resolve_canonical_with_env(roots, requested, scope, allow_fallback, None, None)
}

/// Resolve an existing file or directory for reading/previewing/revealing,
/// including `is_dir`, `origin`, `readonly`, and `remapped` metadata.
pub(crate) fn resolve_for_read(
    roots: &EditorRoots,
    requested: &str,
    scope: PathAccessScope,
    allow_fallback: bool,
) -> Result<ResolvedEditorPath, AppError> {
    resolve_for_read_with_env(roots, requested, scope, allow_fallback, None, None)
}

fn resolve_canonical_with_env(
    roots: &EditorRoots,
    requested: &str,
    scope: PathAccessScope,
    allow_fallback: bool,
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

    if allow_fallback {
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
    allow_fallback: bool,
    home_override: Option<&Path>,
    worktrees_override: Option<&Path>,
) -> Result<ResolvedEditorPath, AppError> {
    let (canonical, remapped) = resolve_canonical_with_env(
        roots,
        requested,
        scope,
        allow_fallback,
        home_override,
        worktrees_override,
    )?;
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
    let requested_is_absolute =
        requested == "~" || requested.starts_with("~/") || Path::new(requested).is_absolute();
    Ok(build_resolved(
        roots,
        canonical,
        remapped,
        requested_is_absolute,
    ))
}

fn build_resolved(
    roots: &EditorRoots,
    canonical: PathBuf,
    remapped: bool,
    requested_is_absolute: bool,
) -> ResolvedEditorPath {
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
    // When a feature's worktree has been removed, main-repository files
    // substitute for the missing worktree and cannot be saved; external files
    // on disk are unrelated to the missing worktree and keep their real OS
    // permissions. Relative paths also rely on the substituted root.
    let substituted = roots.worktree_unavailable
        && (origin == PathOrigin::MainRepository || !requested_is_absolute);
    let readonly = path_readonly || substituted;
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
/// Saves never run read-time fallbacks (no main-repo fallback, no deleted
/// worktree remap, no leading-slash strip): they write only to the literal
/// target path. Existing files (including symlinks inside a worktree and
/// writable external files addressed explicitly) resolve to their canonical
/// target so atomic `O_NOFOLLOW` publication edits the real file in place
/// without replacing symlinks. New file creation is strictly confined to
/// `roots.editor_root`, and `..` traversal is always rejected.
/// Plugin-scoped requests stay strictly confined to `roots.editor_root`.
pub(crate) fn resolve_for_save(
    roots: &EditorRoots,
    requested: &str,
    scope: PathAccessScope,
) -> Result<PathBuf, AppError> {
    resolve_for_save_with_env(roots, requested, scope, None)
}

/// Only an existing target read through an indirect user path has a bound
/// revision. Never relax the creation or plugin rules for parent components.
pub(super) fn resolve_for_revisioned_save(
    roots: &EditorRoots,
    requested: &str,
    scope: PathAccessScope,
    expected: &str,
) -> Result<PathBuf, AppError> {
    if scope == PathAccessScope::User
        && has_parent_dir(Path::new(requested))
        && expected != super::save::MISSING
    {
        if roots.worktree_unavailable && !Path::new(requested).is_absolute() {
            return Err(worktree_unavailable());
        }
        let (target, _) = resolve_canonical_for_read(roots, requested, scope, false)?;
        return check_existing_save_target(roots, target);
    }
    resolve_for_save(roots, requested, scope)
}

fn worktree_unavailable() -> AppError {
    AppError::coded(
        StatusCode::CONFLICT,
        "WORKTREE_UNAVAILABLE",
        "The feature's worktree is no longer available",
    )
}

fn expand_save_target(
    roots: &EditorRoots,
    requested: &str,
    home_override: Option<&Path>,
) -> Result<PathBuf, AppError> {
    if matches!(requested, "" | ".")
        || requested.ends_with('/')
        || requested.ends_with("/.")
        || requested.contains('\0')
        || has_parent_dir(Path::new(requested))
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
    if has_parent_dir(&expanded) {
        return Err(AppError::BadRequest("Invalid file path".into()));
    }
    if roots.worktree_unavailable && !expanded.is_absolute() {
        return Err(worktree_unavailable());
    }
    Ok(if expanded.is_absolute() {
        expanded
    } else {
        roots.editor_root.join(&expanded)
    })
}

fn check_existing_save_target(
    roots: &EditorRoots,
    canonical: PathBuf,
) -> Result<PathBuf, AppError> {
    if roots.worktree_unavailable && canonical.starts_with(&roots.project_root) {
        return Err(worktree_unavailable());
    }
    let (is_dir, readonly) = probe_path_access(&canonical);
    if is_dir {
        return Err(AppError::BadRequest(
            "Cannot save over a directory".to_string(),
        ));
    }
    if !canonical.starts_with(&roots.editor_root) && readonly {
        return Err(AppError::BadRequest(
            "Cannot save to a read-only external file".to_string(),
        ));
    }
    Ok(canonical)
}

fn resolve_for_save_with_env(
    roots: &EditorRoots,
    requested: &str,
    scope: PathAccessScope,
    home_override: Option<&Path>,
) -> Result<PathBuf, AppError> {
    if scope == PathAccessScope::PluginConfined {
        if roots.worktree_unavailable {
            return Err(worktree_unavailable());
        }
        return validate_path_for_write(&roots.editor_root, requested);
    }

    let direct_target = expand_save_target(roots, requested, home_override)?;
    match probe_canonical(&direct_target)? {
        CanonicalProbe::Found(canonical) => check_existing_save_target(roots, canonical),
        CanonicalProbe::BrokenSymlink { path, target } => Err(broken_symlink_app_error(
            &path,
            target.as_deref(),
            StatusCode::BAD_REQUEST,
        )),
        CanonicalProbe::Missing => {
            if roots.worktree_unavailable {
                return Err(worktree_unavailable());
            }
            resolve_write_target(&roots.editor_root, &direct_target, true)
        }
    }
}

/// Resolve a directory for `/api/editor/tree`.
///
/// Plugins stay strictly confined inside `editor_root`. Authenticated users may
/// expand symlinked directories inside `editor_root` (such as a worktree
/// symlink `local_only -> /main-repo/local_only`), keeping logical paths under
/// `editor_root` so children open as `local_only/<child>`.
pub(crate) fn resolve_tree_dir(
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

        let r_ws = resolve_for_read_with_env(
            &roots,
            "src/app.ts",
            PathAccessScope::User,
            false,
            None,
            None,
        )
        .unwrap();
        assert_eq!(r_ws.origin, PathOrigin::Workspace);
        assert!(!r_ws.remapped);
        assert!(!r_ws.readonly);
        assert!(!r_ws.is_dir);

        let r_main_abs = resolve_for_read_with_env(
            &roots,
            main_only.to_str().unwrap(),
            PathAccessScope::User,
            false,
            None,
            None,
        )
        .unwrap();
        assert_eq!(r_main_abs.canonical, main_only);
        assert_eq!(r_main_abs.origin, PathOrigin::MainRepository);
        assert!(!r_main_abs.remapped);

        // Missing relative worktree path returns 404 unless allow_fallback is true.
        assert!(matches!(
            resolve_for_read_with_env(
                &roots,
                "local_only/notes.md",
                PathAccessScope::User,
                false,
                None,
                None,
            ),
            Err(AppError::NotFound(_))
        ));

        let r_main_rel = resolve_for_read_with_env(
            &roots,
            "local_only/notes.md",
            PathAccessScope::User,
            true,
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
            false,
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
            false,
            Some(base.path()),
            None,
        )
        .unwrap();
        assert_eq!(r_tilde.canonical, ext_file);
        assert_eq!(r_tilde.origin, PathOrigin::External);

        // Leading-slash repo path requires allow_fallback.
        assert!(matches!(
            resolve_for_read_with_env(
                &roots,
                "/src/app.ts",
                PathAccessScope::User,
                false,
                None,
                None,
            ),
            Err(AppError::NotFound(_))
        ));
        let r_slash = resolve_for_read_with_env(
            &roots,
            "/src/app.ts",
            PathAccessScope::User,
            true,
            None,
            None,
        )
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
        assert!(matches!(
            resolve_for_read_with_env(
                &roots,
                deleted_wt_readme.to_str().unwrap(),
                PathAccessScope::User,
                false,
                None,
                Some(&wt_root),
            ),
            Err(AppError::NotFound(_))
        ));
        let r1 = resolve_for_read_with_env(
            &roots,
            deleted_wt_readme.to_str().unwrap(),
            PathAccessScope::User,
            true,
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
            true,
            None,
            Some(&wt_root),
        )
        .unwrap();
        assert_eq!(r2.canonical, main_only);
        assert_eq!(r2.origin, PathOrigin::MainRepository);
        assert!(r2.remapped);
    }

    #[cfg(unix)]
    #[test]
    fn unavailable_worktree_keeps_external_files_editable_and_blocks_project_or_relative_saves() {
        use std::os::unix::fs::PermissionsExt;

        let base = canonical_tempdir();
        let (mut roots, project_root, _) = make_roots(base.path());
        roots.editor_root = project_root.clone();
        roots.worktree_unavailable = true;

        let readme = project_root.join("README.md");
        fs::write(&readme, "hello").unwrap();

        let ext_dir = base.path().join("outside");
        fs::create_dir_all(&ext_dir).unwrap();
        let ext_writable = ext_dir.join("notes.md");
        fs::write(&ext_writable, "external").unwrap();
        let ext_readonly = ext_dir.join("locked.md");
        fs::write(&ext_readonly, "locked").unwrap();
        fs::set_permissions(&ext_readonly, fs::Permissions::from_mode(0o444)).unwrap();

        // Main-repository files open read-only and remapped; saves are rejected.
        let r_main = resolve_for_read_with_env(
            &roots,
            "README.md",
            PathAccessScope::User,
            false,
            None,
            None,
        )
        .unwrap();
        assert_eq!(r_main.canonical, readme);
        assert_eq!(r_main.origin, PathOrigin::MainRepository);
        assert!(r_main.remapped);
        assert!(r_main.readonly);

        let err_rel = resolve_for_save(&roots, "README.md", PathAccessScope::User).unwrap_err();
        assert_eq!(err_rel.coded_error_or(""), "WORKTREE_UNAVAILABLE");

        let err_rel_new =
            resolve_for_save(&roots, "brand-new.md", PathAccessScope::User).unwrap_err();
        assert_eq!(err_rel_new.coded_error_or(""), "WORKTREE_UNAVAILABLE");

        let err_abs_main =
            resolve_for_save(&roots, readme.to_str().unwrap(), PathAccessScope::User).unwrap_err();
        assert_eq!(err_abs_main.coded_error_or(""), "WORKTREE_UNAVAILABLE");

        let err_abs_main_new = resolve_for_save(
            &roots,
            project_root.join("brand-new.md").to_str().unwrap(),
            PathAccessScope::User,
        )
        .unwrap_err();
        assert_eq!(err_abs_main_new.coded_error_or(""), "WORKTREE_UNAVAILABLE");

        // External files keep their real OS permissions and remain writable.
        let r_ext = resolve_for_read_with_env(
            &roots,
            ext_writable.to_str().unwrap(),
            PathAccessScope::User,
            false,
            None,
            None,
        )
        .unwrap();
        assert_eq!(r_ext.canonical, ext_writable);
        assert_eq!(r_ext.origin, PathOrigin::External);
        assert!(!r_ext.remapped);
        assert!(!r_ext.readonly);
        assert_eq!(
            resolve_for_save(
                &roots,
                ext_writable.to_str().unwrap(),
                PathAccessScope::User
            )
            .unwrap(),
            ext_writable
        );
        assert_eq!(
            resolve_for_save_with_env(
                &roots,
                "~/outside/notes.md",
                PathAccessScope::User,
                Some(base.path()),
            )
            .unwrap(),
            ext_writable
        );

        // Read-only external file, missing external file, `..`, and plugin saves still fail.
        let r_ext_ro = resolve_for_read_with_env(
            &roots,
            ext_readonly.to_str().unwrap(),
            PathAccessScope::User,
            false,
            None,
            None,
        )
        .unwrap();
        assert_eq!(r_ext_ro.origin, PathOrigin::External);
        assert!(r_ext_ro.readonly);
        assert!(resolve_for_save(
            &roots,
            ext_readonly.to_str().unwrap(),
            PathAccessScope::User
        )
        .is_err());
        assert!(resolve_for_save(
            &roots,
            ext_dir.join("missing.md").to_str().unwrap(),
            PathAccessScope::User
        )
        .is_err());
        assert!(resolve_for_save(&roots, "../outside/notes.md", PathAccessScope::User).is_err());
        let err_plugin =
            resolve_for_save(&roots, "README.md", PathAccessScope::PluginConfined).unwrap_err();
        assert_eq!(err_plugin.coded_error_or(""), "WORKTREE_UNAVAILABLE");

        fs::set_permissions(&ext_readonly, fs::Permissions::from_mode(0o644)).unwrap();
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
            false,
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
            false,
            None,
            None,
        )
        .unwrap_err();
        assert!(err_plugin.to_string().contains("outside"));

        let save_target =
            resolve_for_save_with_env(&roots, "local_only/work.md", PathAccessScope::User, None)
                .unwrap();
        assert_eq!(save_target, main_file);
        assert!(resolve_for_save_with_env(
            &roots,
            "local_only/work.md",
            PathAccessScope::PluginConfined,
            None,
        )
        .is_err());

        // Broken symlink reports coded EDITOR_BROKEN_SYMLINK with link path details.
        let dangling = editor_root.join("dangling.md");
        symlink(project_root.join("does-not-exist.md"), &dangling).unwrap();
        let err_dangling = resolve_for_read_with_env(
            &roots,
            "dangling.md",
            PathAccessScope::User,
            false,
            None,
            None,
        )
        .unwrap_err();
        assert_eq!(err_dangling.coded_error_or(""), "EDITOR_BROKEN_SYMLINK");
        assert!(err_dangling.to_string().contains("Broken symbolic link"));
        let err_save_dangling =
            resolve_for_save_with_env(&roots, "dangling.md", PathAccessScope::User, None)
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
            false,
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
            resolve_for_read_with_env(&roots, "ro.txt", PathAccessScope::User, false, None, None)
                .unwrap();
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
            false,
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

    #[test]
    fn save_never_falls_back_to_main_repo_or_deleted_worktree() {
        let base = canonical_tempdir();
        let (roots, project_root, editor_root) = make_roots(base.path());

        // File exists in main repo, was deleted from active worktree.
        let main_foo = project_root.join("foo.ts");
        fs::write(&main_foo, "export const x = 1;\n").unwrap();

        // Literal worktree target is returned so write_file_no_follow reports a
        // delete conflict instead of silently writing into the main checkout.
        let target = resolve_for_save(&roots, "foo.ts", PathAccessScope::User).unwrap();
        assert_eq!(target, editor_root.join("foo.ts"));
        assert_ne!(target, main_foo);

        // Saving explicitly to the resolved main-repo path (already existing) works.
        let explicit =
            resolve_for_save(&roots, main_foo.to_str().unwrap(), PathAccessScope::User).unwrap();
        assert_eq!(explicit, main_foo);

        // Deleted worktree path and leading-slash repo path do NOT fall back on save.
        let deleted_wt = base.path().join("worktrees/my-proj/wt-deleted/foo.ts");
        assert!(
            resolve_for_save(&roots, deleted_wt.to_str().unwrap(), PathAccessScope::User).is_err()
        );
        assert!(resolve_for_save(&roots, "/foo.ts", PathAccessScope::User).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn save_confines_creation_rejects_parent_traversal_and_blocks_readonly_external_files() {
        use std::os::unix::fs::{symlink, PermissionsExt};

        let base = canonical_tempdir();
        let (roots, project_root, editor_root) = make_roots(base.path());

        let ext_dir = base.path().join("outside");
        fs::create_dir_all(&ext_dir).unwrap();
        let ext_existing = ext_dir.join("note.txt");
        fs::write(&ext_existing, "writable\n").unwrap();
        let ext_ro = ext_dir.join("locked.txt");
        fs::write(&ext_ro, "locked\n").unwrap();
        fs::set_permissions(&ext_ro, fs::Permissions::from_mode(0o444)).unwrap();

        let main_local = project_root.join("local_only");
        fs::create_dir_all(&main_local).unwrap();
        symlink(&main_local, editor_root.join("local_only")).unwrap();

        // Creating a new file inside editor_root is allowed.
        let new_in_ws = resolve_for_save(&roots, "fresh.ts", PathAccessScope::User).unwrap();
        assert_eq!(new_in_ws, editor_root.join("fresh.ts"));

        // Creating a missing file outside editor_root is always rejected
        // (absolute external path, tilde path, main repo, or via worktree symlink).
        assert!(resolve_for_save(
            &roots,
            ext_dir.join("brand-new.txt").to_str().unwrap(),
            PathAccessScope::User,
        )
        .is_err());
        assert!(resolve_for_save_with_env(
            &roots,
            "~/outside/brand-new.txt",
            PathAccessScope::User,
            Some(base.path()),
        )
        .is_err());
        assert!(resolve_for_save(
            &roots,
            project_root.join("brand-new.txt").to_str().unwrap(),
            PathAccessScope::User,
        )
        .is_err());
        assert!(
            resolve_for_save(&roots, "local_only/brand-new.md", PathAccessScope::User).is_err()
        );

        // `..` traversal is rejected even when the target exists.
        assert!(
            resolve_for_save(&roots, "../../../outside/note.txt", PathAccessScope::User).is_err()
        );
        assert!(resolve_for_save(&roots, "sub/../fresh.ts", PathAccessScope::User).is_err());

        // Existing writable external file can be saved explicitly; read-only external file cannot.
        assert_eq!(
            resolve_for_save(
                &roots,
                ext_existing.to_str().unwrap(),
                PathAccessScope::User
            )
            .unwrap(),
            ext_existing
        );
        assert!(resolve_for_save(&roots, ext_ro.to_str().unwrap(), PathAccessScope::User).is_err());
        fs::set_permissions(&ext_ro, fs::Permissions::from_mode(0o644)).unwrap();
    }

    #[test]
    fn public_resolved_path_strips_host_prefix_for_plugins() {
        let base = canonical_tempdir();
        let (roots, _, editor_root) = make_roots(base.path());
        let nested = editor_root.join("src/lib.rs");

        assert_eq!(
            public_resolved_path(&roots, &nested, PathAccessScope::PluginConfined),
            "src/lib.rs"
        );
        assert_eq!(
            public_resolved_path(&roots, &nested, PathAccessScope::User),
            nested.to_string_lossy()
        );
    }
}
