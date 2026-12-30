//! Variables a command line sets: the ones that name a program to run, and the
//! ones that change what later paths mean.

use crate::access::AccessMode;

use super::super::cwd::CwdTracker;
use super::super::destructive::is_ordinary_program;
use super::super::names::{basename, SHELL_BINS};
use super::super::paths::{is_sensitive_read_path, EvalVerdict};
use super::super::shell::{is_env_assignment, Segment};
use super::ShellEvaluator;

/// Variables naming a program, or code loaded by the next command.
const PROGRAM_VARIABLES: &[&str] = &[
    "BASH_ENV",
    "DYLD_INSERT_LIBRARIES",
    "EDITOR",
    "GIT_ASKPASS",
    "GIT_EDITOR",
    "GIT_EXTERNAL_DIFF",
    "GIT_PAGER",
    "GIT_PROXY_COMMAND",
    "GIT_SEQUENCE_EDITOR",
    "GIT_SSH",
    "GIT_SSH_COMMAND",
    "GIT_EXEC_PATH",
    "GIT_CONFIG_COUNT",
    "GIT_CONFIG_GLOBAL",
    "GIT_CONFIG_SYSTEM",
    "GIT_CONFIG_PARAMETERS",
    "LD_PRELOAD",
    "LESSOPEN",
    "MANPAGER",
    "PAGER",
    "PERL5OPT",
    "PROMPT_COMMAND",
    "PYTHONSTARTUP",
    "RUBYOPT",
    "VISUAL",
];

/// Variables the path rules expand from this process, not from the command.
const PATH_VARIABLES: &[&str] = &["HOME", "LOGNAME", "TMPDIR", "USER", "XDG_DATA_HOME"];

/// Variables that change where the next command acts.
const PLACE_VARIABLES: &[&str] = &["CDPATH", "GIT_DIR", "GIT_WORK_TREE", "OLDPWD", "PWD"];

impl ShellEvaluator<'_> {
    /// Variables a segment sets, alone or for the command that follows them.
    pub(super) fn evaluate_assignments(
        &self,
        segment: &Segment,
        tracker: &CwdTracker,
        depth: usize,
    ) -> EvalVerdict {
        let mut ask_user = false;
        let first = segment.words.first().map(String::as_str);
        // `HOME=/x; rm -rf $HOME`: later expansions no longer mean what the
        // path rules think. A prefix only changes what a nested shell expands.
        let outlives_command = matches!(first, None | Some("export" | "declare" | "typeset"))
            || segment
                .words
                .iter()
                .any(|word| SHELL_BINS.contains(&basename(word)) || word == "eval");
        let sets_variable_by_name = matches!(first, Some("for" | "read" | "select" | "unset"))
            && segment
                .words
                .iter()
                .skip(1)
                .any(|word| PATH_VARIABLES.contains(&word.as_str()));
        ask_user |= sets_variable_by_name;

        let prefixed = segment.words.iter().filter(|word| is_env_assignment(word));
        for (key, value) in segment
            .assignments
            .iter()
            .chain(prefixed)
            .filter_map(|word| word.split_once('='))
        {
            if PATH_VARIABLES.contains(&key) && outlives_command {
                ask_user = true;
            }
            if PLACE_VARIABLES.contains(&key) {
                ask_user = true;
            }
            if names_program(key, value) {
                ask_user = true;
                if let verdict @ EvalVerdict::Deny(_) = self.eval_nested(value, tracker, depth) {
                    return verdict;
                }
            }
            if self.access == AccessMode::AutoReview
                && tracker
                    .unique_cwds()
                    .into_iter()
                    .any(|cwd| is_sensitive_read_path(value, cwd, self.ctx))
            {
                ask_user = true;
            }
        }
        EvalVerdict::from_ask(ask_user)
    }
}

fn names_program(key: &str, value: &str) -> bool {
    match key {
        "npm_config_script_shell" => true,
        "SHELL" => !SHELL_BINS.contains(&basename(value.trim())),
        "ENV" | "ZDOTDIR" => value.contains('/'),
        "PS4" => value.contains("$(") || value.contains('`'),
        // A module of the project is code like any other.
        "NODE_OPTIONS" => value.contains("--eval") || value.contains("data:"),
        // `ssh -i <key>` without a command of its own.
        "GIT_SSH_COMMAND" if value.trim().starts_with("ssh ") => {
            value.to_ascii_lowercase().contains("command")
                || value.contains(" -F")
                || value.contains([';', '|', '&', '$', '`'])
        }
        _ if PROGRAM_VARIABLES.contains(&key) => !is_ordinary_program(value),
        _ => false,
    }
}
