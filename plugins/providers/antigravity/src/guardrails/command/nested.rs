//! Pipeline-sink, `find`, and nested-shell evaluation methods on `ShellEvaluator`.

use std::path::Path;

use super::super::cwd::CwdTracker;
use super::super::destructive::{basename, find_roots, DELETE_BINS};
use super::super::paths::{evaluate_delete_target, resolve_target, EvalVerdict};
use super::super::pipeline::{
    inspect_piped_input, pipeline_sinks, upstream_find_roots, PipedInput, PipelineSink,
    PipelineSinkKind,
};
use super::super::scripts::{evaluate_inline_script, is_script_runner};
use super::super::shell::{Pipeline, Segment};
use super::super::wrappers::{shell_dash_c_script, SHELL_BINS};
use super::{CwdEffect, EvalFrame, ShellEvaluator, MAX_NESTING_DEPTH};

impl ShellEvaluator<'_> {
    pub(super) fn evaluate_pipeline_sinks(
        &self,
        pipeline: &Pipeline,
        tracker: &CwdTracker,
        depth: usize,
    ) -> EvalVerdict {
        if pipeline.segments.len() < 2 {
            return EvalVerdict::Allow;
        }
        let base_cwd = tracker
            .states()
            .first()
            .map_or(self.ctx.workspace_root.as_path(), |(cwd, _)| cwd.as_path());
        let sinks = pipeline_sinks(pipeline, base_cwd, self.ctx.env);
        if sinks.is_empty() {
            return EvalVerdict::Allow;
        }
        let mut ask_user = false;
        let unique_cwds = tracker.unique_cwds();
        for sink in &sinks {
            if sink.kind == PipelineSinkKind::XargsDelete {
                let find_roots_list =
                    upstream_find_roots(pipeline, sink.index, base_cwd, self.ctx.env);
                if !find_roots_list.is_empty() {
                    if let Some(denied) = self
                        .check_xargs_find_roots(&find_roots_list, sink, &unique_cwds, tracker)
                        .fold(&mut ask_user)
                    {
                        return denied;
                    }
                }
            }
            let piped = inspect_piped_input(pipeline, sink.index, base_cwd, self.ctx.env);
            if let Some(denied) = self
                .evaluate_piped_input(sink, piped, &unique_cwds, tracker, depth)
                .fold(&mut ask_user)
            {
                return denied;
            }
        }
        EvalVerdict::from_ask(ask_user)
    }

    fn check_xargs_find_roots(
        &self,
        roots: &[(String, bool)],
        sink: &PipelineSink,
        unique_cwds: &[&Path],
        tracker: &CwdTracker,
    ) -> EvalVerdict {
        let mut ask_user = tracker.is_unknown() || sink.unknown_cwd;
        let cwds: Vec<&Path> = match sink.cwd_override.as_deref() {
            Some(dir) => vec![dir],
            None => unique_cwds.to_vec(),
        };
        for cwd in cwds {
            for (root, follow) in roots {
                let target = resolve_target(root, cwd, self.ctx.env);
                if let Some(denied) =
                    evaluate_delete_target(&target, root, self.access, self.ctx, *follow)
                        .fold(&mut ask_user)
                {
                    return denied;
                }
            }
        }
        EvalVerdict::from_ask(ask_user)
    }

    fn evaluate_piped_input(
        &self,
        sink: &PipelineSink,
        piped: PipedInput,
        unique_cwds: &[&Path],
        tracker: &CwdTracker,
        depth: usize,
    ) -> EvalVerdict {
        let (payloads, opaque) = match piped {
            PipedInput::Known(body) => (vec![body], false),
            PipedInput::Opaque { best_effort } => (best_effort, true),
        };
        let mut ask_user = opaque;
        let sink_unknown = tracker.is_unknown() || sink.unknown_cwd;
        for payload in &payloads {
            let verdict = match sink.kind {
                PipelineSinkKind::Shell => {
                    let shell_tracker = match sink.cwd_override.as_deref() {
                        Some(dir) => CwdTracker::new(dir, sink_unknown),
                        None => tracker.snapshot_subshell(),
                    };
                    self.eval_nested(payload, &shell_tracker, depth)
                }
                PipelineSinkKind::ScriptRunner => {
                    self.eval_piped_script(payload, sink, unique_cwds, sink_unknown)
                }
                PipelineSinkKind::XargsDelete => {
                    self.eval_xargs_delete_payload(payload, sink, unique_cwds, sink_unknown)
                }
            };
            if let Some(denied) = verdict.fold(&mut ask_user) {
                return denied;
            }
        }
        EvalVerdict::from_ask(ask_user)
    }

    fn eval_piped_script(
        &self,
        payload: &str,
        sink: &PipelineSink,
        unique_cwds: &[&Path],
        unknown: bool,
    ) -> EvalVerdict {
        let mut ask_user = false;
        let cwds: Vec<&Path> = match sink.cwd_override.as_deref() {
            Some(dir) => vec![dir],
            None => unique_cwds.to_vec(),
        };
        for cwd in cwds {
            if let Some(denied) =
                evaluate_inline_script("script", payload, &[], self.access, cwd, unknown, self.ctx)
                    .fold(&mut ask_user)
            {
                return denied;
            }
        }
        EvalVerdict::from_ask(ask_user)
    }

    fn eval_xargs_delete_payload(
        &self,
        payload: &str,
        sink: &PipelineSink,
        unique_cwds: &[&Path],
        unknown: bool,
    ) -> EvalVerdict {
        let mut ask_user = unknown;
        let cwds: Vec<&Path> = match sink.cwd_override.as_deref() {
            Some(dir) => vec![dir],
            None => unique_cwds.to_vec(),
        };
        for cwd in cwds {
            for token in payload.split_whitespace() {
                let target = resolve_target(token, cwd, self.ctx.env);
                if let Some(denied) =
                    evaluate_delete_target(&target, token, self.access, self.ctx, false)
                        .fold(&mut ask_user)
                {
                    return denied;
                }
            }
        }
        EvalVerdict::from_ask(ask_user)
    }

    pub(super) fn evaluate_find(&self, args: &[String], frame: EvalFrame<'_>) -> EvalVerdict {
        let mut invokes_delete = false;
        let mut ask_user = false;
        let mut idx = 0;
        while idx < args.len() {
            if args[idx] == "-delete" {
                invokes_delete = true;
            } else if matches!(args[idx].as_str(), "-exec" | "-execdir" | "-ok" | "-okdir") {
                let start = idx + 1;
                let end = args[start..]
                    .iter()
                    .position(|tok| matches!(tok.as_str(), ";" | "+"))
                    .map(|off| start + off)
                    .unwrap_or(args.len());
                let sub = &args[start..end];
                if !sub.is_empty() {
                    if sub.iter().any(|w| DELETE_BINS.contains(&basename(w))) {
                        invokes_delete = true;
                    }
                    let verdict = if frame.depth < MAX_NESTING_DEPTH {
                        self.evaluate_argv(sub, None, frame.deeper()).0
                    } else {
                        EvalVerdict::AskUser
                    };
                    if let Some(denied) = verdict.fold(&mut ask_user) {
                        return denied;
                    }
                }
                idx = end;
            }
            idx += 1;
        }
        if invokes_delete {
            if frame.unknown {
                ask_user = true;
            }
            let (roots, follow_links) = find_roots(args);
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

    pub(super) fn evaluate_nested_shell(
        &self,
        exe: &str,
        args: &[String],
        segment: Option<&Segment>,
        frame: EvalFrame<'_>,
    ) -> Option<(EvalVerdict, CwdEffect)> {
        if exe == "eval" {
            let body = args.join(" ");
            let mut eval_tracker = CwdTracker::from_frame(frame.cwd, frame.prev_cwd, frame.unknown);
            let nested = if frame.depth >= MAX_NESTING_DEPTH {
                EvalVerdict::AskUser
            } else {
                self.evaluate_script(&body, &mut eval_tracker, frame.depth + 1)
            };
            let verdict = match nested {
                EvalVerdict::Deny(reason) => EvalVerdict::Deny(reason),
                _ if self.access == crate::access::AccessMode::AutoReview || frame.unknown => {
                    EvalVerdict::AskUser
                }
                other => other,
            };
            return Some((verdict, CwdEffect::MergeEval(eval_tracker)));
        }
        if SHELL_BINS.contains(&exe) {
            let mut scripts: Vec<&str> = Vec::new();
            if let Some(s) = shell_dash_c_script(args) {
                scripts.push(s);
            }
            if let Some(seg) = segment {
                scripts.extend(seg.herestrings.iter().map(String::as_str));
                scripts.extend(seg.heredocs.iter().map(String::as_str));
            }
            if !scripts.is_empty() {
                let sub_tracker = CwdTracker::from_frame(frame.cwd, frame.prev_cwd, frame.unknown);
                let mut ask_user = false;
                for script in scripts {
                    if let Some(denied) = self
                        .eval_nested(script, &sub_tracker, frame.depth)
                        .fold(&mut ask_user)
                    {
                        return Some((denied, CwdEffect::None));
                    }
                }
                return Some((EvalVerdict::from_ask(ask_user), CwdEffect::None));
            }
        }
        if is_script_runner(exe) {
            if let Some(seg) = segment {
                if !seg.heredocs.is_empty() || !seg.herestrings.is_empty() {
                    let mut ask_user = false;
                    for body in seg.heredocs.iter().chain(&seg.herestrings) {
                        if let Some(denied) = evaluate_inline_script(
                            exe,
                            body,
                            &[],
                            self.access,
                            frame.cwd,
                            frame.unknown,
                            self.ctx,
                        )
                        .fold(&mut ask_user)
                        {
                            return Some((denied, CwdEffect::None));
                        }
                    }
                    return Some((EvalVerdict::from_ask(ask_user), CwdEffect::None));
                }
            }
        }
        None
    }
}
