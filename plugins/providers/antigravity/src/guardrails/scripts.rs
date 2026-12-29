//! Inline script inspection (`python -c`, `node -e`/`-p`, `bun -e`, heredocs),
//! protected-write/delete enforcement inside script bodies, fork-bomb
//! detection, and fallback scanner for unclosed quotes.

mod scan;
mod targets;

use std::path::Path;

use crate::access::AccessMode;

use self::scan::{
    contains_word, extract_string_literals, has_mutating_open_call, starts_with_root_literal,
};
use self::targets::{
    check_candidates_once, collect_script_path_candidates, delete_targets_safely_established,
    has_delete_marker, has_move_marker, write_targets_safely_established, DELETE_MARKERS,
    HOME_MARKERS, WRITE_MARKERS,
};
use super::paths::{EvalVerdict, PathContext, PathEnv};

pub(super) const PRIV_ESC_BINS: &[&str] = &[
    "sudo", "su", "doas", "pkexec", "pfexec", "run0", "dzdo", "gsudo", "sudoedit",
];

pub(super) const SCRIPT_RUNNERS: &[&str] = &[
    "python", "python3", "node", "deno", "bun", "ruby", "perl", "php",
];

const PROCESS_SPAWN_MARKERS: &[&str] = &[
    "subprocess",
    "os.system",
    "os.popen",
    "os.exec",
    "posix_spawn",
    "pty.spawn",
    "execsync",
    "execfile",
    "spawn(",
    "spawnsync",
    "child_process",
    "deno.command",
    "bun.spawn",
    "bun.$",
    "system(",
    "open3",
    "io.popen",
    "shell_exec",
    "passthru",
    "proc_open",
    "backtick",
];

pub(super) fn is_script_runner(exe: &str) -> bool {
    SCRIPT_RUNNERS.contains(&exe) || exe.starts_with("python3.") || exe.starts_with("python2.")
}

/// Extract the inline script body and any trailing positional arguments passed
/// to the script (e.g. `python3 -uc '<code>' arg1`, `node -p '<code>'`,
/// `perl -E '<code>'`).
pub(super) fn inline_script_parts<'a>(
    exe: &str,
    args: &'a [String],
) -> Option<(&'a str, &'a [String])> {
    let spec = script_flag_spec(exe)?;
    for (idx, arg) in args.iter().enumerate() {
        if arg == "--" {
            break;
        }
        if let Some(parts) = match_script_flag(arg, &args[idx + 1..], &spec) {
            return Some(parts);
        }
    }
    None
}

struct ScriptFlagSpec {
    short_chars: &'static [u8],
    long_flags: &'static [&'static str],
    subcommands: &'static [&'static str],
}

fn script_flag_spec(exe: &str) -> Option<ScriptFlagSpec> {
    let spec = match exe {
        e if e == "python"
            || e == "python3"
            || e.starts_with("python3.")
            || e.starts_with("python2.") =>
        {
            ScriptFlagSpec {
                short_chars: b"c",
                long_flags: &[],
                subcommands: &[],
            }
        }
        "node" => ScriptFlagSpec {
            short_chars: b"ep",
            long_flags: &["--eval", "--print"],
            subcommands: &[],
        },
        "bun" => ScriptFlagSpec {
            short_chars: b"e",
            long_flags: &["--eval"],
            subcommands: &["eval"],
        },
        "deno" => ScriptFlagSpec {
            short_chars: &[],
            long_flags: &[],
            subcommands: &["eval"],
        },
        "ruby" => ScriptFlagSpec {
            short_chars: b"e",
            long_flags: &[],
            subcommands: &[],
        },
        "perl" => ScriptFlagSpec {
            short_chars: b"eE",
            long_flags: &[],
            subcommands: &[],
        },
        "php" => ScriptFlagSpec {
            short_chars: b"r",
            long_flags: &[],
            subcommands: &[],
        },
        _ => return None,
    };
    Some(spec)
}

fn match_script_flag<'a>(
    arg: &'a str,
    rest: &'a [String],
    spec: &ScriptFlagSpec,
) -> Option<(&'a str, &'a [String])> {
    if spec.subcommands.contains(&arg) || spec.long_flags.contains(&arg) {
        return Some((rest.first()?.as_str(), &rest[1..]));
    }
    for long in spec.long_flags {
        if let Some(inline) = arg
            .strip_prefix(long)
            .and_then(|s| s.strip_prefix('='))
            .filter(|s| !s.is_empty())
        {
            return Some((inline, rest));
        }
    }
    if arg.starts_with('-') && !arg.starts_with("--") && arg.len() >= 2 {
        let bytes = arg.as_bytes();
        for pos in 1..bytes.len() {
            if spec.short_chars.contains(&bytes[pos]) {
                let inline = &arg[pos + 1..];
                return if inline.is_empty() {
                    Some((rest.first()?.as_str(), &rest[1..]))
                } else {
                    Some((inline, rest))
                };
            }
            if !bytes[pos].is_ascii_alphabetic() {
                break;
            }
        }
    }
    None
}

/// Evaluate an inline script body for privilege escalation, catastrophic
/// deletes, protected writes, and unestablished mutation targets.
pub(super) fn evaluate_inline_script(
    exe: &str,
    code: &str,
    extra_args: &[String],
    access: AccessMode,
    cwd: &Path,
    cwd_unknown: bool,
    ctx: &PathContext<'_>,
) -> EvalVerdict {
    let lower = code.to_ascii_lowercase();
    if let Some(reason) = check_inline_priv_esc(exe, &lower) {
        return EvalVerdict::Deny(reason);
    }

    let has_delete = has_delete_marker(&lower);
    let has_move = has_move_marker(&lower);
    let has_open = has_mutating_open_call(&lower);
    let has_write = WRITE_MARKERS.iter().any(|m| lower.contains(m)) || has_open;
    if !has_delete && !has_write && access != AccessMode::AutoReview {
        return EvalVerdict::Allow;
    }

    let has_home = HOME_MARKERS.iter().any(|m| lower.contains(m));
    let has_xdg = lower.contains("xdg_data_home");
    let literals = extract_string_literals(code);
    let candidates =
        collect_script_path_candidates(has_home, has_xdg, &literals, extra_args, ctx.env);

    if has_delete {
        if let Some(reason) = check_inline_root_or_home_delete(exe, &lower, has_home, ctx.env) {
            return EvalVerdict::Deny(reason);
        }
    }

    let mut ask_user = cwd_unknown && (has_delete || has_write);
    if let Some(denied) = check_candidates_once(
        &candidates,
        has_delete || has_move,
        has_write || has_delete,
        access,
        cwd,
        ctx,
    )
    .fold(&mut ask_user)
    {
        return denied;
    }

    let has_home_or_xdg = has_home || has_xdg;
    if has_delete
        && !delete_targets_safely_established(code, &lower, has_home_or_xdg, access, cwd, ctx)
    {
        ask_user = true;
    }
    if has_write
        && !write_targets_safely_established(
            code,
            &lower,
            has_home_or_xdg,
            has_open,
            access,
            cwd,
            ctx,
        )
    {
        ask_user = true;
    }
    EvalVerdict::from_ask(ask_user)
}

fn check_inline_priv_esc(exe: &str, lower: &str) -> Option<String> {
    let spawns_process = PROCESS_SPAWN_MARKERS
        .iter()
        .any(|marker| lower.contains(marker));
    if !spawns_process {
        return None;
    }
    for bin in PRIV_ESC_BINS {
        if contains_word(lower, bin) {
            return Some(format!(
                "privilege escalation (`{bin}`) inside `{exe}` script is forbidden"
            ));
        }
    }
    if lower.contains("administrator privileges") {
        return Some(format!(
            "privilege escalation inside `{exe}` script is forbidden"
        ));
    }
    None
}

fn check_inline_root_or_home_delete(
    exe: &str,
    lower: &str,
    has_home: bool,
    env: &PathEnv,
) -> Option<String> {
    let targets_home = has_home
        || env
            .home
            .as_deref()
            .and_then(Path::to_str)
            .map(str::to_ascii_lowercase)
            .is_some_and(|h| {
                lower.contains(&format!("\"{h}\""))
                    || lower.contains(&format!("'{h}'"))
                    || lower.contains(&format!("\"{h}/\""))
                    || lower.contains(&format!("'{h}/'"))
            });
    if targets_home {
        return Some(format!(
            "deleting the user's home directory or root inside `{exe}` script is forbidden"
        ));
    }
    for marker in DELETE_MARKERS {
        for (start, _) in lower.match_indices(marker) {
            if starts_with_root_literal(lower[start + marker.len()..].trim_start()) {
                return Some(format!(
                    "deleting the user's home directory or root inside `{exe}` script is forbidden"
                ));
            }
        }
    }
    None
}

pub(super) fn is_fork_bomb(script: &str) -> bool {
    if !(script.contains('{')
        && script.contains('|')
        && script.contains('&')
        && script.contains(':'))
    {
        return false;
    }
    let compact: String = script.chars().filter(|c| !c.is_whitespace()).collect();
    compact.contains(":(){:|:&};:") || compact.contains("(){:|:&};")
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
