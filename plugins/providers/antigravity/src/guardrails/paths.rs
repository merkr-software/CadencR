//! Path normalization and protection rules for Antigravity access guardrails.
//!
//! Protects the user's home directory, filesystem root, OS directories,
//! sensitive credential stores, and CadencR's production database on both
//! macOS and Linux.

mod resolve;

use std::ffi::OsStr;
use std::fs;
use std::path::{Path, PathBuf};

#[cfg(test)]
use self::resolve::lexical_normalize;
pub(crate) use self::resolve::{
    apply_cd, path_eq, path_starts_with, resolve_target, PathEnv, ResolvedTarget,
};

/// Session-scoped path context with an immutable workspace root.
#[derive(Debug, Clone)]
pub(crate) struct PathContext<'a> {
    pub(crate) workspace_root: PathBuf,
    canonical_workspace_root: Option<PathBuf>,
    pub(crate) env: &'a PathEnv,
}

impl<'a> PathContext<'a> {
    pub(crate) fn new(workspace_root: &Path, env: &'a PathEnv) -> Self {
        let canonical_workspace_root = fs::canonicalize(workspace_root)
            .ok()
            .map(|path| resolve::lexical_normalize(&path));
        Self {
            workspace_root: resolve::lexical_normalize(workspace_root),
            canonical_workspace_root,
            env,
        }
    }

    fn is_in_workspace(&self, path: &Path) -> bool {
        path_starts_with(path, &self.workspace_root)
            || self
                .canonical_workspace_root
                .as_deref()
                .is_some_and(|canon| path_starts_with(path, canon))
    }
}

const CRITICAL_WRITE_ROOTS: &[&str] = &[
    "/System",
    "/Library",
    "/etc",
    "/usr",
    "/bin",
    "/sbin",
    "/boot",
    "/dev",
    "/proc",
    "/sys",
    "/private/etc",
];

const CRITICAL_DELETE_ONLY_ROOTS: &[&str] = &[
    "/",
    "/Users",
    "/home",
    "/root",
    "/Applications",
    "/var",
    "/opt",
    "/Volumes",
    "/private",
    "/private/var",
];

const SAFE_DEV_WRITE_PATHS: &[&str] = &["/dev/null", "/dev/stdout", "/dev/stderr", "/dev/tty"];

const BROAD_HOME_DIRS: &[&str] = &[
    "Desktop",
    "Documents",
    "Downloads",
    "Library",
    "Projects",
    "Pictures",
    "Movies",
    "Music",
    ".cadencr",
    ".gemini",
];

const SENSITIVE_HOME_DIRS: &[&str] = &[".ssh", ".aws", ".gnupg", ".kube"];

const SENSITIVE_HOME_FILES: &[&str] = &[
    ".netrc",
    ".git-credentials",
    ".npmrc",
    ".pypirc",
    ".config/gh",
    ".gemini/antigravity-cli/antigravity-oauth-token",
];

/// Reason why deleting `target` is catastrophically forbidden (`Deny`), if any.
pub(crate) fn catastrophic_delete_target(
    target: &ResolvedTarget,
    raw: &str,
    env: &PathEnv,
) -> Option<String> {
    if target.symbolic_fs_root {
        return Some(format!(
            "deleting the filesystem root (`{raw}`) is forbidden"
        ));
    }
    if target.symbolic_home_root {
        return Some(format!(
            "deleting the user's home directory (`{raw}`) is forbidden"
        ));
    }
    let path = target.path.as_deref()?;
    for home in env.home_variants() {
        if path_eq(path, home) || path_starts_with(home, path) {
            return Some(format!(
                "deleting the user's home directory or its parent (`{raw}`) is forbidden"
            ));
        }
    }
    if env.is_exact_home_entry(path, BROAD_HOME_DIRS) {
        return Some(format!(
            "deleting protected user directory `{raw}` is forbidden"
        ));
    }
    if env.is_under_home_entry(path, SENSITIVE_HOME_DIRS) {
        return Some(format!(
            "deleting sensitive credential directory `{raw}` is forbidden"
        ));
    }
    if env.deletes_cadencr_db(path) {
        return Some(format!(
            "deleting CadencR's production database (`{raw}`) is forbidden"
        ));
    }
    if CRITICAL_DELETE_ONLY_ROOTS
        .iter()
        .chain(CRITICAL_WRITE_ROOTS)
        .any(|root| path_eq(path, Path::new(root)))
    {
        return Some(format!(
            "deleting critical system directory `{raw}` is forbidden"
        ));
    }
    None
}

pub(crate) fn catastrophic_delete_reason(
    raw: &str,
    effective_cwd: &Path,
    env: &PathEnv,
) -> Option<String> {
    let target = resolve_target(raw, effective_cwd, env);
    catastrophic_delete_target(&target, raw, env)
        .or_else(|| protected_write_target(&target, raw, env))
}

/// Reason why writing/overwriting `target` is strictly forbidden (`Deny`), if any.
pub(crate) fn protected_write_target(
    target: &ResolvedTarget,
    raw: &str,
    env: &PathEnv,
) -> Option<String> {
    let path = target.path.as_deref()?;
    if env.touches_cadencr_db(path) {
        return Some(format!(
            "modifying CadencR's production database (`{raw}`) is forbidden"
        ));
    }
    if env.is_under_home_entry(path, SENSITIVE_HOME_DIRS) {
        return Some(format!(
            "modifying sensitive credential directory `{raw}` is forbidden"
        ));
    }
    if env.is_under_home_entry(path, SENSITIVE_HOME_FILES) {
        return Some(format!(
            "modifying sensitive credential file `{raw}` is forbidden"
        ));
    }
    if is_safe_dev_write_path(path) {
        return None;
    }
    if CRITICAL_WRITE_ROOTS
        .iter()
        .any(|root| path_starts_with(path, Path::new(root)))
    {
        return Some(format!(
            "modifying critical system path `{raw}` is forbidden"
        ));
    }
    None
}

pub(crate) fn protected_write_reason(
    raw: &str,
    effective_cwd: &Path,
    env: &PathEnv,
) -> Option<String> {
    let target = resolve_target(raw, effective_cwd, env);
    protected_write_target(&target, raw, env)
}

/// Whether reading or touching `target` accesses sensitive credentials or secrets.
pub(crate) fn is_sensitive_read_target(target: &ResolvedTarget, ctx: &PathContext<'_>) -> bool {
    let Some(path) = target.path.as_deref() else {
        return false;
    };
    if ctx.env.touches_cadencr_db(path)
        || ctx.env.is_under_home_entry(path, SENSITIVE_HOME_DIRS)
        || ctx.env.is_under_home_entry(path, SENSITIVE_HOME_FILES)
    {
        return true;
    }
    // `.env` files outside the active workspace warrant explicit user review.
    !ctx.is_in_workspace(path)
        && path
            .file_name()
            .and_then(OsStr::to_str)
            .is_some_and(|name| name == ".env" || name.starts_with(".env."))
}

pub(crate) fn is_sensitive_read_path(
    raw: &str,
    effective_cwd: &Path,
    ctx: &PathContext<'_>,
) -> bool {
    let target = resolve_target(raw, effective_cwd, ctx.env);
    is_sensitive_read_target(&target, ctx)
}

/// Whether `target` resolves inside the session workspace, system temp, or agy brain.
pub(crate) fn is_inside_workspace_or_tmp_target(
    target: &ResolvedTarget,
    ctx: &PathContext<'_>,
) -> bool {
    if target.symbolic_home_root || target.symbolic_fs_root {
        return false;
    }
    let Some(path) = target.path.as_deref() else {
        return false;
    };
    ctx.is_in_workspace(path)
        || path_starts_with(path, Path::new("/tmp"))
        || path_starts_with(path, Path::new("/private/tmp"))
        || ctx
            .env
            .tmpdir
            .as_deref()
            .is_some_and(|tmpdir| path_starts_with(path, tmpdir))
        || ctx
            .env
            .brain
            .as_deref()
            .is_some_and(|brain| path_starts_with(path, brain))
}

pub(crate) fn is_inside_workspace_or_tmp(
    raw: &str,
    effective_cwd: &Path,
    ctx: &PathContext<'_>,
) -> bool {
    let target = resolve_target(raw, effective_cwd, ctx.env);
    is_inside_workspace_or_tmp_target(&target, ctx)
}

fn is_safe_dev_write_path(path: &Path) -> bool {
    SAFE_DEV_WRITE_PATHS
        .iter()
        .any(|safe| path_eq(path, Path::new(safe)))
        || path_starts_with(path, Path::new("/dev/fd"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn env() -> PathEnv {
        PathEnv::new(
            Some(PathBuf::from("/Users/alice")),
            None,
            Some(PathBuf::from("/var/folders/tmp")),
            None,
        )
    }

    #[test]
    fn catches_all_home_root_glob_and_critical_subpath_deletes() {
        let e = env();
        let cwd = Path::new("/Users/alice/Projects/app");
        for target in [
            "/",
            "/*",
            "/.*",
            "///",
            "/*.*",
            "~",
            "~/",
            "~/*",
            "~/.*",
            "~/**",
            "~/*.*",
            "~/?*",
            "~alice",
            "~alice/*",
            "$HOME",
            "${HOME}",
            "$HOME/",
            "$HOME/*",
            "/Users/alice",
            "/Users/alice/",
            "/Users/alice/*",
            "/Users/alice/foo/..",
            "/Users",
            concat!("..", "/", ".."),
            concat!("..", "/", "..", "/", ".."),
            "~/Desktop",
            "~/.ssh",
            "~/.netrc",
            "~/.cadencr",
            "~/.cadencr/database",
            "/etc",
            "/etc/hosts",
            "/etc/ssh",
            "/System",
            "/System/Library",
        ] {
            assert!(
                catastrophic_delete_reason(target, cwd, &e).is_some(),
                "expected catastrophic delete block for `{target}`"
            );
        }
    }

    #[test]
    fn allows_workspace_tmp_safe_dev_and_relative_normalization() {
        let e = env();
        let ctx = PathContext::new(Path::new("/Users/alice/Projects/app"), &e);
        for safe in [
            "target/debug",
            "./dist",
            "/Users/alice/Projects/app/node_modules",
            "/tmp/build-cache",
            "~/.gemini/antigravity-cli/brain/session/scratch/out",
        ] {
            assert_eq!(
                catastrophic_delete_reason(safe, &ctx.workspace_root, &e),
                None,
                "{safe}"
            );
            assert!(
                is_inside_workspace_or_tmp(safe, &ctx.workspace_root, &ctx),
                "{safe}"
            );
        }
        for dev in [
            "/dev/null",
            "/dev/stderr",
            "/dev/stdout",
            "/dev/tty",
            "/dev/fd/2",
        ] {
            assert_eq!(
                protected_write_reason(dev, &ctx.workspace_root, &e),
                None,
                "{dev}"
            );
        }
        assert!(protected_write_reason("/dev/sda", &ctx.workspace_root, &e).is_some());
        assert_eq!(lexical_normalize(Path::new(".")), PathBuf::from("."));
        let up_two = concat!("..", "/", "..");
        assert_eq!(lexical_normalize(Path::new(up_two)), PathBuf::from(up_two));
        assert_eq!(lexical_normalize(Path::new("a/..")), PathBuf::from("."));
    }

    #[test]
    fn protects_linux_xdg_cadencr_database_and_its_parents() {
        let linux_env = PathEnv::new(
            Some(PathBuf::from("/home/bob")),
            Some(PathBuf::from("/home/bob/.custom-xdg")),
            None,
            None,
        );
        let cwd = Path::new("/home/bob/work/repo");
        for target in [
            "/home/bob/.local/share/cadencr/database/cadencr.db",
            "/home/bob/.custom-xdg/cadencr/database/cadencr.db",
            "/home/bob/.ssh/authorized_keys",
            "/etc/hosts",
        ] {
            assert!(
                protected_write_reason(target, cwd, &linux_env).is_some(),
                "{target}"
            );
        }
        for parent in [
            "/home/bob/.local/share/cadencr",
            "/home/bob/.local/share",
            "/home/bob/.custom-xdg/cadencr",
        ] {
            assert!(
                catastrophic_delete_reason(parent, cwd, &linux_env).is_some(),
                "{parent}"
            );
        }
    }

    #[test]
    fn tracks_cd_into_home_and_cd_dash_return() {
        let e = env();
        let start = Path::new("/Users/alice/Projects/app");
        let after_home = apply_cd(Some("~"), start, start, &e);
        assert_eq!(after_home, PathBuf::from("/Users/alice"));
        assert!(catastrophic_delete_reason(".", &after_home, &e).is_some());
        assert!(catastrophic_delete_reason("*", &after_home, &e).is_some());
        let after_back = apply_cd(Some("-"), &after_home, start, &e);
        assert_eq!(after_back, start);
        assert_eq!(catastrophic_delete_reason(".", &after_back, &e), None);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_path_checks_are_case_insensitive() {
        let e = env();
        let cwd = Path::new("/Users/alice/Projects/app");
        assert!(catastrophic_delete_reason("/users/alice", cwd, &e).is_some());
        assert!(catastrophic_delete_reason("~/desktop", cwd, &e).is_some());
        assert!(protected_write_reason("~/.CADENCR/database/cadencr.db", cwd, &e).is_some());
        assert!(protected_write_reason("/Users/alice/.SSH/authorized_keys", cwd, &e).is_some());
    }
}
