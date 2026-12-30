//! `find` and `fd`: the commands they run on every file they reach.

use crate::access::AccessMode;

use super::super::destructive::find_roots;
use super::super::exposure::only_reads;
use super::super::names::{basename, DELETE_BINS};
use super::super::paths::{
    contains_secrets, delete_deny_reason, evaluate_delete_target, evaluate_write_target,
    resolve_target, EvalVerdict,
};
use super::{EvalFrame, ShellEvaluator};

/// Read-only commands that show names and attributes, never contents.
const METADATA_BINS: &[&str] = &[
    "ls", "stat", "echo", "printf", "basename", "dirname", "du", "test", "[", "file", "realpath",
    "readlink", "true",
];

impl ShellEvaluator<'_> {
    pub(super) fn evaluate_find(&self, args: &[String], frame: EvalFrame<'_>) -> EvalVerdict {
        let (roots, follow_links) = find_roots(args);
        let mut deletes = false;
        let mut ask_user = false;
        let mut idx = 0;
        while idx < args.len() {
            match args[idx].as_str() {
                "-delete" => deletes = true,
                "-fprint" | "-fprint0" | "-fprintf" | "-fls" => {
                    let file = args.get(idx + 1).map_or("", String::as_str);
                    let target = resolve_target(file, frame.cwd, self.ctx.env);
                    if let Some(denied) =
                        evaluate_write_target(&target, file, true, self.access, self.ctx)
                            .fold(&mut ask_user)
                    {
                        return denied;
                    }
                }
                "-exec" | "-execdir" | "-ok" | "-okdir" => {
                    let start = idx + 1;
                    let end = args[start..]
                        .iter()
                        .position(|tok| matches!(tok.as_str(), ";" | "+"))
                        .map_or(args.len(), |off| start + off);
                    let command = &args[start..end];
                    deletes |= command.iter().any(|w| DELETE_BINS.contains(&basename(w)));
                    if let Some(denied) = self
                        .evaluate_command_on_roots(command, &roots, frame)
                        .fold(&mut ask_user)
                    {
                        return denied;
                    }
                    idx = end;
                }
                _ => {}
            }
            idx += 1;
        }
        if deletes {
            ask_user |= frame.unknown;
            for root in roots {
                let target = resolve_target(root, frame.cwd, self.ctx.env);
                if let Some(denied) =
                    evaluate_delete_target(&target, root, self.access, self.ctx, follow_links)
                        .fold(&mut ask_user)
                {
                    return denied;
                }
            }
        }
        EvalVerdict::from_ask(ask_user)
    }

    /// `command` as written, then with `{}` standing for each root: what it
    /// does to a root, it does to everything below.
    fn evaluate_command_on_roots(
        &self,
        command: &[String],
        roots: &[&str],
        frame: EvalFrame<'_>,
    ) -> EvalVerdict {
        let Some(first) = command.first() else {
            return EvalVerdict::Allow;
        };
        let mut ask_user = false;
        if let Some(denied) = self
            .evaluate_argv(command, None, frame.deeper())
            .0
            .fold(&mut ask_user)
        {
            return denied;
        }
        let exe = basename(first);
        let reads_only = only_reads(exe, &command[1..]);
        for root in roots {
            if !self.spend() {
                return EvalVerdict::AskUser;
            }
            let mut on_root: Vec<String> = command
                .iter()
                .map(|word| word.replace("{}", root))
                .collect();
            if matches!(exe, "chmod" | "chown" | "chgrp" | "chflags") {
                on_root.insert(1, "-R".to_owned());
            }
            if let Some(denied) = self
                .evaluate_argv(&on_root, None, frame.deeper())
                .0
                .fold(&mut ask_user)
            {
                return denied;
            }
            let target = resolve_target(root, frame.cwd, self.ctx.env);
            ask_user |= if reads_only {
                self.access == AccessMode::AutoReview
                    && !METADATA_BINS.contains(&exe)
                    && contains_secrets(root, frame.cwd, self.ctx)
            } else {
                delete_deny_reason(&target, root, self.ctx.env, true).is_some()
            };
        }
        EvalVerdict::from_ask(ask_user)
    }

    /// `fd -x <command>` runs on the files found under any root.
    pub(super) fn evaluate_fd(&self, args: &[String], frame: EvalFrame<'_>) -> EvalVerdict {
        let found = args.iter().enumerate().find_map(|(at, arg)| {
            if let Some(attached) = arg
                .strip_prefix("--exec=")
                .or_else(|| arg.strip_prefix("--exec-batch="))
            {
                let mut command = vec![attached.to_owned()];
                command.extend_from_slice(&args[at + 1..]);
                return Some((at, command));
            }
            let is_cluster = arg.starts_with('-')
                && !arg.starts_with("--")
                && arg.ends_with(['x', 'X'])
                && arg[1..].bytes().all(|b| b.is_ascii_alphabetic());
            (is_cluster || matches!(arg.as_str(), "--exec" | "--exec-batch"))
                .then(|| (at, args[at + 1..].to_vec()))
        });
        let Some((at, command)) = found else {
            return EvalVerdict::Allow;
        };
        let roots: Vec<&str> = args[..at]
            .iter()
            .skip_while(|arg| arg.starts_with('-'))
            .skip(1)
            .map(String::as_str)
            .filter(|arg| !arg.starts_with('-'))
            .collect();
        if let denied @ EvalVerdict::Deny(_) =
            self.evaluate_command_on_roots(&with_operand(&command), &roots, frame)
        {
            return denied;
        }
        let reads_only = command
            .first()
            .is_some_and(|bin| only_reads(basename(bin), &command[1..]));
        let mut ask_user = !reads_only;
        if let Some(denied) = self
            .evaluate_argv(&command, None, frame.deeper())
            .0
            .fold(&mut ask_user)
        {
            return denied;
        }
        EvalVerdict::from_ask(ask_user)
    }
}

/// `fd -x rm` gives each file to the command as its last argument.
fn with_operand(command: &[String]) -> Vec<String> {
    let mut out = command.to_vec();
    if !out.iter().any(|word| word.contains("{}")) {
        out.push("{}".to_owned());
    }
    out
}
