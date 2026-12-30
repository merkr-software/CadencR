//! Path normalization, shared guardrail evaluation verdicts, and protection
//! rules for Antigravity access guardrails.
//!
//! Protects the user's home directory, filesystem root, OS directories,
//! sensitive credential stores, and CadencR's production database on both
//! macOS and Linux.

mod context;
mod env;
mod expand;
mod fs_path;
mod protected;
mod resolve;
mod secrets;

use crate::access::AccessMode;

pub(crate) use self::context::PathContext;
pub(crate) use self::env::PathEnv;
pub(crate) use self::expand::has_shell_expansion;
pub(crate) use self::fs_path::{lexical_normalize, resolve_physical_path};
use self::protected::is_user_install_path;
pub(crate) use self::protected::{delete_deny_reason, is_safe_dev_target, protected_write_target};
pub(crate) use self::resolve::{
    apply_cd, expand_word, resolve_target, resolve_tool_target, ResolvedTarget,
};
pub(crate) use self::secrets::{
    contains_secrets, is_sensitive_read_path, is_sensitive_read_target,
};

/// Unified three-state guardrail verdict shared across shell, script,
/// destructive-command, and tool-call evaluators.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum EvalVerdict {
    Allow,
    AskUser,
    Deny(String),
}

impl EvalVerdict {
    /// Fold this verdict into an `ask_user` latch, returning `Some(Deny(_))`
    /// immediately to short-circuit on hard blocks.
    pub(crate) fn fold(self, ask_user: &mut bool) -> Option<Self> {
        match self {
            Self::Deny(reason) => Some(Self::Deny(reason)),
            Self::AskUser => {
                *ask_user = true;
                None
            }
            Self::Allow => None,
        }
    }

    pub(crate) fn from_ask(ask_user: bool) -> Self {
        if ask_user {
            Self::AskUser
        } else {
            Self::Allow
        }
    }
}

/// Evaluate a resolved delete target across both `AutoReview` and `FullAccess`.
pub(crate) fn evaluate_delete_target(
    target: &ResolvedTarget,
    raw: &str,
    access: AccessMode,
    ctx: &PathContext<'_>,
    follow_links: bool,
) -> EvalVerdict {
    if let Some(reason) = delete_deny_reason(target, raw, ctx.env, follow_links) {
        return EvalVerdict::Deny(reason);
    }
    let inside = is_inside_workspace_or_tmp(target, ctx, follow_links);
    if is_user_install_path(target) && !inside {
        return EvalVerdict::AskUser;
    }
    if target.unresolved || (target.has_glob && !inside) {
        return EvalVerdict::AskUser;
    }
    if access == AccessMode::AutoReview && !inside {
        return EvalVerdict::AskUser;
    }
    EvalVerdict::Allow
}

/// Evaluate a resolved write target across both `AutoReview` and `FullAccess`.
pub(crate) fn evaluate_write_target(
    target: &ResolvedTarget,
    raw: &str,
    allow_dev_write: bool,
    access: AccessMode,
    ctx: &PathContext<'_>,
) -> EvalVerdict {
    if !allow_dev_write && raw.trim() == "/dev/null" {
        return EvalVerdict::Deny("moving files into `/dev/null` is forbidden".to_owned());
    }
    if allow_dev_write && is_safe_dev_target(target) {
        return EvalVerdict::Allow;
    }
    if let Some(reason) = protected_write_target(target, raw, ctx.env) {
        return EvalVerdict::Deny(reason);
    }
    let inside = is_inside_workspace_or_tmp(target, ctx, true);
    // Unpacking into the home directory itself is rarely meant.
    if (is_user_install_path(target) || target.symbolic_home_root || target.symbolic_fs_root)
        && !inside
    {
        return EvalVerdict::AskUser;
    }
    if target.unresolved || (target.has_glob && !inside) {
        return EvalVerdict::AskUser;
    }
    if access == AccessMode::AutoReview && !inside {
        return EvalVerdict::AskUser;
    }
    EvalVerdict::Allow
}

/// Whether `target` (both lexical and physical path) resolves inside the
/// session workspace, system temp, or agy brain.
pub(crate) fn is_inside_workspace_or_tmp(
    target: &ResolvedTarget,
    ctx: &PathContext<'_>,
    follow_final: bool,
) -> bool {
    if target.symbolic_home_root || target.symbolic_fs_root || target.unresolved {
        return false;
    }
    let Some(lex) = target.path.as_deref() else {
        return false;
    };
    let Some(phys) = target.physical(follow_final) else {
        return false;
    };
    ctx.is_in_allowed_root(lex) && ctx.is_in_allowed_root(phys)
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::path::{Path, PathBuf};

    use super::*;

    fn env() -> PathEnv {
        PathEnv::new(
            Some(PathBuf::from("/Users/alice")),
            None,
            Some(PathBuf::from("/var/folders/tmp")),
            None,
        )
    }

    fn delete_reason(raw: &str, cwd: &Path, e: &PathEnv) -> Option<String> {
        let target = resolve_target(raw, cwd, e);
        delete_deny_reason(&target, raw, e, false)
    }

    fn write_reason(raw: &str, cwd: &Path, e: &PathEnv) -> Option<String> {
        let target = resolve_target(raw, cwd, e);
        protected_write_target(&target, raw, e)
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
                delete_reason(target, cwd, &e).is_some(),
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
            assert_eq!(delete_reason(safe, &ctx.workspace_root, &e), None, "{safe}");
            let target = resolve_target(safe, &ctx.workspace_root, &e);
            assert!(is_inside_workspace_or_tmp(&target, &ctx, true), "{safe}");
        }
        for dev in [
            "/dev/null",
            "/dev/stderr",
            "/dev/stdout",
            "/dev/tty",
            "/dev/fd/2",
        ] {
            assert_eq!(write_reason(dev, &ctx.workspace_root, &e), None, "{dev}");
        }
        assert!(write_reason("/dev/sda", &ctx.workspace_root, &e).is_some());
        assert_eq!(lexical_normalize(Path::new(".")), PathBuf::from("."));
        let up_two = concat!("..", "/", "..");
        assert_eq!(lexical_normalize(Path::new(up_two)), PathBuf::from(up_two));
        assert_eq!(lexical_normalize(Path::new("a/..")), PathBuf::from("."));
    }

    #[test]
    fn protects_linux_xdg_cadencr_database_nested_braces_and_expansions() {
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
            "$XDG_DATA_HOME/cadencr/database/cadencr.db",
            "${XDG_DATA_HOME}/cadencr/database/cadencr.db",
            "${XDG_DATA_HOME:-${HOME}/.local/share}/cadencr/database/cadencr.db",
            "/home/bob/.ssh/authorized_keys",
            "/etc/hosts",
        ] {
            assert!(write_reason(target, cwd, &linux_env).is_some(), "{target}");
        }
        for parent in [
            "/home/bob/.local/share/cadencr",
            "/home/bob/.local/share",
            "/home/bob/.custom-xdg/cadencr",
            "$XDG_DATA_HOME/cadencr",
            "${HOME:-${X}}",
        ] {
            assert!(delete_reason(parent, cwd, &linux_env).is_some(), "{parent}");
        }
        let unset_xdg = PathEnv::new(Some(PathBuf::from("/home/bob")), None, None, None);
        assert!(write_reason(
            "${XDG_DATA_HOME:-${HOME}/.local/share}/cadencr/database/cadencr.db",
            cwd,
            &unset_xdg,
        )
        .is_some());
        for unknown in [
            "$XDG_DATA_HOME/cadencr/database",
            "$TARGET/file",
            "~other/file",
        ] {
            let resolved = resolve_target(unknown, cwd, &unset_xdg);
            assert!(resolved.unresolved, "{unknown}");
            assert!(resolved.path.is_none(), "{unknown}");
        }
        let route_file = resolve_tool_target("src/routes/$id.tsx", cwd, &unset_xdg);
        assert!(!route_file.unresolved);
        assert_eq!(
            route_file.path.as_deref(),
            Some(Path::new("/home/bob/work/repo/src/routes/$id.tsx"))
        );
    }

    #[cfg(unix)]
    #[test]
    fn resolves_symlinks_before_parent_dir_and_distinguishes_unlink() {
        // Beside the test binary: `/tmp`, where Linux puts a `tempdir()`, is
        // itself an allowed root, so nothing in it is outside the workspace.
        let build = std::env::current_exe().unwrap();
        let dir = tempfile::tempdir_in(build.parent().unwrap()).unwrap();
        let home = dir.path().join("home");
        let db_dir = home.join(".cadencr/database");
        let db_tmp = home.join(".cadencr/tmp");
        let ssh_dir = home.join(".ssh");
        let projects = home.join("Projects");
        let ws = projects.join("app");
        let outside = dir.path().join("outside");
        for d in [&db_dir, &db_tmp, &ssh_dir, &ws, &outside] {
            fs::create_dir_all(d).unwrap();
        }
        fs::write(db_dir.join("cadencr.db"), b"prod").unwrap();

        std::os::unix::fs::symlink(&db_dir, ws.join("db_link")).unwrap();
        std::os::unix::fs::symlink(&db_tmp, ws.join("db_sub")).unwrap();
        std::os::unix::fs::symlink(&home, ws.join("home_link")).unwrap();
        std::os::unix::fs::symlink(&projects, ws.join("p_link")).unwrap();
        std::os::unix::fs::symlink(&ssh_dir, ws.join("ssh_link")).unwrap();
        std::os::unix::fs::symlink(ssh_dir.join("new_authorized_keys"), ws.join("dangling_ssh"))
            .unwrap();
        std::os::unix::fs::symlink(&outside, ws.join("outside_link")).unwrap();

        let env = PathEnv::new(Some(home.clone()), None, None, None);
        let ctx = PathContext::new(&ws, &env);

        // Symlink + `..` resolves symlink BEFORE collapsing `..` (POSIX order).
        assert!(delete_reason("p_link/..", &ws, &env).is_some());
        assert!(write_reason("db_sub/../database/cadencr.db", &ws, &env).is_some());
        assert!(is_sensitive_read_path("ssh_link/../.netrc", &ws, &ctx));

        // Direct/dangling symlink writes and descendant/trailing-slash deletes are denied.
        assert!(write_reason("db_link/cadencr.db", &ws, &env).is_some());
        assert!(write_reason("db_link/new.db", &ws, &env).is_some());
        assert!(write_reason("dangling_ssh", &ws, &env).is_some());
        assert!(delete_reason("db_link/cadencr.db", &ws, &env).is_some());
        assert!(delete_reason("home_link/", &ws, &env).is_some());
        assert!(delete_reason("home_link/*", &ws, &env).is_some());
        assert!(delete_reason("home_link/.ssh", &ws, &env).is_some());

        // Unlinking the bare workspace symlink itself (no trailing slash) is NOT a home/db delete.
        assert_eq!(delete_reason("home_link", &ws, &env), None);
        assert_eq!(delete_reason("db_link", &ws, &env), None);
        let bare_out = resolve_target("outside_link", &ws, &env);
        assert!(is_inside_workspace_or_tmp(&bare_out, &ctx, false));
        assert!(!is_inside_workspace_or_tmp(&bare_out, &ctx, true));
        let trailing_out = resolve_target("outside_link/", &ws, &env);
        assert!(!is_inside_workspace_or_tmp(&trailing_out, &ctx, false));
    }

    #[test]
    fn tracks_cd_into_home_and_cd_dash_return() {
        let e = env();
        let start = Path::new("/Users/alice/Projects/app");
        let after_home = apply_cd(Some("~"), start, start, &e).unwrap();
        assert_eq!(after_home, PathBuf::from("/Users/alice"));
        assert!(delete_reason(".", &after_home, &e).is_some());
        assert!(delete_reason("*", &after_home, &e).is_some());
        let after_back = apply_cd(Some("-"), &after_home, start, &e).unwrap();
        assert_eq!(after_back, start);
        assert_eq!(delete_reason(".", &after_back, &e), None);
        assert_eq!(apply_cd(Some("$UNKNOWN_DIR"), start, start, &e), None);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_path_checks_are_case_insensitive() {
        let e = env();
        let cwd = Path::new("/Users/alice/Projects/app");
        assert!(delete_reason("/users/alice", cwd, &e).is_some());
        assert!(delete_reason("~/desktop", cwd, &e).is_some());
        assert!(write_reason("~/.CADENCR/database/cadencr.db", cwd, &e).is_some());
        assert!(write_reason("/Users/alice/.SSH/authorized_keys", cwd, &e).is_some());
    }
}
