//! Inline script inspection (`python -c`, `node -e`, `bun -e`, heredocs): the
//! files the code changes, the processes it starts, and the fallback scan of
//! shell text that does not parse.

mod calls;
mod loose;
mod source;
mod spawn;
mod targets;
mod values;

use std::path::Path;

use crate::access::AccessMode;

use self::calls::file_changes;
use self::loose::may_change_files;
pub(super) use self::loose::only_substitutes;
pub(super) use self::source::Source;
use self::source::{contains_word, word_positions};
pub(super) use self::spawn::{spawned_commands, starts_processes};
use self::targets::{
    cadencr_database, evaluate_file_changes, names_secret, path_literals, protected_literal, Place,
};
use self::values::Values;
use super::names::PRIV_ESC_BINS;
use super::paths::{EvalVerdict, PathContext};

/// Evaluate an inline script body: protected writes and deletes, and changes
/// whose targets the code does not establish.
pub(super) fn evaluate_inline_script(
    exe: &str,
    source: &Source<'_>,
    extra_args: &[String],
    access: AccessMode,
    cwd: &Path,
    cwd_unknown: bool,
    ctx: &PathContext<'_>,
) -> EvalVerdict {
    let raw = source.raw.to_ascii_lowercase();
    if let Some(reason) = system_script_deny_reason(exe, &raw) {
        return EvalVerdict::Deny(reason);
    }
    let spawns = starts_processes(source, exe);
    let place = Place {
        access,
        cwd,
        cwd_unknown: cwd_unknown || source.lower.contains("chdir("),
        ctx,
    };
    let Some(mut paths) = path_literals(source.raw, &source.literals, ctx.env) else {
        return EvalVerdict::AskUser;
    };
    paths.extend(extra_args.iter().cloned());
    if signals_everything(&source.lower) {
        return EvalVerdict::Deny("killing every process is forbidden".to_owned());
    }
    let mut ask_user = spawns
        || (access == AccessMode::AutoReview
            && (names_secret(&paths, &place) || completes_secret(source)))
        // A raw Apple event says nothing of what it does.
        || (exe == "osascript" && (raw.contains('\u{ab}') || raw.contains("loginwindow")));

    let changes_files = if source.is_precise() {
        let values = Values::new(source, extra_args);
        let changes = file_changes(source, &values);
        if let Some(denied) =
            evaluate_file_changes(&changes, source, &values, &place).fold(&mut ask_user)
        {
            return denied;
        }
        changes.unknown || !changes.targets.is_empty()
    } else {
        let changes_files = may_change_files(source, exe);
        if changes_files {
            ask_user = true;
            if let Some(reason) = protected_literal(&paths, &place) {
                return EvalVerdict::Deny(reason);
            }
        }
        changes_files
    };
    if changes_files || spawns {
        if let Some(reason) = cadencr_database(&paths, &place) {
            return EvalVerdict::Deny(reason);
        }
    }
    EvalVerdict::from_ask(ask_user)
}

/// `home + "/.ssh/id_rsa"`: the directory is computed, the secret is written.
fn completes_secret(source: &Source<'_>) -> bool {
    const SECRETS: &[&str] = &[
        ".ssh/",
        ".aws/",
        ".gnupg/",
        ".kube/",
        ".netrc",
        ".git-credentials",
        ".npmrc",
        ".pypirc",
    ];
    source.literals.iter().any(|literal| {
        let value = literal
            .value
            .trim_start_matches("~")
            .trim_start_matches('/');
        SECRETS.iter().any(|secret| value.starts_with(secret))
    }) || (!source.is_precise()
        && SECRETS
            .iter()
            .any(|secret| source.raw.contains(&format!("/{secret}"))))
}

/// `os.kill(-1, 9)`, `kill 9, -1`.
fn signals_everything(lower: &str) -> bool {
    word_positions(lower, "kill").any(|at| {
        let call: String = lower[at + 4..]
            .chars()
            .take_while(|c| !matches!(c, '\n' | ';'))
            .filter(|c| !c.is_whitespace())
            .take(24)
            .collect();
        call.starts_with("(-1,") || call.trim_end_matches(')').ends_with(",-1")
    })
}

/// AppleScript that asks for an administrator, or ends the session.
fn system_script_deny_reason(exe: &str, lower: &str) -> Option<String> {
    if exe != "osascript" {
        return None;
    }
    if lower.contains("administrator privileges") || lower.contains("administratorprivileges") {
        return Some("privilege escalation inside `osascript` is forbidden".to_owned());
    }
    ["restart", "shut down", "shutdown", "log out"]
        .iter()
        .any(|action| {
            [format!("to {action}"), format!("{action}()")]
                .iter()
                .any(|call| lower.contains(call))
        })
        .then(|| "ending the user's session is forbidden".to_owned())
}

pub(super) fn raw_fallback_hard_deny(script: &str) -> Option<String> {
    let lower = script.to_ascii_lowercase();
    for &bin in PRIV_ESC_BINS {
        if bin == "su" {
            continue;
        }
        if contains_word(&lower, bin) {
            return Some(format!(
                "privilege escalation (`{bin}`) is forbidden in Antigravity access modes"
            ));
        }
    }
    None
}
