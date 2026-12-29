//! Shell command wrapper unwrapping (`env`, `timeout`, `xargs`, control keywords)
//! and `AutoReview` escalation predicates for shell commands.

use std::path::{Path, PathBuf};

use super::destructive::{
    basename, git_subcommand, has_recursive_flag, has_short_or_long_flag, positional_args,
    DELETE_BINS,
};
use super::paths::{
    apply_cd, is_inside_workspace_or_tmp, is_sensitive_read_path, PathContext, PathEnv,
};
use super::scripts::is_script_runner;
use super::shell::{is_env_assignment, Pipeline, Segment};

pub(super) const SHELL_BINS: &[&str] = &[
    "sh", "bash", "zsh", "dash", "ksh", "ash", "fish", "csh", "tcsh",
];

const SHELL_PREFIX_KEYWORDS: &[&str] = &[
    "!", "{", "if", "then", "else", "elif", "do", "while", "until", "coproc",
];

pub(super) enum Unwrapped<'a> {
    Command(&'a str, &'a [String]),
    SplitScript(&'a str),
    TooDeep,
}

/// Strip leading shell control keywords and wrapper executables (`env`,
/// `nohup`, `timeout`, `xargs`, `nice`, etc.) so `env sudo ...` or
/// `{ rm -rf ~; }` resolves to the real executable.
pub(super) fn unwrap_command<'a>(
    mut words: &'a [String],
    effective_cwd: &mut PathBuf,
    prev_cwd: &Path,
    env: &PathEnv,
) -> Option<Unwrapped<'a>> {
    for _ in 0..8 {
        while let Some(first) = words.first() {
            if is_env_assignment(first) || SHELL_PREFIX_KEYWORDS.contains(&first.as_str()) {
                words = &words[1..];
            } else {
                break;
            }
        }
        let first = words.first()?;
        let rest = &words[1..];
        match basename(first) {
            "command" | "builtin" | "nohup" | "setsid" | "time" => {
                words = skip_flags(rest, &[]);
            }
            "exec" => words = skip_flags(rest, &["-a"]),
            "nice" => words = skip_flags(rest, &["-n"]),
            "ionice" => words = skip_flags(rest, &["-c", "-n", "-p", "-P", "-u"]),
            "stdbuf" => words = skip_flags(rest, &["-i", "-o", "-e"]),
            "watch" => words = skip_flags(rest, &["-n", "--interval"]),
            "arch" => words = skip_flags(rest, &["-arch"]),
            "caffeinate" => words = skip_flags(rest, &["-t", "-w"]),
            "timeout" => {
                let after = skip_flags(rest, &["-k", "-s", "--kill-after", "--signal"]);
                words = after.get(1..).unwrap_or(&[]);
            }
            "xargs" => {
                words = skip_flags(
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
                );
            }
            "env" => match unwrap_env(rest, effective_cwd, prev_cwd, env) {
                EnvUnwrap::Rest(next) => words = next,
                EnvUnwrap::SplitString(script) => return Some(Unwrapped::SplitScript(script)),
            },
            _ => return Some(Unwrapped::Command(first.as_str(), rest)),
        }
    }
    Some(Unwrapped::TooDeep)
}

enum EnvUnwrap<'a> {
    Rest(&'a [String]),
    SplitString(&'a str),
}

fn unwrap_env<'a>(
    mut args: &'a [String],
    effective_cwd: &mut PathBuf,
    prev_cwd: &Path,
    env: &PathEnv,
) -> EnvUnwrap<'a> {
    while let Some(arg) = args.first() {
        if arg == "--" {
            return EnvUnwrap::Rest(&args[1..]);
        }
        if matches!(arg.as_str(), "-S" | "--split-string") {
            if let Some(script) = args.get(1) {
                return EnvUnwrap::SplitString(script.as_str());
            }
        }
        if let Some(script) = arg
            .strip_prefix("--split-string=")
            .or_else(|| arg.strip_prefix("-S").filter(|s| !s.is_empty()))
        {
            return EnvUnwrap::SplitString(script);
        }
        if matches!(arg.as_str(), "-C" | "--chdir") {
            if let Some(dir) = args.get(1) {
                *effective_cwd = apply_cd(Some(dir), effective_cwd, prev_cwd, env);
                args = &args[2..];
                continue;
            }
        }
        if let Some(dir) = arg
            .strip_prefix("--chdir=")
            .or_else(|| arg.strip_prefix("-C").filter(|s| !s.is_empty()))
        {
            *effective_cwd = apply_cd(Some(dir), effective_cwd, prev_cwd, env);
            args = &args[1..];
            continue;
        }
        if matches!(arg.as_str(), "-u" | "--unset") {
            args = args.get(2..).unwrap_or(&[]);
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

pub(super) fn skip_flags<'a>(mut args: &'a [String], value_flags: &[&str]) -> &'a [String] {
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
    segment: &Segment,
    cwd: &Path,
    ctx: &PathContext<'_>,
) -> bool {
    if exe.contains('$') {
        return true;
    }
    if exe == "git" && is_destructive_git(args, cwd, ctx.env) {
        return true;
    }
    if exe == "rm"
        && has_recursive_flag(args)
        && positional_args(args, &[])
            .into_iter()
            .any(|target| !is_inside_workspace_or_tmp(target, cwd, ctx))
    {
        return true;
    }
    if segment
        .read_redirects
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

fn is_destructive_git(args: &[String], cwd: &Path, env: &PathEnv) -> bool {
    let Some((_, sub, rest)) = git_subcommand(args, cwd, env) else {
        return false;
    };
    match sub {
        "push" => rest.iter().any(|arg| {
            matches!(
                arg.as_str(),
                "-f" | "--force" | "--force-with-lease" | "--mirror"
            ) || arg.starts_with("--force-with-lease=")
                || (arg.starts_with('+') && arg.len() > 1)
        }),
        "reset" => rest.iter().any(|arg| arg == "--hard"),
        "clean" => has_short_or_long_flag(rest, 'f', "--force"),
        _ => false,
    }
}

fn segment_exe<'a>(
    segment: &'a Segment,
    cwd: &Path,
    env: &PathEnv,
) -> Option<(&'a str, &'a [String])> {
    let mut scratch = cwd.to_path_buf();
    match unwrap_command(&segment.words, &mut scratch, cwd, env) {
        Some(Unwrapped::Command(bin, rest)) => Some((basename(bin), rest)),
        _ => None,
    }
}

pub(super) fn pipeline_has_sink(
    pipeline: &Pipeline,
    include_runners: bool,
    cwd: &Path,
    env: &PathEnv,
) -> bool {
    pipeline.segments.len() >= 2
        && pipeline.segments[1..].iter().any(|seg| {
            segment_exe(seg, cwd, env).is_some_and(|(exe, _)| {
                SHELL_BINS.contains(&exe) || (include_runners && is_script_runner(exe))
            })
        })
}

pub(super) fn is_piped_remote_or_encoded_exec(
    pipeline: &Pipeline,
    cwd: &Path,
    env: &PathEnv,
) -> bool {
    if !pipeline_has_sink(pipeline, true, cwd, env) {
        return false;
    }
    pipeline.segments[..pipeline.segments.len() - 1]
        .iter()
        .any(|seg| {
            segment_exe(seg, cwd, env).is_some_and(|(exe, args)| {
                matches!(exe, "curl" | "wget" | "fetch")
                    || (exe == "base64"
                        && args
                            .iter()
                            .any(|arg| matches!(arg.as_str(), "-d" | "-D" | "--decode")))
            })
        })
}

pub(super) fn pipeline_has_xargs_delete(pipeline: &Pipeline, cwd: &Path, env: &PathEnv) -> bool {
    pipeline.segments.len() >= 2
        && pipeline.segments[1..].iter().any(|seg| {
            seg.words.iter().any(|w| basename(w) == "xargs")
                && segment_exe(seg, cwd, env).is_some_and(|(exe, _)| DELETE_BINS.contains(&exe))
        })
}

pub(super) fn piped_shell_payloads(pipeline: &Pipeline, cwd: &Path, env: &PathEnv) -> Vec<String> {
    let mut payloads = Vec::new();
    for seg in &pipeline.segments[..pipeline.segments.len().saturating_sub(1)] {
        let Some((exe, args)) = segment_exe(seg, cwd, env) else {
            continue;
        };
        if matches!(exe, "echo" | "printf") {
            let trimmed = strip_leading_echo_flags(args);
            if !trimmed.is_empty() {
                payloads.push(unescape_printf_whitespace(&trimmed.join(" ")));
            }
        }
    }
    payloads
}

fn strip_leading_echo_flags(mut args: &[String]) -> &[String] {
    while let Some(first) = args.first() {
        if first.starts_with('-')
            && first.len() > 1
            && first[1..].bytes().all(|b| matches!(b, b'n' | b'e' | b'E'))
        {
            args = &args[1..];
        } else {
            break;
        }
    }
    args
}

fn unescape_printf_whitespace(raw: &str) -> String {
    raw.replace("\\n", "\n")
        .replace("\\r", "\n")
        .replace("\\t", " ")
        .replace("\\0", " ")
}

pub(super) fn shell_dash_c_script(args: &[String]) -> Option<&str> {
    for (idx, arg) in args.iter().enumerate() {
        if arg == "--" {
            break;
        }
        let is_c = arg == "-c"
            || (arg.starts_with('-')
                && !arg.starts_with("--")
                && arg[1..].chars().all(|c| c.is_ascii_alphabetic())
                && arg[1..].contains('c'));
        if is_c {
            return args.get(idx + 1).map(String::as_str);
        }
    }
    None
}
