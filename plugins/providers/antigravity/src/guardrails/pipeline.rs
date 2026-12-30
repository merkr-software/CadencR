//! Pipeline data-flow inspection for shell sinks (`| sh`), script-runner
//! sinks (`| python3`), and `| xargs <command>` pipelines.
//!
//! Handles wrapped sinks including `env -S` / `env -C` and fails closed as
//! `PipedInput::Opaque` whenever upstream input cannot be reconstructed
//! reliably (intermediate filters, hex/octal escapes, files, network, etc.).

mod segment;
mod text;

use std::path::{Path, PathBuf};

use super::destructive::find_roots;

use super::exposure::{is_explicit_path, only_reads};
use super::interpreters::{runner_input, shell_input, ShellInput};
use super::names::{basename, is_script_runner, DELETE_BINS, MUTATION_BINS, SHELL_BINS};
use super::paths::{is_inside_workspace_or_tmp, resolve_target, PathContext, PathEnv};
use super::shell::{Pipeline, Segment};
use super::wrappers::xargs_runs_its_input;

use self::segment::{resolve_segment_command, ResolvedSegment};
use self::text::{collect_best_effort_payloads, try_known_producer};

/// Commands `xargs` may run whose operands all count as deletions.
const XARGS_DELETE_LIKE_BINS: &[&str] = &[
    "mv", "gio", "chmod", "chown", "chgrp", "chflags", "truncate",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum PipelineSinkKind {
    Shell,
    ScriptRunner,
    Xargs(XargsEffect),
}

/// What the command run by `xargs` does with the operands it receives.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum XargsEffect {
    Delete,
    Write,
    /// The operands reach a shell or a script.
    Code,
    Read,
    Unknown,
}

pub(super) struct PipelineSink {
    pub(super) index: usize,
    pub(super) kind: PipelineSinkKind,
    pub(super) exe: String,
    pub(super) args: Vec<String>,
    /// Word `xargs -I` replaces by each operand.
    pub(super) placeholder: Option<String>,
    /// Non-empty when the sink itself overrode cwd via `env -C <dir>`.
    pub(super) cwd_override: Option<PathBuf>,
    pub(super) unknown_cwd: bool,
}

pub(super) enum PipedInput {
    Known(String),
    Opaque { best_effort: Vec<String> },
}

pub(super) fn pipeline_sinks(
    pipeline: &Pipeline,
    base_cwd: &Path,
    env: &PathEnv,
) -> Vec<PipelineSink> {
    let mut sinks = Vec::new();
    for (index, seg) in pipeline.segments.iter().enumerate() {
        let Some(resolved) = resolve_segment_command(&seg.words, base_cwd, env) else {
            // `xargs env` runs its input.
            if index > 0 && xargs_runs_its_input(&seg.words) {
                sinks.push(PipelineSink {
                    index,
                    kind: PipelineSinkKind::Xargs(XargsEffect::Code),
                    exe: String::new(),
                    args: Vec::new(),
                    placeholder: None,
                    cwd_override: None,
                    unknown_cwd: false,
                });
            }
            continue;
        };
        let Some(kind) = sink_kind(&resolved, index) else {
            continue;
        };
        sinks.push(PipelineSink {
            index,
            kind,
            exe: resolved.exe,
            args: resolved.args,
            placeholder: xargs_placeholder(&seg.words),
            cwd_override: (resolved.cwd != base_cwd).then_some(resolved.cwd),
            unknown_cwd: resolved.unknown_cwd,
        });
    }
    sinks
}

fn sink_kind(resolved: &ResolvedSegment, index: usize) -> Option<PipelineSinkKind> {
    let exe = resolved.exe.as_str();
    if resolved.has_xargs {
        return Some(PipelineSinkKind::Xargs(xargs_effect(exe, &resolved.args)));
    }
    // Code given as an argument or a file reads its input as data.
    if index == 0 {
        None
    } else if SHELL_BINS.contains(&exe) {
        matches!(
            shell_input(exe, &resolved.args),
            ShellInput::Stdin | ShellInput::Unknown
        )
        .then_some(PipelineSinkKind::Shell)
    } else if is_script_runner(exe) {
        runner_input(exe, &resolved.args)
            .stdin
            .then_some(PipelineSinkKind::ScriptRunner)
    } else {
        None
    }
}

fn xargs_effect(exe: &str, args: &[String]) -> XargsEffect {
    if DELETE_BINS.contains(&exe) || XARGS_DELETE_LIKE_BINS.contains(&exe) {
        XargsEffect::Delete
    } else if is_script_runner(exe) && runner_input(exe, args).in_place
        || MUTATION_BINS.contains(&exe)
        || exe == "sed" && !only_reads(exe, &[args, &["operand".to_owned()]].concat())
    {
        XargsEffect::Write
    } else if SHELL_BINS.contains(&exe) || is_script_runner(exe) || matches!(exe, "eval" | "find") {
        XargsEffect::Code
    } else if only_reads(exe, args) {
        XargsEffect::Read
    } else {
        XargsEffect::Unknown
    }
}

fn xargs_placeholder(words: &[String]) -> Option<String> {
    let after = words.iter().position(|word| basename(word) == "xargs")? + 1;
    let mut rest = words[after..].iter();
    while let Some(word) = rest.next() {
        if matches!(word.as_str(), "-I" | "-J") {
            return rest.next().cloned();
        }
        if let Some(attached) = word.strip_prefix("-I").or_else(|| word.strip_prefix("-J")) {
            return Some(attached.to_owned());
        }
        if let Some(attached) = word
            .strip_prefix("--replace")
            .map(|value| value.trim_start_matches('='))
            .or_else(|| word.strip_prefix("-i"))
        {
            let placeholder = if attached.is_empty() { "{}" } else { attached };
            return Some(placeholder.to_owned());
        }
    }
    None
}

/// Whether the upstream only lists files of the workspace: `git ls-files`,
/// `rg -l foo src`, `find . -name x`, then filters that keep or drop lines.
pub(super) fn lists_workspace_files(
    pipeline: &Pipeline,
    sink_idx: usize,
    cwd: &Path,
    ctx: &PathContext<'_>,
) -> bool {
    let Some((producer, filters)) = pipeline.segments[..sink_idx].split_first() else {
        return false;
    };
    let resolve = |seg: &Segment| resolve_segment_command(&seg.words, cwd, ctx.env);
    let Some(source) = resolve(producer).filter(|source| !source.has_xargs) else {
        return false;
    };
    let lists_files = match source.exe.as_str() {
        "find" | "fd" => true,
        "git" => matches!(
            source.args.first().map(String::as_str),
            Some("ls-files" | "diff" | "grep")
        ),
        "rg" | "grep" => source.args.iter().any(|arg| {
            matches!(arg.as_str(), "--files" | "--files-with-matches")
                || (arg.starts_with('-') && !arg.starts_with("--") && arg.contains('l'))
                // `-L` lists files in grep, and follows links in rg.
                || (source.exe == "grep" && arg == "-L")
        }),
        _ => false,
    };
    let inside = |raw: &str| {
        is_inside_workspace_or_tmp(&resolve_target(raw, &source.cwd, ctx.env), ctx, true)
    };
    lists_files
        && !source.unknown_cwd
        && inside(".")
        && source
            .args
            .iter()
            .all(|arg| !is_explicit_path(arg) || inside(arg))
        && filters.iter().all(|seg| {
            resolve(seg).is_some_and(|filter| {
                matches!(
                    filter.exe.as_str(),
                    "grep" | "rg" | "sort" | "uniq" | "head" | "tail"
                )
            })
        })
}

/// Operands of the upstream commands that name an explicit path.
pub(super) fn upstream_paths(
    pipeline: &Pipeline,
    sink_idx: usize,
    cwd: &Path,
    env: &PathEnv,
) -> Vec<String> {
    pipeline.segments[..sink_idx]
        .iter()
        .filter_map(|seg| resolve_segment_command(&seg.words, cwd, env))
        .flat_map(|source| source.args)
        .filter(|arg| is_explicit_path(arg))
        .collect()
}

pub(super) fn inspect_piped_input(
    pipeline: &Pipeline,
    sink_idx: usize,
    cwd: &Path,
    env: &PathEnv,
) -> PipedInput {
    let upstream = &pipeline.segments[..sink_idx];
    if sink_idx == 1 {
        let seg = &upstream[0];
        if seg.embedded_scripts.is_empty() {
            if let Some(known) = try_known_producer(seg, cwd, env) {
                return PipedInput::Known(known);
            }
        }
    }
    PipedInput::Opaque {
        best_effort: collect_best_effort_payloads(upstream, cwd, env),
    }
}

/// Extract roots from an upstream `find` feeding `| xargs <delete>` so
/// `find ~ | xargs rm -rf` triggers an immediate hard-deny.
pub(super) fn upstream_find_roots(
    pipeline: &Pipeline,
    sink_idx: usize,
    cwd: &Path,
    env: &PathEnv,
) -> Vec<(String, bool)> {
    let mut out = Vec::new();
    for seg in &pipeline.segments[..sink_idx] {
        if let Some(resolved) = resolve_segment_command(&seg.words, cwd, env) {
            if resolved.exe == "find" {
                let (roots, follow) = find_roots(&resolved.args);
                for root in roots {
                    out.push((root.to_owned(), follow));
                }
            }
        }
    }
    out
}
