//! Mutation-target evaluation, hard-deny checks for destructive shell commands
//! and protected writes, disk wipes, `git` checks, and `find` root extraction.

mod flags;
mod git;
mod options;
mod sed;
mod targets;
mod writers;

use std::path::Path;

use crate::access::AccessMode;

use super::names::{basename, PRIV_ESC_BINS, READ_ONLY_BINS};
use super::paths::{
    delete_deny_reason, evaluate_delete_target, evaluate_write_target, resolve_target, EvalVerdict,
    PathContext, ResolvedTarget,
};

pub(super) use self::flags::{has_short_or_long_flag, positional_args};
use self::git::evaluate_git_command;
pub(super) use self::git::is_ordinary_program;
pub(super) use self::targets::{changes_operands, extract_mutation_targets};
pub(super) use self::writers::runs_hidden_program;

const DISK_WIPE_BINS: &[&str] = &[
    "mkfs",
    "mke2fs",
    "newfs",
    "fdisk",
    "parted",
    "wipefs",
    "gdisk",
    "sgdisk",
    "sfdisk",
    "blkdiscard",
    "cryptsetup",
    "wipe",
];

/// Disks and partitions, as opposed to `/dev/null` or a terminal.
const DISK_DEVICES: &[&str] = &[
    "/dev/disk",
    "/dev/rdisk",
    "/dev/sd",
    "/dev/hd",
    "/dev/nvme",
    "/dev/vd",
    "/dev/mmcblk",
    "/dev/mapper/",
];
const POWER_ACTIONS: &[&str] = &["poweroff", "reboot", "halt", "kexec", "rescue"];
const POWER_BINS: &[&str] = &["shutdown", "reboot", "halt", "poweroff"];

/// Evaluate all filesystem writes, write redirects, moves, deletes, recursive
/// permissions, and `git` mutations of a segment.
pub(super) fn evaluate_mutations(
    exe: &str,
    args: &[String],
    write_redirects: &[String],
    access: AccessMode,
    cwd: &Path,
    cwd_unknown: bool,
    ctx: &PathContext<'_>,
) -> EvalVerdict {
    let mut ask_user = cwd_unknown
        && write_redirects
            .iter()
            .any(|target| !target.starts_with(['/', '~']));
    for dest in write_redirects {
        if let Some(host) = network_device_host(dest) {
            ask_user |= !matches!(host, "localhost" | "127.0.0.1" | "::1");
            continue;
        }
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

    let targets = extract_mutation_targets(exe, args);
    for source in &targets.linked {
        if let Some(denied) = evaluate_link_source(source, access, cwd, ctx).fold(&mut ask_user) {
            return denied;
        }
    }
    // An absolute target does not depend on the directory.
    ask_user |= cwd_unknown
        && targets
            .delete
            .iter()
            .chain(&targets.write)
            .any(|target| !target.starts_with(['/', '~']));
    for src in targets.delete {
        let target = resolve_target(src, cwd, ctx.env);
        ask_user |= is_whole_root(&target, access, ctx);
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

/// Host of `/dev/tcp/<host>/<port>`, which bash opens as a connection.
fn network_device_host(path: &str) -> Option<&str> {
    path.strip_prefix("/dev/tcp/")
        .or_else(|| path.strip_prefix("/dev/udp/"))
        .map(|rest| rest.split('/').next().unwrap_or(""))
}

/// The temporary directory itself, or the whole workspace with its history.
fn is_whole_root(target: &ResolvedTarget, access: AccessMode, ctx: &PathContext<'_>) -> bool {
    let Some(path) = target.path.as_deref() else {
        return false;
    };
    ["/tmp", "/private/tmp"]
        .iter()
        .any(|dir| path == Path::new(dir))
        || (access == AccessMode::AutoReview
            && (path == ctx.workspace_root || path == ctx.workspace_root.join(".git")))
}

/// A link gives a new name to its source, which later commands would use
/// without the rules knowing.
fn evaluate_link_source(
    source: &str,
    access: AccessMode,
    cwd: &Path,
    ctx: &PathContext<'_>,
) -> EvalVerdict {
    let target = resolve_target(source, cwd, ctx.env);
    if PRIV_ESC_BINS.contains(&basename(source)) {
        return EvalVerdict::Deny(format!("linking to `{source}` is forbidden"));
    }
    let is_system_file = target.path.as_deref().is_some_and(|path| {
        ["/usr", "/bin", "/opt"]
            .iter()
            .any(|dir| path.starts_with(dir))
    });
    if is_system_file {
        return EvalVerdict::Allow;
    }
    match evaluate_delete_target(&target, source, access, ctx, true) {
        // `ln -s ../shared .` is fine, a link to the home directory is not.
        EvalVerdict::Deny(_) => EvalVerdict::AskUser,
        verdict => verdict,
    }
}

pub(super) fn is_disk_wipe_command(bin: &str, exe: &str, args: &[String]) -> bool {
    if DISK_WIPE_BINS.contains(&exe) || exe.starts_with("mkfs.") || exe.starts_with("newfs_") {
        return true;
    }
    if POWER_BINS.contains(&exe) {
        let bin = format!("/{}", bin.trim_start_matches('/'));
        let is_system_bin = !bin[1..].contains('/')
            || ["/sbin/", "/usr/sbin/", "/bin/", "/usr/bin/"]
                .iter()
                .any(|prefix| bin.starts_with(prefix));
        if is_system_bin {
            return true;
        }
    }
    let kills_session = exe == "kill" && args.last().is_some_and(|pid| pid == "-1");
    let targets_disk = !READ_ONLY_BINS.contains(&exe)
        && !matches!(exe, "diskutil" | "hdiutil")
        && args.iter().any(|arg| {
            let device = arg.split_once('=').map_or(arg.as_str(), |(_, value)| value);
            !arg.starts_with("if=") && DISK_DEVICES.iter().any(|disk| device.starts_with(disk))
        });
    if kills_session || targets_disk {
        return true;
    }
    if matches!(exe, "systemctl" | "loginctl")
        && args
            .iter()
            .any(|arg| POWER_ACTIONS.contains(&arg.trim_end_matches(".target")))
        || matches!(exe, "init" | "telinit")
            && matches!(args.first().map(String::as_str), Some("0" | "6"))
        || exe == "launchctl" && args.first().is_some_and(|arg| arg == "reboot")
    {
        return true;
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
            "secureerase",
            "reformat",
            "erasecd",
        ]
        .iter()
        .any(|op| joined.contains(op));
    }
    false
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
