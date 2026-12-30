//! One command and its arguments: wrappers removed, then judged by the rules
//! of its name.

use std::path::Path;

use crate::access::AccessMode;

use super::super::cwd::CwdTracker;
use super::super::destructive::{
    args_mention_admin_privileges, evaluate_mutations, is_disk_wipe_command, positional_args,
    runs_hidden_program,
};
use super::super::exposure::{names_secret, needs_confirmation, Invocation};
use super::super::names::{basename, is_known_command, ACCOUNT_BINS, PRIV_ESC_BINS};
use super::super::paths::{expand_word, has_shell_expansion, EvalVerdict};
use super::super::shell::Segment;
use super::super::wrappers::{unwrap_command, Unwrapped};
use super::{CwdEffect, EvalFrame, ShellEvaluator, MAX_ARGUMENTS, MAX_NESTING_DEPTH};

impl ShellEvaluator<'_> {
    pub(super) fn evaluate_argv(
        &self,
        words: &[String],
        segment: Option<&Segment>,
        frame: EvalFrame<'_>,
    ) -> (EvalVerdict, CwdEffect) {
        if words.len() > MAX_ARGUMENTS || !self.spend() {
            return (EvalVerdict::AskUser, CwdEffect::None);
        }
        let redirects = segment.map_or(&[][..], |s| s.write_redirects.as_slice());
        if words.is_empty() {
            return (
                self.check_redirect_only(redirects, frame.cwd, frame.unknown),
                CwdEffect::None,
            );
        }
        let mut seg_cwd = frame.cwd.to_path_buf();
        let mut seg_unknown = frame.unknown;
        let Some(unwrapped) = unwrap_command(
            words,
            &mut seg_cwd,
            frame.prev_cwd,
            &mut seg_unknown,
            self.ctx.env,
        ) else {
            return (
                self.check_redirect_only(redirects, &seg_cwd, seg_unknown),
                CwdEffect::None,
            );
        };
        let seg_frame = EvalFrame {
            cwd: &seg_cwd,
            prev_cwd: frame.prev_cwd,
            unknown: seg_unknown,
            ..frame
        };
        match unwrapped {
            Unwrapped::Command(bin, args) => {
                self.evaluate_unwrapped_command(bin, args, segment, seg_frame)
            }
            Unwrapped::OwnedCommand(owned) => {
                if frame.depth >= MAX_NESTING_DEPTH {
                    return (EvalVerdict::AskUser, CwdEffect::None);
                }
                self.evaluate_argv(&owned, segment, seg_frame.deeper())
            }
            Unwrapped::Introspection => (
                self.check_redirect_only(redirects, &seg_cwd, seg_unknown),
                CwdEffect::None,
            ),
            Unwrapped::AmbiguousSplit(script) => {
                let sub = CwdTracker::from_frame(&seg_cwd, frame.prev_cwd, seg_unknown);
                let verdict = match self.eval_nested(&script, &sub, frame.depth) {
                    EvalVerdict::Deny(reason) => EvalVerdict::Deny(reason),
                    _ => EvalVerdict::AskUser,
                };
                (verdict, CwdEffect::None)
            }
            Unwrapped::ShellText(script) => {
                let sub = CwdTracker::from_frame(&seg_cwd, frame.prev_cwd, seg_unknown);
                (
                    self.eval_nested(&script, &sub, frame.depth),
                    CwdEffect::None,
                )
            }
            Unwrapped::Ambiguous => (
                self.deny_any_suffix(&words[1..], frame.deeper())
                    .unwrap_or(EvalVerdict::AskUser),
                CwdEffect::None,
            ),
        }
    }

    fn evaluate_unwrapped_command(
        &self,
        bin: &str,
        args: &[String],
        segment: Option<&Segment>,
        frame: EvalFrame<'_>,
    ) -> (EvalVerdict, CwdEffect) {
        if bin.is_empty() || is_dynamic_command(bin) {
            return self.evaluate_dynamic_command(bin, args, segment, frame);
        }
        let redirects = segment.map_or(&[][..], |s| s.write_redirects.as_slice());
        let exe = basename(bin);
        if let Some(reason) = hard_deny_executable(bin, exe, args) {
            return (EvalVerdict::Deny(reason), CwdEffect::None);
        }
        let call = Invocation {
            bin,
            exe,
            args,
            read_redirects: segment.map_or(&[][..], |s| s.read_redirects.as_slice()),
            cwd: frame.cwd,
            cwd_unknown: frame.unknown,
            piped: frame.piped,
        };
        // `ssh -i <key>` uses the key, it does not send it.
        if !matches!(exe, "ssh" | "scp" | "sftp") && names_secret(&call, self.ctx) {
            self.flows.note_secret();
        }
        self.flows
            .note_command(exe, args, redirects, frame.cwd, self.ctx.env);
        let mut ask_user = needs_confirmation(&call, self.access, self.ctx)
            || runs_hidden_program(exe, args)
            || self
                .flows
                .runs_a_download(bin, exe, args, frame.cwd, self.ctx.env)
            || evaluates_its_text(exe, args, segment);
        if !is_known_command(exe) && !self.functions.borrow().contains(bin) {
            if let Some(denied) = self.deny_any_suffix(args, frame) {
                return (denied, CwdEffect::None);
            }
            // A path is a program of the project, or was judged by its place.
            ask_user |= self.access == AccessMode::AutoReview
                && (!bin.contains('/') || bin.starts_with("/usr/"));
        }

        let mutations = evaluate_mutations(
            exe,
            args,
            redirects,
            self.access,
            frame.cwd,
            frame.unknown,
            self.ctx,
        );
        if let Some(denied) = mutations.fold(&mut ask_user) {
            return (denied, CwdEffect::None);
        }
        let (verdict, cwd_effect) = self.evaluate_by_name(exe, args, segment, frame);
        if let Some(denied) = verdict.fold(&mut ask_user) {
            return (denied, CwdEffect::None);
        }
        (EvalVerdict::from_ask(ask_user), cwd_effect)
    }

    /// The rules of commands that move, search or run other commands.
    fn evaluate_by_name(
        &self,
        exe: &str,
        args: &[String],
        segment: Option<&Segment>,
        frame: EvalFrame<'_>,
    ) -> (EvalVerdict, CwdEffect) {
        let verdict = match exe {
            "find" => self.evaluate_find(args, frame),
            "fd" => self.evaluate_fd(args, frame),
            "sqlite3" => self.evaluate_sqlite(args, segment, frame),
            "cd" | "pushd" => return enter_directory(exe, args),
            "popd" => return (EvalVerdict::Allow, CwdEffect::Popd),
            _ => match self.evaluate_code_runner(exe, args, segment, frame) {
                Some(judged) => return judged,
                None => self.evaluate_launcher(exe, args, segment, frame),
            },
        };
        (verdict, CwdEffect::None)
    }

    /// A command whose name is a variable, a substitution or a glob.
    fn evaluate_dynamic_command(
        &self,
        bin: &str,
        args: &[String],
        segment: Option<&Segment>,
        frame: EvalFrame<'_>,
    ) -> (EvalVerdict, CwdEffect) {
        let known = expand_word(bin, self.ctx.env).filter(|name| !is_dynamic_command(name));
        if let Some(name) = known.filter(|_| frame.depth < MAX_NESTING_DEPTH) {
            let mut words = vec![name];
            words.extend_from_slice(args);
            return self.evaluate_argv(&words, segment, frame.deeper());
        }
        let redirects = segment.map_or(&[][..], |s| s.write_redirects.as_slice());
        let redirected = self.check_redirect_only(redirects, frame.cwd, frame.unknown);
        let verdict = if matches!(redirected, EvalVerdict::Deny(_)) {
            redirected
        } else {
            self.deny_any_suffix(args, frame)
                .unwrap_or(EvalVerdict::AskUser)
        };
        (verdict, CwdEffect::None)
    }

    fn check_redirect_only(&self, redirects: &[String], cwd: &Path, unknown: bool) -> EvalVerdict {
        if redirects.is_empty() {
            return EvalVerdict::Allow;
        }
        evaluate_mutations("", &[], redirects, self.access, cwd, unknown, self.ctx)
    }
}

fn enter_directory(exe: &str, args: &[String]) -> (EvalVerdict, CwdEffect) {
    let is_pushd = exe == "pushd";
    // `pushd +1` and `pushd` alone rotate the stack.
    let rotates = is_pushd && args.first().is_none_or(|arg| arg.starts_with(['+', '-']));
    let dest = positional_args(args, &[])
        .first()
        .map(|dir| (*dir).to_owned());
    (
        EvalVerdict::from_ask(rotates),
        CwdEffect::Cd { dest, is_pushd },
    )
}

/// Builtins that run what a quoted argument holds: `test -v 'a[$(id)]'`,
/// `mapfile -C 'id'`, `hash -p /usr/bin/x ls`.
fn evaluates_its_text(exe: &str, args: &[String], segment: Option<&Segment>) -> bool {
    let has = |flags: &[&str]| args.iter().any(|arg| flags.contains(&arg.as_str()));
    match exe {
        "hash" => has(&["-p"]),
        "enable" => has(&["-f"]),
        "compgen" | "complete" => has(&["-C", "-F"]),
        "mapfile" | "readarray" => has(&["-C"]),
        "bind" => has(&["-x"]),
        "test" | "[" | "[[" | "let" | "printf" | "declare" | "typeset" | "local" | "export"
        | "readonly" | "unset" | "read" => {
            let expansions = segment.map_or(&[][..], |seg| seg.expansions.as_slice());
            (exe != "printf" || has(&["-v"]))
                && args.iter().any(|arg| {
                    arg.contains('[')
                        && (arg.contains("$(") || arg.contains('`'))
                        && !expansions.iter().any(|text| arg.contains(text.as_str()))
                })
        }
        _ => false,
    }
}

/// Whether the shell, `find` or `xargs` picks the command when it runs.
fn is_dynamic_command(bin: &str) -> bool {
    has_shell_expansion(bin)
        || bin.contains(['*', '?'])
        || bin.contains("{}")
        || (bin.contains(']') && bin.trim_matches('[').contains('['))
}

fn hard_deny_executable(bin: &str, exe: &str, args: &[String]) -> Option<String> {
    if PRIV_ESC_BINS.contains(&exe) {
        return Some(format!(
            "privilege escalation (`{exe}`) is forbidden in Antigravity access modes"
        ));
    }
    if ACCOUNT_BINS.contains(&exe) {
        return Some(format!(
            "changing the accounts of the machine (`{exe}`) is forbidden"
        ));
    }
    if exe == "osascript" && args_mention_admin_privileges(args) {
        return Some(
            "privilege escalation via `osascript` administrator privileges is forbidden".to_owned(),
        );
    }
    if is_disk_wipe_command(bin, exe, args) {
        return Some(format!(
            "destructive disk or system command (`{exe}`) is forbidden"
        ));
    }
    None
}
