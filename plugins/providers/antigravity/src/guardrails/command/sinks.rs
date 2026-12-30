//! Commands that act on the output of another one: `| sh`, `| python3` and
//! `| xargs <command>`.

use std::path::Path;

use crate::access::AccessMode;

use super::super::cwd::CwdTracker;
use super::super::names::{basename, is_known_command, OPAQUE_INTERPRETERS};
use super::super::paths::{
    contains_secrets, evaluate_delete_target, is_inside_workspace_or_tmp, resolve_target,
    EvalVerdict,
};
use super::super::pipeline::{
    inspect_piped_input, lists_workspace_files, pipeline_sinks, upstream_find_roots,
    upstream_paths, PipedInput, PipelineSink, PipelineSinkKind, XargsEffect,
};
use super::super::shell::{Pipeline, PROCESS_SUBSTITUTION};
use super::code::FOREIGN_TEXT_BINS;
use super::{EvalFrame, ShellEvaluator};

impl ShellEvaluator<'_> {
    pub(super) fn evaluate_pipeline_sinks(
        &self,
        pipeline: &Pipeline,
        tracker: &CwdTracker,
        depth: usize,
    ) -> EvalVerdict {
        let base_cwd = tracker
            .states()
            .first()
            .map_or(self.ctx.workspace_root.as_path(), |(cwd, _)| cwd.as_path());
        let sinks = pipeline_sinks(pipeline, base_cwd, self.ctx.env);
        let mut ask_user = feeds_foreign_text(pipeline);
        if sinks.is_empty() {
            return EvalVerdict::from_ask(ask_user);
        }
        let unique_cwds = tracker.unique_cwds();
        for sink in &sinks {
            if let PipelineSinkKind::Xargs(effect) = sink.kind {
                if let Some(denied) = self
                    .evaluate_xargs_sources(pipeline, sink, effect, base_cwd, tracker)
                    .fold(&mut ask_user)
                {
                    return denied;
                }
            }
            let piped = inspect_piped_input(pipeline, sink.index, base_cwd, self.ctx.env);
            let opaque = matches!(piped, PipedInput::Opaque { .. });
            // Reading unknown operands is routine, and so is changing files
            // that a listing of the workspace names.
            ask_user |= opaque
                && match sink.kind {
                    PipelineSinkKind::Xargs(XargsEffect::Read | XargsEffect::Unknown) => false,
                    PipelineSinkKind::Xargs(XargsEffect::Write | XargsEffect::Delete) => {
                        tracker.is_unknown()
                            || !lists_workspace_files(pipeline, sink.index, base_cwd, self.ctx)
                    }
                    _ => true,
                };
            if let Some(denied) = self
                .evaluate_piped_input(sink, piped, &unique_cwds, tracker, depth)
                .fold(&mut ask_user)
            {
                return denied;
            }
        }
        EvalVerdict::from_ask(ask_user)
    }

    /// Where the operands of `xargs` come from, when that is all we know.
    fn evaluate_xargs_sources(
        &self,
        pipeline: &Pipeline,
        sink: &PipelineSink,
        effect: XargsEffect,
        base_cwd: &Path,
        tracker: &CwdTracker,
    ) -> EvalVerdict {
        if effect == XargsEffect::Delete {
            let roots = upstream_find_roots(pipeline, sink.index, base_cwd, self.ctx.env);
            if roots.is_empty() {
                return EvalVerdict::Allow;
            }
            return self.check_xargs_find_roots(&roots, sink, &tracker.unique_cwds(), tracker);
        }
        if self.access != AccessMode::AutoReview {
            return EvalVerdict::Allow;
        }
        let paths = upstream_paths(pipeline, sink.index, base_cwd, self.ctx.env);
        EvalVerdict::from_ask(paths.iter().any(|path| {
            if effect == XargsEffect::Read {
                contains_secrets(path, base_cwd, self.ctx)
            } else {
                let target = resolve_target(path, base_cwd, self.ctx.env);
                target.path.is_some() && !is_inside_workspace_or_tmp(&target, self.ctx, true)
            }
        }))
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
        let payloads = match piped {
            PipedInput::Known(body) => vec![body],
            PipedInput::Opaque { best_effort } => best_effort,
        };
        let mut ask_user = false;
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
                    self.on_each_cwd(sink, unique_cwds, sink_unknown, depth, |frame| {
                        self.evaluate_code(&sink.exe, payload, &[], frame)
                    })
                }
                PipelineSinkKind::Xargs(_) => {
                    let argv = xargs_argv(sink, payload);
                    self.on_each_cwd(sink, unique_cwds, sink_unknown, depth, |frame| {
                        self.evaluate_argv(&argv, None, frame.deeper()).0
                    })
                }
            };
            if let Some(denied) = verdict.fold(&mut ask_user) {
                return denied;
            }
        }
        EvalVerdict::from_ask(ask_user)
    }

    fn on_each_cwd(
        &self,
        sink: &PipelineSink,
        unique_cwds: &[&Path],
        unknown: bool,
        depth: usize,
        evaluate: impl Fn(EvalFrame<'_>) -> EvalVerdict,
    ) -> EvalVerdict {
        let mut ask_user = false;
        let cwds = match sink.cwd_override.as_deref() {
            Some(dir) => vec![dir],
            None => unique_cwds.to_vec(),
        };
        for cwd in cwds {
            let frame = EvalFrame {
                cwd,
                prev_cwd: cwd,
                unknown,
                depth,
                piped: true,
            };
            if let Some(denied) = evaluate(frame).fold(&mut ask_user) {
                return denied;
            }
        }
        EvalVerdict::from_ask(ask_user)
    }
}

/// Whether a download reaches a program that may run what it reads, through a
/// pipe or `<(...)`.
fn feeds_foreign_text(pipeline: &Pipeline) -> bool {
    let downloads = |text: &str| {
        text.split(|c: char| !(c.is_ascii_alphanumeric() || c == '_'))
            .any(|word| FOREIGN_TEXT_BINS.contains(&word))
    };
    pipeline
        .segments
        .iter()
        .enumerate()
        .any(|(index, segment)| {
            let Some(exe) = segment.words.first().map(|word| basename(word)) else {
                return false;
            };
            let runs_input = OPAQUE_INTERPRETERS.contains(&exe)
                || !is_known_command(exe)
                || matches!(
                    exe,
                    "psql"
                        | "mysql"
                        | "sqlite3"
                        | "make"
                        | "java"
                        | "gcc"
                        | "cc"
                        | "clang"
                        | "go"
                        | "swift"
                        | "docker"
                        | "kubectl"
                        | "podman"
                );
            runs_input
                && (pipeline.segments[..index]
                    .iter()
                    .flat_map(|upstream| &upstream.words)
                    .any(|word| FOREIGN_TEXT_BINS.contains(&basename(word)))
                    || (segment
                        .words
                        .iter()
                        .any(|word| word == PROCESS_SUBSTITUTION)
                        && segment.embedded_scripts.iter().any(|text| downloads(text))))
        })
}

/// The command `xargs` builds from `payload`, as one invocation.
fn xargs_argv(sink: &PipelineSink, payload: &str) -> Vec<String> {
    let operands = payload
        .split_whitespace()
        .map(|word| word.trim_matches(['"', '\'']));
    let mut argv = vec![sink.exe.clone()];
    argv.retain(|exe| !exe.is_empty());
    match &sink.placeholder {
        Some(placeholder) if !placeholder.is_empty() => {
            let joined = operands.collect::<Vec<_>>().join(" ");
            argv.extend(
                sink.args
                    .iter()
                    .map(|arg| arg.replace(placeholder.as_str(), &joined)),
            );
        }
        _ => {
            argv.extend(sink.args.iter().cloned());
            argv.extend(operands.map(str::to_owned));
        }
    }
    argv
}
