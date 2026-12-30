//! Shells and script runners: the code they receive as an argument, a file or
//! their standard input.

use super::super::cwd::CwdTracker;
use super::super::interpreters::{runner_input, shell_input, ShellInput};
use super::super::names::{is_script_runner, SHELL_BINS};
use super::super::paths::{resolve_target, EvalVerdict};
use super::super::scripts::{
    evaluate_inline_script, only_substitutes, spawned_commands, starts_processes, Source,
};
use super::super::shell::{Segment, PROCESS_SUBSTITUTION};
use super::{CwdEffect, EvalFrame, ShellEvaluator};

/// Commands whose output is written by someone else, or hides what it holds.
pub(super) const FOREIGN_TEXT_BINS: &[&str] = &[
    "curl", "wget", "nc", "ncat", "base64", "openssl", "xxd", "gunzip", "zcat", "http", "aria2c",
    "fetch", "dig",
];

impl ShellEvaluator<'_> {
    pub(super) fn evaluate_code_runner(
        &self,
        exe: &str,
        args: &[String],
        segment: Option<&Segment>,
        frame: EvalFrame<'_>,
    ) -> Option<(EvalVerdict, CwdEffect)> {
        let verdict = match exe {
            "eval" => return Some(self.evaluate_eval(args, frame)),
            "trap" => {
                // The handler runs later, wherever the shell is by then.
                let handler = args.iter().find(|arg| !arg.starts_with('-'));
                let tracker = CwdTracker::from_frame(frame.cwd, frame.prev_cwd, true);
                handler.map_or(EvalVerdict::Allow, |script| {
                    self.eval_nested(script, &tracker, frame.depth)
                })
            }
            "source" | "." => EvalVerdict::from_ask(
                args.iter()
                    .find(|arg| *arg != "--")
                    .is_some_and(|file| is_opaque_file(file, self, frame)),
            ),
            "awk" => self.evaluate_awk(args, segment, frame),
            "bun" | "deno" if starts_a_package(args) => return None,
            // The version of Python or Node changes nothing to what they run.
            _ if SHELL_BINS.contains(&exe) => self.evaluate_shell(exe, args, segment, frame),
            _ if is_script_runner(exe) => self.evaluate_script_runner(exe, args, segment, frame),
            _ => return None,
        };
        Some((verdict, CwdEffect::None))
    }

    fn evaluate_eval(&self, args: &[String], frame: EvalFrame<'_>) -> (EvalVerdict, CwdEffect) {
        let args = match args.split_first() {
            Some((first, rest)) if first == "--" => rest,
            _ => args,
        };
        let body = args.join(" ");
        let mut tracker = CwdTracker::from_frame(frame.cwd, frame.prev_cwd, frame.unknown);
        let nested = if frame.depth >= super::MAX_NESTING_DEPTH {
            EvalVerdict::AskUser
        } else {
            self.evaluate_script(&body, &mut tracker, frame.depth + 1)
        };
        let verdict = match nested {
            EvalVerdict::Allow
                if self.access == crate::access::AccessMode::AutoReview || frame.unknown =>
            {
                EvalVerdict::AskUser
            }
            other => other,
        };
        (verdict, CwdEffect::MergeEval(tracker))
    }

    fn evaluate_shell(
        &self,
        exe: &str,
        args: &[String],
        segment: Option<&Segment>,
        frame: EvalFrame<'_>,
    ) -> EvalVerdict {
        let tracker = CwdTracker::from_frame(frame.cwd, frame.prev_cwd, frame.unknown);
        let mut ask_user;
        match shell_input(exe, args) {
            ShellInput::Info => return EvalVerdict::Allow,
            ShellInput::Script(script) => {
                ask_user = pastes_foreign_text(script, segment);
                if let Some(denied) = self
                    .eval_nested(script, &tracker, frame.depth)
                    .fold(&mut ask_user)
                {
                    return denied;
                }
            }
            ShellInput::Operand(file) => {
                return EvalVerdict::from_ask(is_opaque_file(file, self, frame))
            }
            input @ (ShellInput::Stdin | ShellInput::Unknown) => {
                let mut bodies: Vec<&str> = stdin_texts(segment).collect();
                ask_user = self.stdin_is_opaque(segment, bodies.is_empty(), frame);
                if input == ShellInput::Unknown {
                    ask_user = true;
                    bodies.extend(args.iter().map(String::as_str));
                }
                for body in bodies {
                    if let Some(denied) = self
                        .eval_nested(body, &tracker, frame.depth)
                        .fold(&mut ask_user)
                    {
                        return denied;
                    }
                }
            }
        }
        EvalVerdict::from_ask(ask_user)
    }

    fn evaluate_script_runner(
        &self,
        exe: &str,
        args: &[String],
        segment: Option<&Segment>,
        frame: EvalFrame<'_>,
    ) -> EvalVerdict {
        let input = runner_input(exe, args);
        let mut bodies = input.bodies;
        let mut ask_user = input.uncertain;
        if let Some(file) = input.operand {
            ask_user |= is_opaque_file(file, self, frame);
        } else if input.stdin {
            bodies.extend(stdin_texts(segment));
            ask_user |= self.stdin_is_opaque(segment, bodies.is_empty(), frame);
        }
        for body in bodies {
            ask_user |= pastes_foreign_text(body, segment) || pastes_code(exe, body, segment);
            if let Some(denied) = self
                .evaluate_code(exe, body, input.extra, frame)
                .fold(&mut ask_user)
            {
                return denied;
            }
        }
        EvalVerdict::from_ask(ask_user)
    }

    /// Inline code of `exe`, with the commands it may start.
    pub(super) fn evaluate_code(
        &self,
        exe: &str,
        code: &str,
        extra: &[String],
        frame: EvalFrame<'_>,
    ) -> EvalVerdict {
        if only_substitutes(exe, code) {
            return EvalVerdict::Allow;
        }
        let source = Source::new(exe, code);
        let verdict = evaluate_inline_script(
            exe,
            &source,
            extra,
            self.access,
            frame.cwd,
            frame.unknown,
            self.ctx,
        );
        if matches!(verdict, EvalVerdict::Deny(_)) || !starts_processes(&source, exe) {
            return verdict;
        }
        self.deny_spawned(&source, frame)
            .unwrap_or(EvalVerdict::AskUser)
    }

    pub(super) fn deny_spawned(
        &self,
        source: &Source<'_>,
        frame: EvalFrame<'_>,
    ) -> Option<EvalVerdict> {
        let spawned = spawned_commands(source);
        let tracker = CwdTracker::from_frame(frame.cwd, frame.prev_cwd, frame.unknown);
        spawned
            .lines
            .iter()
            .map(|line| self.eval_nested(line, &tracker, frame.depth))
            .chain(
                spawned
                    .argvs
                    .iter()
                    .map(|argv| self.evaluate_argv(argv, None, frame.deeper()).0),
            )
            .find(|verdict| matches!(verdict, EvalVerdict::Deny(_)))
    }

    /// Whether what the interpreter reads from its input stays unknown here.
    /// An upstream command is judged with the pipeline.
    fn stdin_is_opaque(
        &self,
        segment: Option<&Segment>,
        no_text: bool,
        frame: EvalFrame<'_>,
    ) -> bool {
        let files = segment.map_or(&[][..], |seg| seg.read_redirects.as_slice());
        if files.is_empty() {
            no_text && !frame.piped
        } else {
            files.iter().any(|file| is_opaque_file(file, self, frame))
        }
    }
}

pub(super) fn stdin_texts(segment: Option<&Segment>) -> impl Iterator<Item = &str> {
    segment
        .into_iter()
        .flat_map(|seg| seg.herestrings.iter().chain(&seg.heredocs))
        .map(String::as_str)
}

/// A script "file" whose content or name is only known once the command runs.
pub(super) fn is_opaque_file(
    raw: &str,
    evaluator: &ShellEvaluator<'_>,
    frame: EvalFrame<'_>,
) -> bool {
    let target = resolve_target(raw, frame.cwd, evaluator.ctx.env);
    raw == PROCESS_SUBSTITUTION
        || target.unresolved
        || target.has_glob
        || target
            .path
            .as_deref()
            .is_some_and(|path| path.starts_with("/dev") || path.starts_with("/proc"))
}

/// `bun x rimraf`, `bun exec 'ls'`, `deno run npm:rimraf`.
fn starts_a_package(args: &[String]) -> bool {
    match args.first().map(String::as_str) {
        Some("x" | "exec") => true,
        Some("run") => args[1..]
            .iter()
            .find(|arg| !arg.starts_with('-'))
            .is_some_and(|arg| arg.starts_with("npm:")),
        Some(first) => first == "rimraf",
        None => false,
    }
}

/// Whether the outer shell writes part of the code itself, rather than text
/// inside one of its strings: `python3 -c "$CODE"`.
fn pastes_code(exe: &str, code: &str, segment: Option<&Segment>) -> bool {
    let expansions = segment.map_or(&[][..], |seg| seg.expansions.as_slice());
    let mut found = expansions
        .iter()
        .filter(|text| code.contains(text.as_str()))
        .peekable();
    found.peek().is_some() && {
        let source = Source::new(exe, code);
        found.any(|text| source.runs(text))
    }
}

/// Whether the outer shell pastes downloaded or decoded text into `code`.
fn pastes_foreign_text(code: &str, segment: Option<&Segment>) -> bool {
    let fetches = |script: &String| {
        script
            .split(|c: char| !(c.is_ascii_alphanumeric() || c == '_'))
            .any(|word| FOREIGN_TEXT_BINS.contains(&word))
    };
    (code.contains('`') || code.contains("$("))
        && segment.is_some_and(|seg| seg.embedded_scripts.iter().any(fetches))
}
