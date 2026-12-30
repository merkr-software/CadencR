//! Text that upstream commands (`echo`, `printf`, `cat <<EOF`) hand to a sink.

use std::path::Path;

use super::super::destructive::positional_args;
use super::super::paths::{has_shell_expansion, PathEnv};
use super::super::shell::Segment;
use super::segment::resolve_segment_command;

pub(super) fn try_known_producer(seg: &Segment, cwd: &Path, env: &PathEnv) -> Option<String> {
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

pub(super) fn collect_best_effort_payloads(
    upstream: &[Segment],
    cwd: &Path,
    env: &PathEnv,
) -> Vec<String> {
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
            // zsh and `/bin/sh` read these as line breaks, bash does not.
            if !interpret_escapes && matches!(next, b'n' | b'r' | b't') {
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
