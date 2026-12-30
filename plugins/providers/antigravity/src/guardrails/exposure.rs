//! What a command reads or reaches beyond the targets `destructive` extracts:
//! credentials, CadencR's database, and paths outside the workspace.

use std::path::Path;

use crate::access::AccessMode;

use super::destructive::{
    changes_operands, has_short_or_long_flag, positional_args, runs_hidden_program,
};
use super::names::{DELETE_BINS, MUTATION_BINS, READ_ONLY_BINS, TRANSFER_BINS};
use super::paths::{
    apply_cd, contains_secrets, delete_deny_reason, is_inside_workspace_or_tmp,
    is_sensitive_read_path, resolve_target, PathContext,
};

/// Commands with their own rules, or whose slash arguments are not local paths.
const REMOTE_BINS: &[&str] = &["gh", "glab", "git", "kubectl", "helm"];

const CONTAINER_BINS: &[&str] = &["docker", "podman", "nerdctl"];

/// System locations any program may use without telling anything about its reach.
const SYSTEM_ROOTS: &[&str] = &[
    "/usr",
    "/bin",
    "/sbin",
    "/System",
    "/dev",
    "/opt/homebrew",
    "/opt/local",
];

pub(super) struct Invocation<'a> {
    pub(super) bin: &'a str,
    pub(super) exe: &'a str,
    pub(super) args: &'a [String],
    pub(super) read_redirects: &'a [String],
    pub(super) cwd: &'a Path,
    pub(super) cwd_unknown: bool,
    /// The command reads the output of another one.
    pub(super) piped: bool,
}

pub(super) fn needs_confirmation(
    call: &Invocation<'_>,
    access: AccessMode,
    ctx: &PathContext<'_>,
) -> bool {
    if CONTAINER_BINS.contains(&call.exe) {
        return container_needs_confirmation(call, access, ctx);
    }
    let paths = path_candidates(call.args);
    let mut names_secret = names_secret(call, ctx);
    if access == AccessMode::AutoReview {
        names_secret |= reads_tree_with_secrets(call, ctx);
        return names_secret || reaches_outside_workspace(call, &paths, ctx);
    }
    names_secret && sends_or_changes_operands(call)
}

/// Whether an operand, an option or an input of the command is a secret.
pub(super) fn names_secret(call: &Invocation<'_>, ctx: &PathContext<'_>) -> bool {
    path_candidates(call.args)
        .into_iter()
        .chain(call.read_redirects.iter().map(String::as_str))
        .any(|path| is_sensitive_read_path(path, call.cwd, ctx))
}

/// Full Access reads anything, but a command that may send or change a secret
/// is confirmed.
fn sends_or_changes_operands(call: &Invocation<'_>) -> bool {
    match call.exe {
        "rsync" => call.args.iter().any(|arg| arg.contains(':')),
        "git" | "ssh" => false,
        "sqlite3" => !call
            .args
            .iter()
            .any(|arg| arg.trim_start_matches('-') == "readonly"),
        // `gh gist create`, `gh release upload`.
        "gh" => call
            .args
            .iter()
            .any(|arg| matches!(arg.as_str(), "create" | "upload" | "edit" | "set")),
        exe => ![READ_ONLY_BINS, MUTATION_BINS, DELETE_BINS]
            .iter()
            .any(|known| known.contains(&exe)),
    }
}

/// Whether a command, with these options, leaves its operands unchanged.
pub(super) fn only_reads(exe: &str, args: &[String]) -> bool {
    READ_ONLY_BINS.contains(&exe) && !changes_operands(exe, args) && !runs_hidden_program(exe, args)
}

/// Every argument part that can be a path: operands, `--opt=path`, `-Xpath`,
/// `key=path` and `@path`.
fn path_candidates(args: &[String]) -> Vec<&str> {
    let mut out = Vec::new();
    for arg in args {
        let value = arg.split_once('=').map(|(_, value)| value);
        // The value stuck to a cluster of short options: `-sT/path`.
        let attached = arg
            .strip_prefix('-')
            .filter(|rest| !rest.starts_with('-'))
            .and_then(|rest| rest.find(['/', '~', '$', '@']).map(|at| &rest[at..]))
            .filter(|rest| is_explicit_path(rest) || rest.starts_with('@'));
        let operand = (!arg.starts_with('-')).then_some(arg.as_str());
        for candidate in [operand, value, attached].into_iter().flatten() {
            out.push(candidate);
            if let Some((_, file)) = candidate.split_once('@') {
                out.push(file);
            }
            out.extend(candidate.strip_prefix("file://"));
        }
    }
    out.retain(|path| !path.is_empty() && !path.contains('\n'));
    out
}

/// Whether a word is a path that can leave the working directory.
pub(super) fn is_explicit_path(word: &str) -> bool {
    word.starts_with(['/', '~', '$'])
        || word == ".."
        || word.starts_with("../")
        || word.contains("/../")
}

fn reads_tree_with_secrets(call: &Invocation<'_>, ctx: &PathContext<'_>) -> bool {
    let recursive_flag = || {
        has_short_or_long_flag(call.args, 'r', "--recursive")
            || has_short_or_long_flag(call.args, 'R', "--dereference-recursive")
            || call.args.iter().any(|arg| arg.contains("recurse"))
    };
    let mut operands = positional_args(call.args, &["-d", "--directories"]);
    let searches = match call.exe {
        "rg" | "ag" | "ack" => true,
        "grep" | "egrep" | "fgrep" => recursive_flag(),
        _ => false,
    };
    if searches {
        let has_pattern_option = call.args.iter().any(|arg| {
            arg == "--files"
                || arg.starts_with("--regexp")
                || arg.starts_with("--file=")
                || (arg.starts_with("-e") || arg.starts_with("-f"))
        });
        let roots = &operands[usize::from(!has_pattern_option).min(operands.len())..];
        if roots.is_empty() {
            return !call.piped && !call.cwd_unknown && contains_secrets(".", call.cwd, ctx);
        }
        return roots
            .iter()
            .any(|root| contains_secrets(root, call.cwd, ctx));
    }
    let copies_trees = match call.exe {
        "tar" | "zip" | "7z" | "rsync" | "ditto" => true,
        "cp" | "scp" => recursive_flag() || has_short_or_long_flag(call.args, 'a', "--archive"),
        "diff" => recursive_flag(),
        _ => false,
    };
    // `tar c --directory=$HOME .ssh`.
    let mut cwd = call.cwd.to_path_buf();
    if call.exe == "tar" {
        for (idx, arg) in call.args.iter().enumerate() {
            let directory = match arg.as_str() {
                "-C" | "--directory" => call.args.get(idx + 1).map(String::as_str),
                _ => arg
                    .strip_prefix("--directory=")
                    .or_else(|| arg.strip_prefix("-C")),
            };
            if let Some(next) = directory.and_then(|dir| apply_cd(Some(dir), &cwd, &cwd, ctx.env)) {
                operands.push(directory.unwrap_or("."));
                cwd = next;
            }
        }
    }
    copies_trees
        && operands.iter().any(|operand| {
            contains_secrets(operand, &cwd, ctx) || is_sensitive_read_path(operand, &cwd, ctx)
        })
}

fn reaches_outside_workspace(call: &Invocation<'_>, paths: &[&str], ctx: &PathContext<'_>) -> bool {
    if runs_program_outside(call, ctx) {
        return true;
    }
    let has_own_rules = [
        READ_ONLY_BINS,
        MUTATION_BINS,
        DELETE_BINS,
        TRANSFER_BINS,
        REMOTE_BINS,
    ]
    .iter()
    .any(|known| known.contains(&call.exe));
    if has_own_rules {
        return false;
    }
    let cwd = call.cwd.to_string_lossy();
    (!call.cwd_unknown && is_outside(&cwd, call.cwd, ctx))
        || paths
            .iter()
            .any(|path| is_explicit_path(path) && is_outside(path, call.cwd, ctx))
}

/// A program of the user's home that no `bin` directory exposes is a script
/// like any other.
fn runs_program_outside(call: &Invocation<'_>, ctx: &PathContext<'_>) -> bool {
    if !call.bin.contains('/') {
        return false;
    }
    let target = resolve_target(call.bin, call.cwd, ctx.env);
    let exposed = target
        .path
        .as_deref()
        .and_then(Path::parent)
        .and_then(Path::file_name)
        .is_some_and(|dir| matches!(dir.to_str(), Some("bin" | ".bin" | "shims" | "MacOS")));
    !exposed && !call.cwd_unknown && is_outside(call.bin, call.cwd, ctx)
}

fn is_outside(path: &str, cwd: &Path, ctx: &PathContext<'_>) -> bool {
    let target = resolve_target(path, cwd, ctx.env);
    // Loops and scripts pass variables all the time: only known paths count.
    let Some(resolved) = target.path.as_deref() else {
        return false;
    };
    // `/api` and `//app:lib` are routes and labels.
    if path.starts_with("//") || !starts_in_a_real_directory(resolved, ctx) {
        return false;
    }
    let is_system = !resolved.starts_with("/usr/local")
        && SYSTEM_ROOTS.iter().any(|root| resolved.starts_with(root));
    !is_system && !is_inside_workspace_or_tmp(&target, ctx, true)
}

/// Top-level directories of macOS and Linux.
const TOP_DIRECTORIES: &[&str] = &[
    "Applications",
    "Library",
    "System",
    "Users",
    "Volumes",
    "bin",
    "boot",
    "cores",
    "dev",
    "etc",
    "home",
    "lib",
    "media",
    "mnt",
    "nix",
    "opt",
    "private",
    "proc",
    "root",
    "run",
    "sbin",
    "srv",
    "sys",
    "tmp",
    "usr",
    "var",
];

fn starts_in_a_real_directory(path: &Path, ctx: &PathContext<'_>) -> bool {
    ctx.env.is_in_home(path)
        || path.components().nth(1).is_none_or(|first| {
            let known = first
                .as_os_str()
                .to_str()
                .is_some_and(|name| TOP_DIRECTORIES.contains(&name));
            known || Path::new("/").join(first).exists()
        })
}

/// Only the host side of a container's mounts reaches this machine.
fn container_needs_confirmation(
    call: &Invocation<'_>,
    access: AccessMode,
    ctx: &PathContext<'_>,
) -> bool {
    let privileged = call.args.iter().any(|arg| {
        matches!(
            arg.as_str(),
            "--privileged" | "--pid=host" | "--privileged=true"
        ) || arg.starts_with("--cap-add")
            || arg.starts_with("--device")
    });
    if privileged {
        return true;
    }
    let runs_container = call
        .args
        .iter()
        .any(|arg| matches!(arg.as_str(), "run" | "exec" | "create"));
    let hosts = mounted_hosts(call.args);
    if hosts.iter().any(|host| {
        let target = resolve_target(host, call.cwd, ctx.env);
        contains_secrets(host, call.cwd, ctx)
            || is_sensitive_read_path(host, call.cwd, ctx)
            // The container could delete what no command here may.
            || delete_deny_reason(&target, host, ctx.env, true).is_some()
    }) {
        return true;
    }
    if access != AccessMode::AutoReview {
        return false;
    }
    let paths = if runs_container {
        hosts
    } else {
        path_candidates(call.args)
    };
    paths
        .iter()
        .any(|path| is_explicit_path(path) && is_outside(path, call.cwd, ctx))
}

fn mounted_hosts(args: &[String]) -> Vec<&str> {
    let mut out = Vec::new();
    for (idx, arg) in args.iter().enumerate() {
        let next = || args.get(idx + 1).map(String::as_str);
        let volume = match arg.as_str() {
            "-v" | "--volume" => next(),
            _ => arg.strip_prefix("--volume=").or_else(|| {
                // `-v/:/host`, `-v=/:/host`, `-itv /:/host`.
                let cluster = arg
                    .strip_prefix('-')
                    .filter(|rest| !rest.starts_with('-'))?;
                let at = cluster.find('v')?;
                let flags_only = cluster[..at].bytes().all(|b| b.is_ascii_alphabetic());
                match cluster[at + 1..].trim_start_matches('=') {
                    _ if !flags_only => None,
                    "" => next(),
                    attached => Some(attached),
                }
            }),
        };
        out.extend(volume.and_then(|spec| spec.split(':').next()));
        let mount = match arg.as_str() {
            "--mount" => next(),
            _ => arg.strip_prefix("--mount="),
        };
        out.extend(mount.into_iter().flat_map(|spec| {
            spec.split(',').filter_map(|field| {
                field
                    .strip_prefix("source=")
                    .or_else(|| field.strip_prefix("src="))
            })
        }));
    }
    out.retain(|host| is_explicit_path(host) || host.starts_with('.'));
    out
}
