//! Shell command wrapper unwrapping (`env`, `timeout`, `xargs`, `command`,
//! control keywords) and `AutoReview` read-sensitivity predicates.

use std::path::{Path, PathBuf};

use super::destructive::{basename, positional_args};
use super::paths::{apply_cd, is_sensitive_read_path, PathContext, PathEnv};
use super::shell::{is_env_assignment, parse_command_line};

pub(super) const SHELL_BINS: &[&str] = &[
    "sh", "bash", "zsh", "dash", "ksh", "ash", "fish", "csh", "tcsh",
];

const SHELL_PREFIX_KEYWORDS: &[&str] = &[
    "!", "{", "if", "then", "else", "elif", "do", "while", "until", "coproc",
];

const ENV_VALUE_FLAGS: &[&str] = &[
    "-u",
    "--unset",
    "-P",
    "-a",
    "--argv0",
    "--block-signal",
    "--default-signal",
    "--ignore-signal",
];

pub(super) enum Unwrapped<'a> {
    Command(&'a str, &'a [String]),
    OwnedCommand(Vec<String>),
    /// Pure command introspection (e.g. `command -v sudo`), not execution.
    Introspection,
    /// `env -S` payload that could not be flattened to a single simple command.
    AmbiguousSplit(&'a str),
    /// Wrapper invocation whose target command could not be established safely.
    Ambiguous,
}

/// Strip leading shell control keywords and wrapper executables (`env`,
/// `nohup`, `timeout`, `xargs`, `nice`, `command`, etc.).
pub(super) fn unwrap_command<'a>(
    mut words: &'a [String],
    effective_cwd: &mut PathBuf,
    prev_cwd: &Path,
    unknown_cwd: &mut bool,
    env: &PathEnv,
) -> Option<Unwrapped<'a>> {
    for _ in 0..8 {
        words = strip_leading_prefixes(words);
        let first = words.first()?;
        let rest = &words[1..];
        match unwrap_step(first, rest, effective_cwd, prev_cwd, unknown_cwd, env) {
            Step::Continue(next) => words = next,
            Step::Done(result) => return Some(result),
        }
    }
    Some(Unwrapped::Ambiguous)
}

enum Step<'a> {
    Continue(&'a [String]),
    Done(Unwrapped<'a>),
}

fn strip_leading_prefixes(mut words: &[String]) -> &[String] {
    while let Some(first) = words.first() {
        if is_env_assignment(first) || SHELL_PREFIX_KEYWORDS.contains(&first.as_str()) {
            words = &words[1..];
        } else {
            break;
        }
    }
    words
}

fn unwrap_step<'a>(
    first: &'a str,
    rest: &'a [String],
    effective_cwd: &mut PathBuf,
    prev_cwd: &Path,
    unknown_cwd: &mut bool,
    env: &PathEnv,
) -> Step<'a> {
    match basename(first) {
        "command" => match unwrap_command_builtin(rest) {
            CommandBuiltin::Introspection => Step::Done(Unwrapped::Introspection),
            CommandBuiltin::Exec(next) => Step::Continue(next),
        },
        "builtin" | "nohup" | "setsid" | "time" => Step::Continue(skip_flags(rest, &[])),
        "exec" => Step::Continue(skip_flags(rest, &["-a"])),
        "nice" => Step::Continue(skip_flags(rest, &["-n"])),
        "ionice" => Step::Continue(skip_flags(rest, &["-c", "-n", "-p", "-P", "-u"])),
        "stdbuf" => Step::Continue(skip_flags(rest, &["-i", "-o", "-e"])),
        "watch" => Step::Continue(skip_flags(rest, &["-n", "--interval"])),
        "arch" => Step::Continue(skip_flags(rest, &["-arch"])),
        "caffeinate" => Step::Continue(skip_flags(rest, &["-t", "-w"])),
        "timeout" => {
            let after = skip_flags(rest, &["-k", "-s", "--kill-after", "--signal"]);
            Step::Continue(after.get(1..).unwrap_or(&[]))
        }
        "xargs" => Step::Continue(skip_flags(
            rest,
            &[
                "-n",
                "-L",
                "-l",
                "-P",
                "-I",
                "-J",
                "-s",
                "-d",
                "-E",
                "-a",
                "--max-args",
                "--max-procs",
                "--replace",
                "--delimiter",
            ],
        )),
        "env" => match unwrap_env(rest, effective_cwd, prev_cwd, unknown_cwd, env) {
            EnvUnwrap::Rest(next) => Step::Continue(next),
            EnvUnwrap::Owned(combined) => Step::Done(Unwrapped::OwnedCommand(combined)),
            EnvUnwrap::AmbiguousSplit(script) => Step::Done(Unwrapped::AmbiguousSplit(script)),
            EnvUnwrap::Ambiguous => Step::Done(Unwrapped::Ambiguous),
        },
        _ => Step::Done(Unwrapped::Command(first, rest)),
    }
}

enum CommandBuiltin<'a> {
    Introspection,
    Exec(&'a [String]),
}

fn unwrap_command_builtin<'a>(mut args: &'a [String]) -> CommandBuiltin<'a> {
    while let Some(arg) = args.first() {
        if arg == "--" {
            return CommandBuiltin::Exec(&args[1..]);
        }
        if arg.starts_with('-') && arg.len() > 1 {
            if !arg.starts_with("--") && arg[1..].bytes().any(|b| matches!(b, b'v' | b'V')) {
                return CommandBuiltin::Introspection;
            }
            args = &args[1..];
            continue;
        }
        break;
    }
    CommandBuiltin::Exec(args)
}

enum EnvUnwrap<'a> {
    Rest(&'a [String]),
    Owned(Vec<String>),
    AmbiguousSplit(&'a str),
    Ambiguous,
}

enum OptionArg<'a> {
    Found(&'a str, &'a [String]),
    MissingValue,
    NotMatched,
}

fn take_env_option_arg<'a>(args: &'a [String], long: &str, short: u8) -> OptionArg<'a> {
    let Some(arg) = args.first() else {
        return OptionArg::NotMatched;
    };
    if arg == long {
        return match args.get(1) {
            Some(val) => OptionArg::Found(val.as_str(), &args[2..]),
            None => OptionArg::MissingValue,
        };
    }
    if let Some(val) = arg.strip_prefix(long).and_then(|s| s.strip_prefix('=')) {
        return OptionArg::Found(val, &args[1..]);
    }
    if let Some(inline) = strip_short_cluster_arg(arg, short) {
        return if inline.is_empty() {
            match args.get(1) {
                Some(val) => OptionArg::Found(val.as_str(), &args[2..]),
                None => OptionArg::MissingValue,
            }
        } else {
            OptionArg::Found(inline, &args[1..])
        };
    }
    OptionArg::NotMatched
}

fn unwrap_env<'a>(
    mut args: &'a [String],
    effective_cwd: &mut PathBuf,
    prev_cwd: &Path,
    unknown_cwd: &mut bool,
    env: &PathEnv,
) -> EnvUnwrap<'a> {
    while let Some(arg) = args.first() {
        if arg == "--" {
            return EnvUnwrap::Rest(&args[1..]);
        }
        match take_env_option_arg(args, "--split-string", b'S') {
            OptionArg::Found(script, rest) => return split_env_string(script, rest),
            OptionArg::MissingValue => return EnvUnwrap::Ambiguous,
            OptionArg::NotMatched => {}
        }
        match take_env_option_arg(args, "--chdir", b'C') {
            OptionArg::Found(dir, rest) => {
                match apply_cd(Some(dir), effective_cwd, prev_cwd, env) {
                    Some(next) => *effective_cwd = next,
                    None => *unknown_cwd = true,
                }
                args = rest;
                continue;
            }
            OptionArg::MissingValue => return EnvUnwrap::Ambiguous,
            OptionArg::NotMatched => {}
        }
        if ENV_VALUE_FLAGS.contains(&arg.as_str()) {
            if args.len() < 2 {
                return EnvUnwrap::Ambiguous;
            }
            args = &args[2..];
            continue;
        }
        if arg.starts_with('-') || is_env_assignment(arg) {
            args = &args[1..];
            continue;
        }
        break;
    }
    EnvUnwrap::Rest(args)
}

/// Match short flag clusters such as `-S...`, `-iS...`, `-iS`, `-C...`, `-iC`.
fn strip_short_cluster_arg(arg: &str, flag: u8) -> Option<&str> {
    if !arg.starts_with('-') || arg.starts_with("--") || arg.len() < 2 {
        return None;
    }
    let bytes = arg.as_bytes();
    for idx in 1..bytes.len() {
        if bytes[idx] == flag {
            return Some(&arg[idx + 1..]);
        }
        if !matches!(bytes[idx], b'i' | b'0' | b'v') {
            return None;
        }
    }
    None
}

fn split_env_string<'a>(script: &'a str, trailing: &'a [String]) -> EnvUnwrap<'a> {
    let parsed = parse_command_line(script);
    if !parsed.complete || parsed.pipelines.len() != 1 || parsed.pipelines[0].segments.len() != 1 {
        return EnvUnwrap::AmbiguousSplit(script);
    }
    let seg = &parsed.pipelines[0].segments[0];
    if !seg.write_redirects.is_empty()
        || !seg.read_redirects.is_empty()
        || !seg.heredocs.is_empty()
        || !seg.herestrings.is_empty()
        || !seg.embedded_scripts.is_empty()
        || seg.words.is_empty()
    {
        return EnvUnwrap::AmbiguousSplit(script);
    }
    // Prepend `"env"` so leading env flags inside `-S` (e.g. `env -S "-i sudo id"`
    // or `env -S "-C ~ rm -rf" .`) are re-processed by `unwrap_env`.
    let mut combined = Vec::with_capacity(1 + seg.words.len() + trailing.len());
    combined.push("env".to_owned());
    combined.extend(seg.words.iter().cloned());
    combined.extend(trailing.iter().cloned());
    EnvUnwrap::Owned(combined)
}

fn skip_flags<'a>(mut args: &'a [String], value_flags: &[&str]) -> &'a [String] {
    while let Some(arg) = args.first() {
        if arg == "--" {
            return &args[1..];
        }
        if value_flags.contains(&arg.as_str()) {
            args = args.get(2..).unwrap_or(&[]);
            continue;
        }
        if arg.starts_with('-') && arg.len() > 1 {
            args = &args[1..];
            continue;
        }
        break;
    }
    args
}

pub(super) fn requires_review_in_auto_mode(
    exe: &str,
    args: &[String],
    read_redirects: &[String],
    cwd: &Path,
    ctx: &PathContext<'_>,
) -> bool {
    if exe.contains('$') {
        return true;
    }
    if read_redirects
        .iter()
        .any(|path| is_sensitive_read_path(path, cwd, ctx))
    {
        return true;
    }
    if exe == "dd"
        && args.iter().any(|arg| {
            arg.strip_prefix("if=")
                .is_some_and(|src| is_sensitive_read_path(src, cwd, ctx))
        })
    {
        return true;
    }
    positional_args(args, &[])
        .into_iter()
        .any(|arg| is_sensitive_read_path(arg, cwd, ctx))
}

/// Extract the command string passed to `sh -c` / `bash -lc` / `sh -c --` /
/// `bash -c -e` (respecting POSIX option scanning where `-c` is a boolean flag
/// and the script is the first non-option operand).
pub(super) fn shell_dash_c_script(args: &[String]) -> Option<&str> {
    let mut saw_c = false;
    let mut idx = 0;
    while idx < args.len() {
        let arg = &args[idx];
        if arg == "--" {
            return saw_c
                .then(|| args.get(idx + 1).map(String::as_str))
                .flatten();
        }
        if matches!(arg.as_str(), "-o" | "+o") {
            idx += 2;
            continue;
        }
        if arg.starts_with("--") && arg.len() > 2 {
            idx += 1;
            continue;
        }
        if (arg.starts_with('-') || arg.starts_with('+'))
            && arg.len() > 1
            && arg[1..].bytes().all(|b| b.is_ascii_alphabetic())
        {
            if arg.starts_with('-') && arg[1..].contains('c') {
                saw_c = true;
            }
            idx += 1;
            continue;
        }
        return saw_c.then_some(arg.as_str());
    }
    None
}
