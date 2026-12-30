//! `git` invocations: where they act, what they discard, and the programs
//! their options and settings run.

mod losses;
mod programs;

use std::path::{Path, PathBuf};

use crate::access::AccessMode;

use self::losses::{discards_work, is_long};
pub(in super::super) use self::programs::is_ordinary_program;
use self::programs::{runs_program, setting_runs_program};
use super::super::paths::{
    apply_cd, delete_deny_reason, evaluate_write_target, is_inside_workspace_or_tmp,
    resolve_target, resolve_tool_target, EvalVerdict, PathContext, PathEnv,
};
use super::flags::{any_flag, has_short_or_long_flag, positional_args};

struct GitSubcommand<'a> {
    cwd: PathBuf,
    unknown_cwd: bool,
    /// `-c key=value` settings.
    configs: Vec<&'a str>,
    git_dir: Option<&'a str>,
    sub: &'a str,
    rest: &'a [String],
}

impl GitSubcommand<'_> {
    fn alias(&self) -> Option<&str> {
        self.configs.iter().find_map(|setting| {
            let (key, value) = setting.split_once('=')?;
            let name = key.strip_prefix("alias.")?;
            (name == self.sub && !value.starts_with('!')).then_some(value)
        })
    }

    fn cleans_by_default(&self) -> bool {
        self.configs.iter().any(|setting| {
            setting
                .to_ascii_lowercase()
                .starts_with("clean.requireforce=")
        })
    }
}

/// Commands that delete or overwrite the files of the work tree.
fn empties_work_tree(git: &GitSubcommand<'_>) -> bool {
    let forced = has_short_or_long_flag(git.rest, 'f', "--force");
    match git.sub {
        "clean" => {
            (forced || git.cleans_by_default())
                && !has_short_or_long_flag(git.rest, 'n', "--dry-run")
        }
        "rm" => {
            has_short_or_long_flag(git.rest, 'r', "")
                && !git.rest.iter().any(|arg| arg == "--cached")
        }
        "reset" => git.rest.iter().any(|arg| is_long(arg, "--hard", 5)),
        "checkout" | "checkout-index" => forced,
        _ => false,
    }
}

pub(super) fn evaluate_git_command(
    args: &[String],
    access: AccessMode,
    cwd: &Path,
    cwd_unknown: bool,
    ctx: &PathContext<'_>,
) -> EvalVerdict {
    evaluate_git(args, access, cwd, cwd_unknown, ctx, 0)
}

fn evaluate_git(
    args: &[String],
    access: AccessMode,
    cwd: &Path,
    cwd_unknown: bool,
    ctx: &PathContext<'_>,
    depth: usize,
) -> EvalVerdict {
    let Some(git) = git_subcommand(args, cwd, ctx.env) else {
        return EvalVerdict::Allow;
    };
    let unknown = cwd_unknown || git.unknown_cwd;
    // `-c alias.x='clean -fdx' x` runs the alias.
    if let Some(alias) = git.alias().filter(|_| depth == 0) {
        let mut words: Vec<String> = args[..args.len() - git.rest.len() - 1].to_vec();
        words.extend(alias.split_whitespace().map(str::to_owned));
        words.extend_from_slice(git.rest);
        return evaluate_git(&words, access, cwd, cwd_unknown, ctx, 1);
    }
    let mut ask_user = git.configs.iter().any(|setting| {
        let (key, value) = setting.split_once('=').unwrap_or((setting, ""));
        setting_runs_program(key, value)
    }) || runs_program(git.sub, git.rest);

    if empties_work_tree(&git) {
        let dir = git.cwd.to_string_lossy();
        let target = resolve_tool_target(&dir, &git.cwd, ctx.env);
        if let Some(reason) = delete_deny_reason(&target, &dir, ctx.env, true) {
            return EvalVerdict::Deny(reason);
        }
        ask_user |= unknown;
    }
    if git.sub == "worktree" && git.rest.first().is_some_and(|verb| verb == "remove") {
        for dir in positional_args(&git.rest[1..], &[]) {
            let target = resolve_target(dir, &git.cwd, ctx.env);
            if let Some(reason) = delete_deny_reason(&target, dir, ctx.env, true) {
                return EvalVerdict::Deny(reason);
            }
        }
    }
    for output in output_files(git.sub, git.rest)
        .into_iter()
        .chain(created_trees(git.sub, git.rest))
    {
        let target = resolve_target(output, &git.cwd, ctx.env);
        if let Some(denied) =
            evaluate_write_target(&target, output, true, access, ctx).fold(&mut ask_user)
        {
            return denied;
        }
    }
    if access == AccessMode::AutoReview {
        ask_user |= discards_work(git.sub, git.rest)
            || (git.sub == "clean" && git.cleans_by_default())
            || names_existing_file(&git, ctx)
            || acts_outside_workspace(&git, unknown, ctx)
            || git.git_dir.is_some_and(|dir| {
                let target = resolve_target(dir, &git.cwd, ctx.env);
                !is_inside_workspace_or_tmp(&target, ctx, true)
            });
    }
    EvalVerdict::from_ask(ask_user)
}

fn git_subcommand<'a>(
    mut args: &'a [String],
    cwd: &Path,
    env: &PathEnv,
) -> Option<GitSubcommand<'a>> {
    let mut git_cwd = cwd.to_path_buf();
    let mut unknown_cwd = false;
    let mut configs = Vec::new();
    let mut git_dir = None;
    while let Some(arg) = args.first() {
        let next = args.get(1).map(String::as_str);
        let (dir, step) = if arg == "-C" || arg == "--work-tree" {
            (next, 2usize)
        } else {
            let attached = arg
                .strip_prefix("-C")
                .filter(|s| !s.is_empty())
                .or_else(|| arg.strip_prefix("--work-tree="));
            (attached, 1usize)
        };
        if let Some(dir) = dir {
            match apply_cd(Some(dir), &git_cwd, &git_cwd, env) {
                Some(next) => git_cwd = next,
                None => unknown_cwd = true,
            }
            args = &args[step..];
            continue;
        }
        if matches!(arg.as_str(), "-c" | "--git-dir" | "--namespace") {
            match arg.as_str() {
                "-c" => configs.extend(next),
                "--git-dir" => git_dir = next,
                _ => {}
            }
            args = args.get(2..).unwrap_or(&[]);
            continue;
        }
        if let Some(dir) = arg.strip_prefix("--git-dir=") {
            git_dir = Some(dir);
        }
        if arg.starts_with('-') {
            args = &args[1..];
            continue;
        }
        return Some(GitSubcommand {
            cwd: git_cwd,
            unknown_cwd,
            configs,
            git_dir,
            sub: arg.as_str(),
            rest: &args[1..],
        });
    }
    None
}

fn output_files<'a>(sub: &str, rest: &'a [String]) -> Vec<&'a str> {
    let short_output = matches!(sub, "archive" | "format-patch");
    rest.iter()
        .take_while(|arg| *arg != "--")
        .enumerate()
        .filter_map(|(idx, arg)| {
            if let Some(file) = arg
                .strip_prefix("--output=")
                .or_else(|| arg.strip_prefix("--output-directory="))
            {
                return Some(file);
            }
            if sub == "bundle" && idx == 0 && arg == "create" {
                return rest.get(1).map(String::as_str);
            }
            if matches!(arg.as_str(), "--output" | "--output-directory")
                || (short_output && arg == "-o")
            {
                return rest.get(idx + 1).map(String::as_str);
            }
            short_output.then(|| arg.strip_prefix("-o")).flatten()
        })
        .collect()
}

/// Directories `clone`, `init` and `worktree add` fill.
fn created_trees<'a>(sub: &str, rest: &'a [String]) -> Vec<&'a str> {
    let operands = positional_args(
        rest,
        &[
            "-b", "-B", "--branch", "--depth", "-o", "--origin", "--reason",
        ],
    );
    let skipped = match sub {
        "init" => 0,
        "clone" => 1,
        "worktree" if operands.first() == Some(&"add") => {
            // A sibling checkout is where worktrees usually go.
            return operands
                .into_iter()
                .skip(1)
                .take(1)
                .filter(|dir| {
                    dir.strip_prefix("../")
                        .is_none_or(|sibling| sibling.starts_with(['.', '/']))
                })
                .collect();
        }
        _ => return Vec::new(),
    };
    operands.into_iter().skip(skipped).collect()
}

/// `git checkout src/a.rs` restores a file, unlike `git checkout main`.
fn names_existing_file(git: &GitSubcommand<'_>, ctx: &PathContext<'_>) -> bool {
    if git.sub != "checkout" || any_flag(git.rest, &[], |arg| matches!(arg, "-b" | "--orphan")) {
        return false;
    }
    positional_args(git.rest, &[]).into_iter().any(|operand| {
        let extension = operand
            .rsplit('/')
            .next()
            .and_then(|name| name.rsplit_once('.'));
        operand.contains(['*', '?'])
            || extension.is_some_and(|(stem, extension)| {
                !stem.is_empty()
                    && extension.len() <= 5
                    && extension.starts_with(|c: char| c.is_ascii_alphabetic())
            })
            || resolve_target(operand, &git.cwd, ctx.env)
                .path
                .is_some_and(|path| path.exists())
    })
}

fn acts_outside_workspace(git: &GitSubcommand<'_>, unknown: bool, ctx: &PathContext<'_>) -> bool {
    let mutates = matches!(
        git.sub,
        "add"
            | "am"
            | "apply"
            | "branch"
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
            | "tag"
            | "update-ref"
            | "worktree"
    );
    if git.sub == "config" {
        return any_flag(git.rest, &[], |arg| matches!(arg, "--global" | "--system"))
            && positional_args(git.rest, &[]).len() >= 2;
    }
    // Listing branches, tags, stashes or worktrees changes nothing.
    let first = git.rest.first().map_or("", String::as_str);
    let lists = match git.sub {
        "branch" | "tag" => {
            positional_args(git.rest, &[]).is_empty()
                || matches!(
                    first,
                    "-l" | "--list" | "--contains" | "--points-at" | "--merged"
                )
        }
        "stash" => matches!(first, "list" | "show"),
        "worktree" => first == "list",
        _ => false,
    };
    let reads_anywhere = git.sub == "grep" && git.rest.iter().any(|arg| arg == "--no-index");
    if (!mutates && !reads_anywhere) || lists {
        return false;
    }
    let dir = git.cwd.to_string_lossy();
    unknown || !is_inside_workspace_or_tmp(&resolve_tool_target(&dir, &git.cwd, ctx.env), ctx, true)
}
