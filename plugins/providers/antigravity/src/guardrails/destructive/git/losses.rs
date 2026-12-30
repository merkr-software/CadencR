//! Git commands that lose uncommitted work, commits or remote history.

use super::super::flags::{any_flag, has_short_or_long_flag, positional_args, value_flag_attached};

const PUSH_VALUE_FLAGS: &[&str] = &[
    "-o",
    "--push-option",
    "--repo",
    "--receive-pack",
    "--exec",
    "--signed",
];

/// Whether `arg` is `long`, possibly shortened as git allows.
pub(super) fn is_long(arg: &str, long: &str, shortest: usize) -> bool {
    arg.len() >= shortest && long.starts_with(arg)
}

/// Commands that lose uncommitted work, commits or remote history.
pub(super) fn discards_work(sub: &str, rest: &[String]) -> bool {
    match sub {
        "push" => push_discards_work(rest),
        "checkout" => checkout_discards_work(rest),
        "branch" | "tag" | "update-ref" | "reflog" | "gc" | "prune" | "filter-repo" => {
            loses_commits(sub, rest)
        }
        _ => loses_changes(sub, rest),
    }
}

fn first_operand(rest: &[String]) -> Option<&str> {
    let first = rest.iter().find(|arg| !arg.starts_with('-'));
    first.map(String::as_str)
}

/// Commands that overwrite or delete files of the working tree.
fn loses_changes(sub: &str, rest: &[String]) -> bool {
    let forces = || has_short_or_long_flag(rest, 'f', "--force");
    match sub {
        "reset" => rest.iter().any(|arg| {
            is_long(arg, "--hard", 4) || is_long(arg, "--merge", 4) || is_long(arg, "--keep", 4)
        }),
        "clean" => forces() && !has_short_or_long_flag(rest, 'n', "--dry-run"),
        "restore" => {
            let staged = has_short_or_long_flag(rest, 'S', "--staged");
            !staged || has_short_or_long_flag(rest, 'W', "--worktree")
        }
        "switch" => {
            forces()
                || any_flag(rest, &[], |arg| {
                    matches!(arg, "--discard-changes" | "-C" | "--force-create")
                })
        }
        "stash" => matches!(first_operand(rest), Some("drop" | "clear")),
        "worktree" => first_operand(rest) == Some("remove") && forces(),
        "checkout-index" => true,
        "read-tree" => rest.iter().any(|arg| arg == "--reset" || arg == "-u"),
        "submodule" => rest
            .iter()
            .any(|arg| matches!(arg.as_str(), "--force" | "-f" | "deinit")),
        "rm" => {
            forces()
                || has_short_or_long_flag(rest, 'r', "")
                    && !rest.iter().any(|arg| arg == "--cached")
        }
        _ => false,
    }
}

/// Commands that make commits unreachable, or delete them.
fn loses_commits(sub: &str, rest: &[String]) -> bool {
    let has = |short, long| has_short_or_long_flag(rest, short, long);
    match sub {
        "branch" => {
            has('D', "")
                || has('M', "")
                || has('C', "")
                || (has('f', "--force")
                    && (positional_args(rest, &[]).len() > 1 || has('d', "--delete")))
        }
        "tag" => has('d', "--delete") || has('f', "--force"),
        "reflog" => matches!(first_operand(rest), Some("expire" | "delete")),
        "gc" => rest.iter().any(|arg| arg.starts_with("--prune")),
        "update-ref" | "prune" | "filter-repo" => true,
        _ => false,
    }
}

fn checkout_discards_work(rest: &[String]) -> bool {
    has_short_or_long_flag(rest, 'f', "--force")
        || rest.iter().any(|arg| {
            matches!(
                arg.as_str(),
                "--" | "." | ":/" | "./" | "--ours" | "--theirs"
            )
        })
        || any_flag(rest, &[], |arg| {
            arg == "-B" || arg.starts_with("--pathspec-from-file")
        })
        // `git checkout <commit> <file>`, but not `-b <new> <start>`.
        || (positional_args(rest, &[]).len() > 1
            && !any_flag(rest, &[], |arg| {
                matches!(arg, "-b" | "-t" | "--track" | "--orphan")
            }))
}

fn push_discards_work(rest: &[String]) -> bool {
    let forces = any_flag(rest, PUSH_VALUE_FLAGS, |arg| {
        [
            "--force",
            "--force-with-lease",
            "--mirror",
            "--delete",
            "--prune",
        ]
        .iter()
        .any(|long| is_long(arg, long, 5))
            || arg.starts_with("--force-with-lease=")
            || (arg.starts_with('-')
                && !arg.starts_with("--")
                && !value_flag_attached(arg, PUSH_VALUE_FLAGS)
                && arg[1..].contains(['f', 'd']))
    });
    forces
        || positional_args(rest, PUSH_VALUE_FLAGS)
            .into_iter()
            .any(|arg| arg.len() > 1 && arg.starts_with(['+', ':']))
}
