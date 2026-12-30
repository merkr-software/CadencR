//! Shell command wrapper unwrapping (`env`, `timeout`, `xargs`, `command`,
//! control keywords).

mod flags;

use std::path::{Path, PathBuf};

use super::names::basename;
use super::paths::{apply_cd, PathEnv};
use super::shell::{is_env_assignment, parse_command_line};

use self::flags::{flag_length, skip_flags, wrapper_flags, ENV_FLAGS};

const SHELL_PREFIX_KEYWORDS: &[&str] = &[
    "!", "{", "if", "then", "else", "elif", "do", "while", "until", "coproc",
];

pub(super) enum Unwrapped<'a> {
    Command(&'a str, &'a [String]),
    /// A line the wrapper gives to a shell.
    ShellText(String),
    OwnedCommand(Vec<String>),
    /// Pure command introspection (e.g. `command -v sudo`), not execution.
    Introspection,
    /// Shell text that could not be flattened to a single simple command.
    AmbiguousSplit(String),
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
    let wrapper = basename(first);
    match wrapper {
        "command" => {
            return match unwrap_command_builtin(rest) {
                CommandBuiltin::Introspection => Step::Done(Unwrapped::Introspection),
                CommandBuiltin::Exec(next) => Step::Continue(next),
            }
        }
        // zsh: `repeat 3 make`.
        "repeat" => return Step::Continue(rest.get(1..).unwrap_or(&[])),
        "env" => {
            return match unwrap_env(rest, effective_cwd, prev_cwd, unknown_cwd, env) {
                EnvUnwrap::Rest(next) => Step::Continue(next),
                EnvUnwrap::Owned(combined) => Step::Done(Unwrapped::OwnedCommand(combined)),
                EnvUnwrap::AmbiguousSplit(script) => {
                    Step::Done(Unwrapped::AmbiguousSplit(script.to_owned()))
                }
                EnvUnwrap::Ambiguous => Step::Done(Unwrapped::Ambiguous),
            }
        }
        _ => {}
    }
    let Some(flags) = wrapper_flags(wrapper) else {
        return Step::Done(Unwrapped::Command(first, rest));
    };
    let Some(after) = skip_flags(rest, &flags) else {
        return Step::Done(Unwrapped::Ambiguous);
    };
    match wrapper {
        "timeout" => Step::Continue(after.get(1..).unwrap_or(&[])),
        // `watch` gives its arguments to a shell, as one line.
        "watch" if !after.is_empty() => Step::Done(Unwrapped::ShellText(after.join(" "))),
        _ => Step::Continue(after),
    }
}

/// What `xargs` runs when no command follows its options and wrappers: the
/// operands themselves, as in `xargs env`.
pub(super) fn xargs_runs_its_input(words: &[String]) -> bool {
    let Some(at) = words.iter().position(|word| basename(word) == "xargs") else {
        return false;
    };
    wrapper_flags("xargs")
        .and_then(|flags| skip_flags(&words[at + 1..], &flags))
        .is_none_or(|rest| !rest.is_empty())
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
        if is_env_assignment(arg) {
            args = &args[1..];
            continue;
        }
        if !arg.starts_with('-') {
            break;
        }
        match flag_length(args, &ENV_FLAGS) {
            Some(length) => args = &args[length..],
            None => return EnvUnwrap::Ambiguous,
        }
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
