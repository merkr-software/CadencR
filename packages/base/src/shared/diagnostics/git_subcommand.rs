//! The subcommand of a failed Git command: the only part of its arguments a
//! diagnostic may carry. It is one of Git's own command names from a fixed
//! list; anything else (an alias, a value, a path) reads as `other`, so no
//! argument, path, branch name or Git output ever reaches telemetry.

/// Git commands the service runs, and their close relatives.
const KNOWN: &[&str] = &[
    "add",
    "am",
    "apply",
    "archive",
    "blame",
    "branch",
    "cat-file",
    "check-attr",
    "check-ignore",
    "check-ref-format",
    "checkout",
    "cherry-pick",
    "clean",
    "clone",
    "commit",
    "commit-tree",
    "config",
    "describe",
    "diff",
    "diff-files",
    "diff-index",
    "diff-tree",
    "fetch",
    "for-each-ref",
    "gc",
    "grep",
    "hash-object",
    "init",
    "log",
    "ls-files",
    "ls-remote",
    "ls-tree",
    "merge",
    "merge-base",
    "merge-tree",
    "mktree",
    "mv",
    "name-rev",
    "notes",
    "pack-refs",
    "pull",
    "push",
    "read-tree",
    "rebase",
    "reflog",
    "remote",
    "reset",
    "restore",
    "rev-list",
    "rev-parse",
    "revert",
    "rm",
    "show",
    "show-ref",
    "sparse-checkout",
    "stash",
    "status",
    "submodule",
    "switch",
    "symbolic-ref",
    "tag",
    "update-index",
    "update-ref",
    "version",
    "worktree",
    "write-tree",
];

const OTHER: &str = "other";

/// Global options (`git <option> <subcommand>`) whose value is the next
/// argument unless written `--option=value`.
const OPTIONS_WITH_VALUE: &[&str] = &[
    "-C",
    "-c",
    "--attr-source",
    "--config-env",
    "--git-dir",
    "--namespace",
    "--super-prefix",
    "--work-tree",
];

/// A curated Git subcommand name; only [`GitSubcommand::of`] builds one.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct GitSubcommand(&'static str);

impl GitSubcommand {
    /// The subcommand `git <args>` runs, past Git's global options (`-C`,
    /// `-c key=value`, `--no-optional-locks`, `--git-dir=…`). The name comes
    /// from [`KNOWN`], never from `args`.
    pub fn of(args: &[&str]) -> Self {
        let mut rest = args.iter();
        while let Some(arg) = rest.next() {
            if OPTIONS_WITH_VALUE.contains(arg) {
                rest.next();
            } else if !arg.starts_with('-') {
                let known = KNOWN.iter().find(|known| **known == *arg);
                return Self(known.copied().unwrap_or(OTHER));
            }
        }
        Self(OTHER)
    }

    pub fn as_str(self) -> &'static str {
        self.0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn name(args: &[&str]) -> &'static str {
        GitSubcommand::of(args).as_str()
    }

    #[test]
    fn finds_the_subcommand_past_global_options() {
        assert_eq!(name(&["status", "--porcelain=v2"]), "status");
        assert_eq!(
            name(&["--no-optional-locks", "diff", "HEAD", "--", "a"]),
            "diff"
        );
        assert_eq!(
            name(&["-c", "commit.gpgsign=false", "commit", "-qm", "msg"]),
            "commit"
        );
        assert_eq!(name(&["-C", "/Users/someone/repo", "log"]), "log");
        assert_eq!(name(&["--git-dir", "status", "rev-parse"]), "rev-parse");
        assert_eq!(name(&["--git-dir=/repo/.git", "-P", "show"]), "show");
        assert_eq!(
            name(&["--config-env", "a.b=ENV", "--work-tree", "push", "fetch"]),
            "fetch"
        );
    }

    #[test]
    fn anything_unlisted_is_other_and_never_echoes_an_argument() {
        for args in [
            &[][..],
            &["--no-optional-locks"],
            &["-c", "alias.slow=!sleep 1"],
            &["slow"],
            &["feature/secret-branch", "status"],
            &["/Users/someone/repo"],
            &["STATUS"],
            &[""],
        ] {
            assert_eq!(name(args), "other", "{args:?}");
        }
    }

    #[test]
    fn every_known_name_is_a_plain_git_command() {
        for known in KNOWN {
            assert_eq!(name(&[known]), *known);
            assert!(
                known.bytes().all(|b| b.is_ascii_lowercase() || b == b'-'),
                "{known}"
            );
        }
        assert!(KNOWN.windows(2).all(|pair| pair[0] < pair[1]), "sorted");
    }
}
