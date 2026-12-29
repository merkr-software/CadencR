//! Hard-deny checks for destructive shell commands, protected writes (`cp`,
//! `tee`, `truncate`, `sqlite3`, `dd`, `sed -i`), disk wipes, and flag parsing.

use std::path::{Path, PathBuf};

use super::paths::{apply_cd, catastrophic_delete_reason, protected_write_reason, PathEnv};
use super::scripts::{hard_deny_inline_script_body, inline_script_body, is_script_runner};

pub(super) const DELETE_BINS: &[&str] = &[
    "rm",
    "rmdir",
    "unlink",
    "shred",
    "srm",
    "trash",
    "trash-put",
];

const DISK_WIPE_BINS: &[&str] = &[
    "mkfs", "newfs", "fdisk", "parted", "wipefs", "gdisk", "sfdisk",
];
const POWER_BINS: &[&str] = &["shutdown", "reboot", "halt", "poweroff"];

pub(super) fn hard_deny_destructive_cmd(
    exe: &str,
    args: &[String],
    cwd: &Path,
    env: &PathEnv,
) -> Option<String> {
    if DELETE_BINS.contains(&exe) {
        return check_delete_targets(args, cwd, env);
    }
    if exe == "gio"
        && args
            .first()
            .is_some_and(|sub| matches!(sub.as_str(), "trash" | "remove"))
    {
        return check_delete_targets(&args[1..], cwd, env);
    }
    if exe == "mv" {
        return hard_deny_mv(args, cwd, env);
    }
    if let Some(reason) = hard_deny_protected_write_cmd(exe, args, cwd, env) {
        return Some(reason);
    }
    if exe == "rsync"
        && args
            .iter()
            .any(|arg| arg == "--del" || arg.starts_with("--delete"))
    {
        let targets = positional_args(
            args,
            &[
                "-e",
                "--rsh",
                "--exclude",
                "--include",
                "--filter",
                "--exclude-from",
                "--include-from",
            ],
        );
        if let Some(dest) = targets.last() {
            return catastrophic_delete_reason(dest, cwd, env);
        }
    }
    if exe == "git" {
        return hard_deny_git(args, cwd, env);
    }
    if matches!(exe, "chmod" | "chown") && has_recursive_flag(args) {
        return hard_deny_recursive_perm(exe, args, cwd, env);
    }
    if is_script_runner(exe) {
        if let Some(code) = inline_script_body(exe, args) {
            return hard_deny_inline_script_body(exe, code, env);
        }
    }
    None
}

fn hard_deny_mv(args: &[String], cwd: &Path, env: &PathEnv) -> Option<String> {
    let target_dir = extract_target_directory(args);
    let rest = positional_args(args, &["-t", "--target-directory"]);
    let (sources, dest): (&[&str], Option<&str>) = match target_dir {
        Some(dir) => (&rest, Some(dir)),
        None => {
            let split = rest.len().saturating_sub(1);
            (&rest[..split], rest.last().copied())
        }
    };
    for src in sources {
        if let Some(reason) = catastrophic_delete_reason(src, cwd, env) {
            return Some(reason);
        }
    }
    let dest = dest?;
    if dest == "/dev/null" {
        return Some("moving files into `/dev/null` is forbidden".to_owned());
    }
    protected_write_reason(dest, cwd, env)
}

fn extract_target_directory(args: &[String]) -> Option<&str> {
    for (idx, arg) in args.iter().enumerate() {
        if arg == "--" {
            break;
        }
        if matches!(arg.as_str(), "-t" | "--target-directory") {
            return args.get(idx + 1).map(String::as_str);
        }
        if let Some(dir) = arg.strip_prefix("--target-directory=") {
            return Some(dir);
        }
    }
    None
}

fn hard_deny_protected_write_cmd(
    exe: &str,
    args: &[String],
    cwd: &Path,
    env: &PathEnv,
) -> Option<String> {
    match exe {
        "cp" | "install" => {
            let dest = extract_target_directory(args).or_else(|| {
                positional_args(args, &["-t", "--target-directory", "-m", "-o", "-g"])
                    .last()
                    .copied()
            })?;
            protected_write_reason(dest, cwd, env)
        }
        "tee" | "truncate" | "sqlite3" => {
            let value_flags: &[&str] = match exe {
                "truncate" => &["-s", "--size", "-r", "--reference"],
                "sqlite3" => &["-cmd", "-init", "-separator", "-newline", "-nullvalue"],
                _ => &[],
            };
            positional_args(args, value_flags)
                .into_iter()
                .find_map(|target| protected_write_reason(target, cwd, env))
        }
        "dd" => args.iter().find_map(|arg| {
            arg.strip_prefix("of=")
                .and_then(|dest| protected_write_reason(dest, cwd, env))
        }),
        "sed"
            if args
                .iter()
                .any(|arg| arg == "-i" || arg.starts_with("-i") || arg == "--in-place") =>
        {
            positional_args(args, &["-e", "-f", "--expression", "--file"])
                .into_iter()
                .find_map(|target| protected_write_reason(target, cwd, env))
        }
        _ => None,
    }
}

fn hard_deny_recursive_perm(
    exe: &str,
    args: &[String],
    cwd: &Path,
    env: &PathEnv,
) -> Option<String> {
    let has_reference = args
        .iter()
        .any(|arg| arg == "--reference" || arg.starts_with("--reference="));
    let mut skip_mode = !has_reference;
    let mut literal = false;
    for arg in args {
        if !literal && arg == "--" {
            literal = true;
            continue;
        }
        if !literal && arg.starts_with("--") {
            continue;
        }
        if !literal && exe == "chmod" && is_symbolic_chmod_mode(arg) {
            skip_mode = false;
            continue;
        }
        if !literal && arg.starts_with('-') && arg.len() > 1 {
            continue;
        }
        if skip_mode {
            skip_mode = false;
            continue;
        }
        if catastrophic_delete_reason(arg, cwd, env).is_some() {
            return Some(format!(
                "recursive `{exe}` on protected path `{arg}` is forbidden"
            ));
        }
    }
    None
}

fn is_symbolic_chmod_mode(arg: &str) -> bool {
    arg.len() >= 2
        && arg.starts_with('-')
        && arg[1..]
            .bytes()
            .all(|b| matches!(b, b'r' | b'w' | b'x' | b'X' | b's' | b't'))
}

fn check_delete_targets(args: &[String], cwd: &Path, env: &PathEnv) -> Option<String> {
    positional_args(args, &[])
        .into_iter()
        .find_map(|target| catastrophic_delete_reason(target, cwd, env))
}

fn hard_deny_git(args: &[String], cwd: &Path, env: &PathEnv) -> Option<String> {
    let (git_cwd, sub, rest) = git_subcommand(args, cwd, env)?;
    if sub == "clean" && has_short_or_long_flag(rest, 'f', "--force") {
        let dir_str = git_cwd.to_string_lossy();
        return catastrophic_delete_reason(&dir_str, &git_cwd, env);
    }
    None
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
) -> Option<(PathBuf, &'a str, &'a [String])> {
    let mut git_cwd = cwd.to_path_buf();
    while let Some(arg) = args.first() {
        if arg == "-C" || arg == "--work-tree" {
            if let Some(dir) = args.get(1) {
                git_cwd = apply_cd(Some(dir), &git_cwd, &git_cwd, env);
                args = &args[2..];
                continue;
            }
        }
        if let Some(dir) = arg
            .strip_prefix("-C")
            .filter(|s| !s.is_empty())
            .or_else(|| arg.strip_prefix("--work-tree="))
        {
            git_cwd = apply_cd(Some(dir), &git_cwd, &git_cwd, env);
            args = &args[1..];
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
        return Some((git_cwd, arg.as_str(), &args[1..]));
    }
    None
}

pub(super) fn find_roots(args: &[String]) -> Vec<&str> {
    let mut idx = 0;
    while let Some(arg) = args.get(idx) {
        if matches!(arg.as_str(), "-H" | "-L" | "-P") || arg.starts_with("-O") {
            idx += 1;
            continue;
        }
        if arg == "-D" || arg == "-f" {
            idx += 2;
            continue;
        }
        break;
    }
    args[idx..]
        .iter()
        .take_while(|arg| !arg.starts_with('-') && !matches!(arg.as_str(), "!" | "(" | ")"))
        .map(String::as_str)
        .collect()
}

pub(super) fn positional_args<'a>(args: &'a [String], value_flags: &[&str]) -> Vec<&'a str> {
    let mut out = Vec::new();
    let mut literal = false;
    let mut idx = 0;
    while idx < args.len() {
        let arg = &args[idx];
        if literal {
            out.push(arg.as_str());
            idx += 1;
            continue;
        }
        if arg == "--" {
            literal = true;
            idx += 1;
            continue;
        }
        if value_flags.contains(&arg.as_str()) {
            idx += 2;
            continue;
        }
        if arg.starts_with('-') && arg.len() > 1 {
            idx += 1;
            continue;
        }
        out.push(arg.as_str());
        idx += 1;
    }
    out
}

pub(super) fn has_recursive_flag(args: &[String]) -> bool {
    has_short_or_long_flag(args, 'r', "--recursive")
        || has_short_or_long_flag(args, 'R', "--recursive")
}

pub(super) fn has_short_or_long_flag(args: &[String], short: char, long: &str) -> bool {
    for arg in args {
        if arg == "--" {
            break;
        }
        if arg == long
            || (arg.starts_with('-') && !arg.starts_with("--") && arg[1..].contains(short))
        {
            return true;
        }
    }
    false
}

pub(super) fn args_mention_admin_privileges(args: &[String]) -> bool {
    args.join(" ")
        .to_ascii_lowercase()
        .contains("administrator privileges")
}

pub(super) fn basename(executable: &str) -> &str {
    executable.rsplit('/').next().unwrap_or(executable)
}
