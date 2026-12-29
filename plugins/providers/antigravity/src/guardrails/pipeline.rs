//! Pipeline data-flow inspection for shell sinks (`| sh`), script-runner
//! sinks (`| python3`), and `| xargs <mutating/delete>` pipelines.
//!
//! Handles wrapped sinks including `env -S` / `env -C` and fails closed as
//! `PipedInput::Opaque` whenever upstream input cannot be reconstructed
//! reliably (intermediate filters, hex/octal escapes, files, network, etc.).

use std::path::{Path, PathBuf};

use super::destructive::{basename, find_roots, positional_args, DELETE_BINS};
use super::paths::{has_shell_expansion, PathEnv};
use super::scripts::is_script_runner;
use super::shell::{Pipeline, Segment};
use super::wrappers::{unwrap_command, Unwrapped, SHELL_BINS};

const XARGS_MUTATE_BINS: &[&str] = &["mv", "gio", "chmod", "chown", "truncate"];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum PipelineSinkKind {
    Shell,
    ScriptRunner,
    XargsDelete,
}

pub(super) struct PipelineSink {
    pub(super) index: usize,
    pub(super) kind: PipelineSinkKind,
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
    if pipeline.segments.len() < 2 {
        return Vec::new();
    }
    let mut sinks = Vec::new();
    for (index, seg) in pipeline.segments.iter().enumerate().skip(1) {
        let Some(resolved) = resolve_segment_command(&seg.words, base_cwd, env) else {
            continue;
        };
        let kind = if SHELL_BINS.contains(&resolved.exe.as_str()) {
            Some(PipelineSinkKind::Shell)
        } else if is_script_runner(&resolved.exe) {
            Some(PipelineSinkKind::ScriptRunner)
        } else if resolved.has_xargs
            && (DELETE_BINS.contains(&resolved.exe.as_str())
                || XARGS_MUTATE_BINS.contains(&resolved.exe.as_str()))
        {
            Some(PipelineSinkKind::XargsDelete)
        } else {
            None
        };
        if let Some(kind) = kind {
            let cwd_override = (resolved.cwd != base_cwd).then_some(resolved.cwd);
            sinks.push(PipelineSink {
                index,
                kind,
                cwd_override,
                unknown_cwd: resolved.unknown_cwd,
            });
        }
    }
    sinks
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

fn try_known_producer(seg: &Segment, cwd: &Path, env: &PathEnv) -> Option<String> {
    let resolved = resolve_segment_command(&seg.words, cwd, env)?;
    match resolved.exe.as_str() {
        "echo" => {
            let (trimmed, interpret_escapes) = strip_echo_flags(&resolved.args);
            if trimmed.iter().any(|arg| {
                has_shell_expansion(arg) || has_opaque_echo_escape(arg, interpret_escapes)
            }) {
                return None;
            }
            let raw = trimmed.join(" ");
            Some(if interpret_escapes {
                unescape_simple_escapes(&raw)
            } else {
                raw
            })
        }
        "printf" => {
            if resolved.args.is_empty() || resolved.args.iter().any(|arg| has_shell_expansion(arg))
            {
                return None;
            }
            format_simple_printf(&resolved.args[0], &resolved.args[1..])
        }
        "cat" => {
            let has_files =
                !positional_args(&resolved.args, &[]).is_empty() || !seg.read_redirects.is_empty();
            if has_files || (seg.heredocs.is_empty() && seg.herestrings.is_empty()) {
                return None;
            }
            let mut body = String::new();
            for item in seg.heredocs.iter().chain(&seg.herestrings) {
                body.push_str(item);
                if !body.ends_with('\n') {
                    body.push('\n');
                }
            }
            Some(body)
        }
        _ => None,
    }
}

struct ResolvedSegment {
    exe: String,
    args: Vec<String>,
    cwd: PathBuf,
    unknown_cwd: bool,
    has_xargs: bool,
}

fn resolve_segment_command(
    words: &[String],
    base_cwd: &Path,
    env: &PathEnv,
) -> Option<ResolvedSegment> {
    let mut owned_words: Option<Vec<String>> = None;
    let mut cwd = base_cwd.to_path_buf();
    let mut unknown_cwd = false;
    let mut has_xargs = false;
    for _ in 0..4 {
        let slice = owned_words.as_deref().unwrap_or(words);
        if slice.iter().any(|w| basename(w) == "xargs") {
            has_xargs = true;
        }
        match unwrap_command(slice, &mut cwd, base_cwd, &mut unknown_cwd, env)? {
            Unwrapped::Command(bin, rest) => {
                return Some(ResolvedSegment {
                    exe: basename(bin).to_owned(),
                    args: rest.to_vec(),
                    cwd,
                    unknown_cwd,
                    has_xargs,
                });
            }
            Unwrapped::OwnedCommand(next) => {
                owned_words = Some(next);
            }
            Unwrapped::Introspection | Unwrapped::AmbiguousSplit(_) | Unwrapped::Ambiguous => {
                return None;
            }
        }
    }
    None
}

fn collect_best_effort_payloads(upstream: &[Segment], cwd: &Path, env: &PathEnv) -> Vec<String> {
    let mut out = Vec::new();
    for seg in upstream {
        for doc in seg.heredocs.iter().chain(&seg.herestrings) {
            if !doc.is_empty() {
                out.push(doc.clone());
            }
        }
        let Some(resolved) = resolve_segment_command(&seg.words, cwd, env) else {
            continue;
        };
        if resolved.exe == "echo" {
            let (trimmed, _) = strip_echo_flags(&resolved.args);
            if !trimmed.is_empty() {
                out.push(unescape_simple_escapes(&trimmed.join(" ")));
            }
        } else if resolved.exe == "printf" && !resolved.args.is_empty() {
            let formatted = format_simple_printf(&resolved.args[0], &resolved.args[1..])
                .unwrap_or_else(|| unescape_simple_escapes(&resolved.args.join(" ")));
            if !formatted.is_empty() {
                out.push(formatted);
            }
        }
    }
    out
}

fn strip_echo_flags(mut args: &[String]) -> (&[String], bool) {
    let mut interpret_escapes = false;
    while let Some(first) = args.first() {
        if first.starts_with('-')
            && first.len() > 1
            && first[1..].bytes().all(|b| matches!(b, b'n' | b'e' | b'E'))
        {
            if first[1..].contains('e') {
                interpret_escapes = true;
            }
            if first[1..].contains('E') {
                interpret_escapes = false;
            }
            args = &args[1..];
        } else {
            break;
        }
    }
    (args, interpret_escapes)
}

/// Reject `echo` arguments containing hex/octal/unicode escapes (including bare
/// octal/hex escapes interpreted by `zsh` and POSIX `/bin/sh` even without `-e`).
fn has_opaque_echo_escape(arg: &str, interpret_escapes: bool) -> bool {
    let bytes = arg.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'\\' {
            let Some(&next) = bytes.get(i + 1) else {
                return interpret_escapes;
            };
            if matches!(next, b'x' | b'u' | b'U' | b'0'..=b'7' | b'c') {
                return true;
            }
            if interpret_escapes && !matches!(next, b'n' | b'r' | b't' | b'\\') {
                return true;
            }
            i += 2;
            continue;
        }
        i += 1;
    }
    false
}

/// Format simple `printf` calls containing only literal text, basic whitespace
/// escapes (`\n`, `\r`, `\t`, `\0`, `\\`), `%%`, and `%s` placeholders matching
/// the exact argument count. Returns `None` for any complex escape or directive.
fn format_simple_printf(fmt: &str, args: &[String]) -> Option<String> {
    let bytes = fmt.as_bytes();
    let mut out = String::with_capacity(fmt.len());
    let mut pos = 0;
    let mut arg_idx = 0;
    while pos < bytes.len() {
        match bytes[pos] {
            b'\\' => {
                let &esc = bytes.get(pos + 1)?;
                match esc {
                    b'n' | b'r' => out.push('\n'),
                    b't' => out.push(' '),
                    b'0' if !bytes.get(pos + 2).is_some_and(|b| matches!(b, b'0'..=b'7')) => {
                        out.push(' ');
                    }
                    b'\\' => out.push('\\'),
                    _ => return None,
                }
                pos += 2;
            }
            b'%' => {
                let &spec = bytes.get(pos + 1)?;
                match spec {
                    b'%' => out.push('%'),
                    b's' => {
                        out.push_str(args.get(arg_idx)?);
                        arg_idx += 1;
                    }
                    _ => return None,
                }
                pos += 2;
            }
            _ => {
                let ch = fmt[pos..].chars().next()?;
                out.push(ch);
                pos += ch.len_utf8();
            }
        }
    }
    (arg_idx == args.len()).then_some(out)
}

fn unescape_simple_escapes(raw: &str) -> String {
    raw.replace("\\n", "\n")
        .replace("\\r", "\n")
        .replace("\\t", " ")
        .replace("\\0", " ")
}
