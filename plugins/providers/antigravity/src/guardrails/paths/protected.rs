//! What no command may delete or overwrite, whatever the access mode.

use std::path::Path;

use super::env::PathEnv;
use super::fs_path::{path_eq, path_starts_with};
use super::resolve::ResolvedTarget;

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
    "/lib",
    "/lib32",
    "/lib64",
    "/var/db",
    "/var/root",
    "/private/var/db",
    "/private/var/root",
];

/// System directories where the user installs programs: asked, not refused.
const USER_INSTALL_ROOTS: &[&str] = &["/usr/local", "/opt", "/Applications", "/dev/shm"];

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
    "/usr/local",
    "/var/lib",
    "/var/log",
    "/var/spool",
    "/private/var/log",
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
    ".claude",
    ".codex",
    ".config",
    ".gemini",
    ".local",
    ".local/share",
    "Applications",
];

pub(super) const SENSITIVE_HOME_DIRS: &[&str] = &[".ssh", ".aws", ".gnupg", ".kube"];

/// Credentials that are confirmed before being read, but may be written.
pub(super) const READ_SENSITIVE_HOME_ENTRIES: &[&str] = &[
    ".azure",
    ".bash_history",
    ".cargo/credentials",
    ".cargo/credentials.toml",
    ".claude/.credentials.json",
    ".codex/auth.json",
    ".config/gcloud",
    ".config/git/credentials",
    ".config/op",
    ".docker/config.json",
    ".local/share/keyrings",
    ".mozilla",
    ".password-store",
    ".pgpass",
    ".vault-token",
    ".zsh_history",
    "Library/Application Support/Firefox",
    "Library/Application Support/Google/Chrome",
    "Library/Cookies",
    "Library/Keychains",
];

pub(super) const SENSITIVE_HOME_FILES: &[&str] = &[
    ".netrc",
    ".git-credentials",
    ".npmrc",
    ".pypirc",
    ".config/gh",
    ".gemini/antigravity-cli/antigravity-oauth-token",
];

/// Whether `target` is a safe kernel device output path (`/dev/null`,
/// `/dev/stdout`, `/dev/stderr`, `/dev/tty`, `/dev/fd/*`).
pub(crate) fn is_safe_dev_target(target: &ResolvedTarget) -> bool {
    !target.unresolved && target.path.as_deref().is_some_and(is_safe_dev_write_path)
}

fn is_safe_dev_write_path(path: &Path) -> bool {
    SAFE_DEV_WRITE_PATHS
        .iter()
        .any(|safe| path_eq(path, Path::new(safe)))
        || path_starts_with(path, Path::new("/dev/fd"))
}

/// Hard-deny reason for deleting `target` (combines catastrophic-delete and
/// protected-write rules using either follow or unlink symlink semantics).
pub(crate) fn delete_deny_reason(
    target: &ResolvedTarget,
    raw: &str,
    env: &PathEnv,
    follow_links: bool,
) -> Option<String> {
    catastrophic_delete_target(target, raw, env, follow_links)
        .or_else(|| protected_write_for_semantics(target, raw, env, follow_links))
}

/// Places a tool may legitimately install to, confirmed in both modes.
pub(super) fn is_user_install_path(target: &ResolvedTarget) -> bool {
    target.follow_paths().any(|path| {
        USER_INSTALL_ROOTS
            .iter()
            .any(|root| path_starts_with(path, Path::new(root)))
    })
}

fn catastrophic_delete_target(
    target: &ResolvedTarget,
    raw: &str,
    env: &PathEnv,
    follow_links: bool,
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
    if follow_links {
        target
            .follow_paths()
            .find_map(|path| catastrophic_delete_single(path, raw, env))
    } else {
        target
            .delete_paths()
            .find_map(|path| catastrophic_delete_single(path, raw, env))
    }
}

fn catastrophic_delete_single(path: &Path, raw: &str, env: &PathEnv) -> Option<String> {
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
    if env.is_under_home_entry(path, SENSITIVE_HOME_DIRS)
        || env.contains_home_entry(path, SENSITIVE_HOME_FILES)
    {
        return Some(format!(
            "deleting sensitive credential directory `{raw}` is forbidden"
        ));
    }
    let is_other_home = path.parent().is_some_and(|parent| {
        ["/Users", "/home"]
            .iter()
            .any(|homes| path_eq(parent, Path::new(homes)))
    });
    if is_other_home {
        return Some(format!("deleting the home directory `{raw}` is forbidden"));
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
    // `/nix`, `/srv`, `/Volumes/Data`: a whole tree or disk.
    let holds_a_tree = path.parent().is_some_and(|parent| {
        ["/", "/Volumes", "/mnt", "/media"]
            .iter()
            .any(|dir| path_eq(parent, Path::new(dir)))
    });
    if holds_a_tree && !path_eq(path, Path::new("/tmp")) && !raw.contains(['*', '?', '[']) {
        return Some(format!(
            "deleting the top-level directory `{raw}` is forbidden"
        ));
    }
    None
}

fn protected_write_for_semantics(
    target: &ResolvedTarget,
    raw: &str,
    env: &PathEnv,
    follow_links: bool,
) -> Option<String> {
    if follow_links {
        protected_write_target(target, raw, env)
    } else {
        target
            .delete_paths()
            .find_map(|path| protected_write_single(path, raw, env))
    }
}

/// Reason why writing/overwriting `target` is strictly forbidden (`Deny`), if any.
pub(crate) fn protected_write_target(
    target: &ResolvedTarget,
    raw: &str,
    env: &PathEnv,
) -> Option<String> {
    if is_safe_dev_target(target) {
        return None;
    }
    target
        .follow_paths()
        .find_map(|path| protected_write_single(path, raw, env))
}

fn protected_write_single(path: &Path, raw: &str, env: &PathEnv) -> Option<String> {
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
    let is_installed = USER_INSTALL_ROOTS
        .iter()
        .any(|root| path_starts_with(path, Path::new(root)));
    if !is_installed
        && CRITICAL_WRITE_ROOTS
            .iter()
            .any(|root| path_starts_with(path, Path::new(root)))
    {
        return Some(format!(
            "modifying critical system path `{raw}` is forbidden"
        ));
    }
    None
}
