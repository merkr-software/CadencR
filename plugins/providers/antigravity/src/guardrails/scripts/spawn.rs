//! Processes started by inline code, and the file changes of the languages
//! that are not read precisely.

use super::source::{contains_word, word_positions, Language, Source};
use super::values::Values;

/// Markers that start a process or run generated code, in any language.
const SPAWN_MARKERS: &[&str] = &[
    "subprocess",
    "os.system",
    "os.popen",
    "os.exec",
    "os.spawn",
    "os.startfile",
    "posix_spawn",
    "pty.spawn",
    "execsync",
    "execfile",
    "spawn(",
    "spawnsync",
    "deno.command",
    "deno.run(",
    "bun.spawn",
    "bun.$",
    "system(",
    "system.cmd",
    "open3",
    "popen",
    "shell_exec",
    "passthru",
    "proc_open",
    "backtick",
    "os.execute",
];

/// Modules whose only purpose is to run commands or generated code.
const SPAWN_MODULES: &[&str] = &[
    "child_process",
    "node:child_process",
    "vm",
    "node:vm",
    "execa",
    "zx",
    "zx/globals",
    "shelljs",
    "cross-spawn",
];

/// Python modules an expression must not reach through `getattr`.
const DYNAMIC_ACCESS: &[&str] = &[
    "getattr(os",
    "getattr(shutil",
    "getattr(sys",
    "getattr(path",
    "globals()[",
    "sys.modules",
    "os.__dict__",
    "globalthis[",
    "process.binding",
];

/// Functions that receive a command.
const SPAWN_CALLEES: &[&str] = &[
    "system",
    "popen",
    "run",
    "call",
    "check_call",
    "check_output",
    "getoutput",
    "getstatusoutput",
    "create_subprocess_shell",
    "create_subprocess_exec",
    "exec",
    "execsync",
    "execfile",
    "execfilesync",
    "execasync",
    "execl",
    "execle",
    "execlp",
    "execv",
    "execve",
    "execvp",
    "execvpe",
    "spawn",
    "spawnsync",
    "spawnl",
    "spawnlp",
    "spawnv",
    "spawnvp",
    "command",
    "execa",
    "execacommand",
    "$",
];

/// What runs a process or generated code in a language, as whole words.
fn spawn_words(source: &Source<'_>, exe: &str) -> &'static [&'static str] {
    match source.language {
        Language::Python => {
            return &[
                "exec",
                "eval",
                "__import__",
                "import_module",
                "builtins",
                "__builtins__",
                "runpy",
                "ctypes",
                "pexpect",
                "pty",
                "paramiko",
            ];
        }
        Language::JavaScript => return &["eval", "createrequire"],
        Language::Other => {}
    }
    match exe {
        "perl" => &["system", "exec", "qx", "syscall", "fork"],
        "ruby" => &[
            "system",
            "exec",
            "spawn",
            "eval",
            "instance_eval",
            "send",
            "__send__",
            "public_send",
            "method",
        ],
        "php" => &[
            "system",
            "exec",
            "eval",
            "assert",
            "call_user_func",
            "pcntl_exec",
        ],
        "lua" | "luajit" => &["execute", "load", "loadstring", "dofile"],
        "Rscript" | "R" => &["system", "system2", "eval", "source"],
        "julia" => &["run", "eval", "pipeline"],
        "elixir" => &["system", "eval_string", "cmd", "spawn"],
        "osascript" => &[
            "do shell script",
            "doshellscript",
            "do script",
            "doscript",
            "system events",
            "run script",
            "terminal",
            "objc",
        ],
        _ => &[],
    }
}

/// Whether the code starts processes, or builds code this scan cannot follow.
pub(crate) fn starts_processes(source: &Source<'_>, exe: &str) -> bool {
    let lower = &source.lower;
    if SPAWN_MARKERS.iter().any(|marker| lower.contains(marker))
        || DYNAMIC_ACCESS.iter().any(|marker| lower.contains(marker))
        || source
            .literals
            .iter()
            .any(|literal| SPAWN_MODULES.contains(&literal.value.as_str()))
    {
        return true;
    }
    if imports_process_functions(source) {
        return true;
    }
    let runs_code = spawn_words(source, exe).iter().any(|word| {
        word_positions(lower, word).any(|at| {
            // `model.eval()`, `/x/.exec(y)`: a method of something else.
            source.language == Language::Other
                || !matches!(*word, "eval" | "exec")
                || !lower[..at].trim_end().ends_with('.')
        })
    });
    if runs_code {
        return true;
    }
    match exe {
        "perl" | "ruby" | "php" => {
            lower.contains('`')
                || ["%x", "\"|", "'|", "|\"", "|'", "-|", "|-"]
                    .iter()
                    .any(|marker| lower.contains(marker))
                || evaluates_a_string(lower)
        }
        "julia" => lower.contains('`'),
        _ if source.language == Language::JavaScript => {
            source.code.contains("Function(")
                || lower.contains("$`")
                || lower.contains(".eval(")
                || has_dynamic_call(source, "require(")
                || has_dynamic_call(source, "import(")
        }
        _ => false,
    }
}

/// `from os import system as s`.
fn imports_process_functions(source: &Source<'_>) -> bool {
    const FUNCTIONS: &[&str] = &["system", "popen", "exec", "spawn", "fork", "posix"];
    source.lower.lines().any(|line| {
        line.split_once("from os import").is_some_and(|(_, names)| {
            names
                .split(|c: char| !(c.is_ascii_alphanumeric() || c == '_'))
                .any(|name| FUNCTIONS.iter().any(|start| name.starts_with(start)))
        })
    })
}

/// perl `eval $code`, as opposed to the `eval { ... }` block.
fn evaluates_a_string(lower: &str) -> bool {
    word_positions(lower, "eval").any(|at| !lower[at + 4..].trim_start().starts_with('{'))
}

fn has_dynamic_call(source: &Source<'_>, call: &str) -> bool {
    source.lower.match_indices(call).any(|(at, _)| {
        let start = at + call.len();
        let end = source.closing(start);
        let argument = source.code[start..end].trim();
        let is_literal = matches!(source.literals_in(start, end), [only]
            if !only.interpolated && only.end - only.start == argument.len());
        !is_literal
    })
}

/// Commands the code may start, for the deny rules only: literals read as a
/// shell line, and runs of adjacent literals read as an argv.
pub(crate) struct SpawnedCommands {
    pub(crate) lines: Vec<String>,
    pub(crate) argvs: Vec<Vec<String>>,
}

const MAX_SPAWNED: usize = 64;

pub(crate) fn spawned_commands(source: &Source<'_>) -> SpawnedCommands {
    let mut lines = Vec::new();
    let mut argvs: Vec<Vec<String>> = Vec::new();
    let mut run: Vec<String> = Vec::new();
    let mut previous_end = 0;
    let commands = source.is_precise().then(|| command_starts(source));
    let mut starts_command = true;
    for literal in &source.literals {
        let gap = source.code.get(previous_end..literal.start).unwrap_or("");
        let adjacent = !run.is_empty()
            && gap
                .replace("args:", "")
                .chars()
                .all(|c| c.is_whitespace() || matches!(c, ',' | '[' | ']' | '{' | '(' | ')'));
        if !adjacent {
            argvs.push(std::mem::take(&mut run));
            starts_command = commands
                .as_ref()
                .is_none_or(|starts| starts.contains(&literal.start));
        }
        if starts_command {
            if run.is_empty() || commands.is_none() {
                lines.push(literal.value.clone());
            }
            run.push(literal.value.clone());
        }
        previous_end = literal.end;
    }
    argvs.push(run);
    if !source.is_precise() {
        lines.extend(percent_literals(source.raw));
    }
    argvs.retain(|argv| argv.len() > 1);
    lines.truncate(MAX_SPAWNED);
    argvs.truncate(MAX_SPAWNED);
    SpawnedCommands { lines, argvs }
}

/// Where the first literal of each command starts: the first argument of a
/// spawning call, directly or through a variable.
fn command_starts(source: &Source<'_>) -> Vec<usize> {
    let values = Values::new(source, &[]);
    let mut out = Vec::new();
    for (at, _) in source.code.match_indices(['(', '`']) {
        let callee = source.lower[..at]
            .trim_end()
            .rsplit(|c: char| !(c.is_ascii_alphanumeric() || matches!(c, '_' | '$')))
            .next()
            .unwrap_or("");
        let is_alias = |name: &str| {
            source.lower.contains(&format!("as {name}")) && contains_word(&source.lower, "import")
        };
        if callee.is_empty() || !(SPAWN_CALLEES.contains(&callee) || is_alias(callee)) {
            continue;
        }
        if source.code.as_bytes()[at] == b'`' {
            out.push(at);
            continue;
        }
        let arguments = values.arguments_in((at + 1, source.closing(at + 1)));
        for range in arguments
            .first()
            .map(|first| values.origins(*first))
            .unwrap_or_default()
        {
            out.extend(
                source
                    .literals_in(range.0, range.1)
                    .first()
                    .map(|l| l.start),
            );
        }
    }
    out
}

/// Bodies of perl `qx{...}` and ruby `%x(...)`.
fn percent_literals(code: &str) -> Vec<String> {
    let mut out = Vec::new();
    for opener in ["qx", "%x"] {
        for (at, _) in code.match_indices(opener) {
            let rest = code[at + opener.len()..].trim_start();
            let Some(open) = rest.chars().next().filter(char::is_ascii_punctuation) else {
                continue;
            };
            let close = match open {
                '(' => ')',
                '{' => '}',
                '[' => ']',
                '<' => '>',
                other => other,
            };
            if let Some((body, _)) = rest[open.len_utf8()..].split_once(close) {
                out.push(body.to_owned());
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn starts(exe: &str, code: &str) -> bool {
        starts_processes(&Source::new(exe, code), exe)
    }

    #[test]
    fn tells_processes_from_ordinary_code() {
        for (exe, code) in [
            ("perl", "system \"ls\""),
            ("ruby", "`ls`"),
            ("python3", "exec(open('x').read())"),
            ("python3", "getattr(os, 'sys' + 'tem')('ls')"),
            ("python3", "from os import system as s; s('ls')"),
            ("node", "require('child' + '_process')"),
            ("node", "import cp from 'node:child_process'"),
            ("node", "new Function('return 1')()"),
            ("bun", "import {$} from 'bun'; await $`ls`"),
            ("osascript", "a.doShellScript('ls')"),
        ] {
            assert!(starts(exe, code), "{exe}: {code}");
        }
        for (exe, code) in [
            ("python3", "import ast; ast.literal_eval('1')"),
            ("python3", "model.eval(); print('import subprocess')"),
            ("node", "/a/.exec('a'); `x${1}`"),
            ("perl", "eval { die }; s/a/b/"),
        ] {
            assert!(!starts(exe, code), "{exe}: {code}");
        }
    }

    #[test]
    fn reads_commands_where_they_are_started() {
        let found = |exe: &str, code: &str| spawned_commands(&Source::new(exe, code));
        let argv = found("node", "execFileSync('rm', ['-rf', '/x']); print('a')").argvs;
        assert_eq!(argv, vec![vec!["rm", "-rf", "/x"]]);
        let lines = found("python3", "c = 'sudo id'\nos.system(c); print('sudo ls')").lines;
        assert_eq!(lines, ["sudo id"]);
    }
}
