//! Mutation-target evaluation, hard-deny checks for destructive shell commands
//! and protected writes, disk wipes, `git` checks, and `find` root extraction.

mod targets;

use std::path::{Path, PathBuf};

use crate::access::AccessMode;

use super::paths::{
    apply_cd, delete_deny_reason, evaluate_delete_target, evaluate_write_target,
    is_inside_workspace_or_tmp, resolve_target, resolve_tool_target, EvalVerdict, PathContext,
    PathEnv,
};
use super::scripts::{evaluate_inline_script, inline_script_parts, is_script_runner};

use self::targets::extract_mutation_targets;
pub(super) use self::targets::{
    any_flag, has_short_or_long_flag, positional_args, value_flag_attached, DELETE_BINS,
};

const DISK_WIPE_BINS: &[&str] = &[
    "mkfs", "newfs", "fdisk", "parted", "wipefs", "gdisk", "sfdisk",
];
const POWER_BINS: &[&str] = &["shutdown", "reboot", "halt", "poweroff"];

const GIT_PUSH_VALUE_FLAGS: &[&str] = &[
    "-o",
    "--push-option",
    "--repo",
    "--receive-pack",
    "--exec",
    "--signed",
];

pub(super) struct GitSubcommand<'a> {
    pub(super) cwd: PathBuf,
    pub(super) unknown_cwd: bool,
    pub(super) sub: &'a str,
    pub(super) rest: &'a [String],
}

/// Evaluate all filesystem writes, write redirects, moves, deletes, recursive
/// permissions, `git` mutations/force-push, and inline scripts for a segment.
pub(super) fn evaluate_mutations(
    exe: &str,
    args: &[String],
    write_redirects: &[String],
    access: AccessMode,
    cwd: &Path,
    cwd_unknown: bool,
    ctx: &PathContext<'_>,
) -> EvalVerdict {
    let mut ask_user = cwd_unknown && !write_redirects.is_empty();
    for dest in write_redirects {
        let target = resolve_target(dest, cwd, ctx.env);
        if let Some(denied) =
            evaluate_write_target(&target, dest, true, access, ctx).fold(&mut ask_user)
        {
            return denied;
        }
    }

    if exe == "git" {
        if let Some(denied) =
            evaluate_git_command(args, access, cwd, cwd_unknown, ctx).fold(&mut ask_user)
        {
            return denied;
        }
    }

    if is_script_runner(exe) {
        if let Some((code, extra_args)) = inline_script_parts(exe, args) {
            if let Some(denied) =
                evaluate_inline_script(exe, code, extra_args, access, cwd, cwd_unknown, ctx)
                    .fold(&mut ask_user)
            {
                return denied;
            }
        }
    }

    let targets = extract_mutation_targets(exe, args);
    if cwd_unknown && (!targets.delete.is_empty() || !targets.write.is_empty()) {
        ask_user = true;
    }
    for src in targets.delete {
        let target = resolve_target(src, cwd, ctx.env);
        if let Some(denied) =
            evaluate_delete_target(&target, src, access, ctx, false).fold(&mut ask_user)
        {
            return denied;
        }
    }
    for dest in targets.write {
        let target = resolve_target(dest, cwd, ctx.env);
        if targets.recursive_perm && delete_deny_reason(&target, dest, ctx.env, true).is_some() {
            return EvalVerdict::Deny(format!(
                "recursive `{exe}` on protected path `{dest}` is forbidden"
            ));
        }
        if let Some(denied) =
            evaluate_write_target(&target, dest, targets.allow_dev_write, access, ctx)
                .fold(&mut ask_user)
        {
            return denied;
        }
    }
    EvalVerdict::from_ask(ask_user)
}

fn evaluate_git_command(
    args: &[String],
    access: AccessMode,
    cwd: &Path,
    cwd_unknown: bool,
    ctx: &PathContext<'_>,
) -> EvalVerdict {
    let Some(git) = git_subcommand(args, cwd, ctx.env) else {
        return EvalVerdict::Allow;
    };
    let effective_unknown = cwd_unknown || git.unknown_cwd;
    let is_clean_force = git.sub == "clean" && has_short_or_long_flag(git.rest, 'f', "--force");
    let is_mutating_sub = matches!(
        git.sub,
        "add"
            | "am"
            | "apply"
            | "checkout"
            | "cherry-pick"
            | "clean"
            | "commit"
            | "init"
            | "merge"
            | "mv"
            | "pull"
            | "push"
            | "rebase"
            | "reset"
            | "restore"
            | "revert"
            | "rm"
            | "stash"
            | "switch"
            | "worktree"
    );

    let dir_str = git.cwd.to_string_lossy();
    let target = (is_clean_force || (is_mutating_sub && access == AccessMode::AutoReview))
        .then(|| resolve_tool_target(&dir_str, &git.cwd, ctx.env));

    if is_clean_force {
        if let Some(target) = target.as_ref() {
            if let Some(reason) = delete_deny_reason(target, &dir_str, ctx.env, true) {
                return EvalVerdict::Deny(reason);
            }
        }
        if effective_unknown {
            return EvalVerdict::AskUser;
        }
    }
    if access == AccessMode::AutoReview {
        if is_destructive_git_subcommand(git.sub, git.rest) {
            return EvalVerdict::AskUser;
        }
        if is_mutating_sub {
            if effective_unknown {
                return EvalVerdict::AskUser;
            }
            if target
                .as_ref()
                .is_some_and(|t| !is_inside_workspace_or_tmp(t, ctx, true))
            {
                return EvalVerdict::AskUser;
            }
        }
    }
    EvalVerdict::Allow
}

fn is_destructive_git_subcommand(sub: &str, rest: &[String]) -> bool {
    match sub {
        "push" => {
            let has_force_flag = any_flag(rest, GIT_PUSH_VALUE_FLAGS, |arg| {
                matches!(arg, "--force" | "--force-with-lease" | "--mirror")
                    || arg.starts_with("--force-with-lease=")
                    || (arg.starts_with('-')
                        && !arg.starts_with("--")
                        && !value_flag_attached(arg, GIT_PUSH_VALUE_FLAGS)
                        && arg[1..].contains('f'))
            });
            has_force_flag
                || positional_args(rest, GIT_PUSH_VALUE_FLAGS)
                    .into_iter()
                    .any(|arg| arg.starts_with('+') && arg.len() > 1)
        }
        "reset" => rest.iter().any(|arg| arg == "--hard"),
        "clean" => has_short_or_long_flag(rest, 'f', "--force"),
        _ => false,
    }
}

pub(super) fn is_disk_wipe_command(bin: &str, exe: &str, args: &[String]) -> bool {
    if DISK_WIPE_BINS.contains(&exe) || exe.starts_with("mkfs.") || exe.starts_with("newfs_") {
        return true;
    }
    if POWER_BINS.contains(&exe) {
        let is_system_bin = !bin.contains('/')
            || ["/sbin/", "/usr/sbin/", "/bin/", "/usr/bin/"]
                .iter()
                .any(|prefix| bin.starts_with(prefix));
        if is_system_bin {
            return true;
        }
    }
    if exe == "dd" {
        return args.iter().any(|arg| {
            arg.strip_prefix("of=")
                .is_some_and(|dest| dest.starts_with("/dev/") && dest != "/dev/null")
        });
    }
    if exe == "diskutil" {
        let joined = args.join(" ").to_ascii_lowercase();
        return [
            "erasedisk",
            "erasevolume",
            "partitiondisk",
            "zerodisk",
            "randomdisk",
            "apfs delete",
        ]
        .iter()
        .any(|op| joined.contains(op));
    }
    false
}

pub(super) fn git_subcommand<'a>(
    mut args: &'a [String],
    cwd: &Path,
    env: &PathEnv,
) -> Option<GitSubcommand<'a>> {
    let mut git_cwd = cwd.to_path_buf();
    let mut unknown_cwd = false;
    while let Some(arg) = args.first() {
        let dir_opt = if arg == "-C" || arg == "--work-tree" {
            args.get(1).map(|dir| (dir.as_str(), 2usize))
        } else {
            arg.strip_prefix("-C")
                .filter(|s| !s.is_empty())
                .or_else(|| arg.strip_prefix("--work-tree="))
                .map(|dir| (dir, 1usize))
        };
        if let Some((dir, step)) = dir_opt {
            match apply_cd(Some(dir), &git_cwd, &git_cwd, env) {
                Some(next) => git_cwd = next,
                None => unknown_cwd = true,
            }
            args = &args[step..];
            continue;
        }
        if matches!(arg.as_str(), "-c" | "--git-dir" | "--namespace") {
            args = args.get(2..).unwrap_or(&[]);
            continue;
        }
        if arg.starts_with('-') {
            args = &args[1..];
            continue;
        }
        return Some(GitSubcommand {
            cwd: git_cwd,
            unknown_cwd,
            sub: arg.as_str(),
            rest: &args[1..],
        });
    }
    None
}

/// Extract root paths from `find` arguments (handling both GNU and macOS BSD
/// pre-path flags, including BSD `-f <path>`), defaulting to `["."]` when none
/// are specified.
pub(super) fn find_roots(args: &[String]) -> (Vec<&str>, bool) {
    let mut idx = 0;
    let mut follow_links = false;
    let mut roots = Vec::new();
    while let Some(arg) = args.get(idx) {
        if matches!(arg.as_str(), "-H" | "-L") {
            follow_links = true;
            idx += 1;
            continue;
        }
        if matches!(arg.as_str(), "-P" | "-E" | "-X" | "-d" | "-s" | "-x") || arg.starts_with("-O")
        {
            idx += 1;
            continue;
        }
        if arg == "-D" {
            idx += 2;
            continue;
        }
        if arg == "-f" {
            if let Some(root) = args.get(idx + 1) {
                roots.push(root.as_str());
                idx += 2;
                continue;
            }
            idx += 1;
            continue;
        }
        break;
    }
    roots.extend(
        args[idx..]
            .iter()
            .take_while(|arg| !arg.starts_with('-') && !matches!(arg.as_str(), "!" | "(" | ")"))
            .map(String::as_str),
    );
    if roots.is_empty() {
        roots.push(".");
    }
    (roots, follow_links)
}

pub(super) fn args_mention_admin_privileges(args: &[String]) -> bool {
    args.join(" ")
        .to_ascii_lowercase()
        .contains("administrator privileges")
}

pub(super) fn basename(executable: &str) -> &str {
    executable.rsplit('/').next().unwrap_or(executable)
}
