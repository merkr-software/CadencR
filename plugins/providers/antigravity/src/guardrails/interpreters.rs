//! Where a shell or a script runner reads its code from: an argument, a file
//! or its standard input.

mod shells;

pub(super) use self::shells::{shell_input, ShellInput};
use super::names::is_python;

/// Code source of `python`, `node`, `perl`...
#[derive(Debug, Default, PartialEq, Eq)]
pub(super) struct RunnerInput<'a> {
    /// Code given as arguments (`-c`, `-e`), in order.
    pub(super) bodies: Vec<&'a str>,
    /// Script file. Unset when `bodies` is not empty.
    pub(super) operand: Option<&'a str>,
    /// What the code receives as its own arguments.
    pub(super) extra: &'a [String],
    /// perl and ruby `-i`: the arguments are rewritten.
    pub(super) in_place: bool,
    /// Nothing says what runs: the code comes from standard input.
    pub(super) stdin: bool,
    /// An option was not understood: `bodies` may be plain arguments.
    pub(super) uncertain: bool,
}

struct RunnerSpec {
    /// Short flags followed by code, attached or in the next argument.
    code: &'static [u8],
    code_long: &'static [&'static str],
    /// Short flags whose value is attached or is the next argument.
    value: &'static [u8],
    value_long: &'static [&'static str],
    /// Short flags whose optional value can only be attached.
    attached: &'static [u8],
    /// The code flag ends the options, as in `python -c <code> <args>`.
    code_ends_options: bool,
}

const NO_SPEC: RunnerSpec = RunnerSpec {
    code: b"",
    code_long: &[],
    value: b"",
    value_long: &[],
    attached: b"",
    code_ends_options: false,
};

fn runner_spec(exe: &str) -> RunnerSpec {
    if is_python(exe) {
        return RunnerSpec {
            code: b"c",
            value: b"WXQ",
            value_long: &["--check-hash-based-pycs"],
            code_ends_options: true,
            ..NO_SPEC
        };
    }
    match exe {
        "node" | "tsx" | "ts-node" => RunnerSpec {
            code: b"ep",
            code_long: &["--eval", "--print"],
            value: b"rCO",
            value_long: &[
                "--require",
                "--import",
                "--loader",
                "--conditions",
                "--env-file",
                "--env-file-if-exists",
                "--title",
                "--input-type",
                "--max-old-space-size",
                "--stack-size",
                "--test-name-pattern",
                "--test-reporter",
                "--test-reporter-destination",
                "--test-concurrency",
                "--test-timeout",
                "--icu-data-dir",
                "--tsconfig",
            ],
            ..NO_SPEC
        },
        "bun" => RunnerSpec {
            code: b"ep",
            code_long: &["--eval", "--print"],
            value: b"r",
            ..NO_SPEC
        },
        "ruby" => RunnerSpec {
            code: b"e",
            value: b"rICE",
            value_long: &["--encoding", "--external-encoding", "--internal-encoding"],
            attached: b"iWKxTF0",
            ..NO_SPEC
        },
        "perl" => RunnerSpec {
            code: b"eE",
            value: b"I",
            attached: b"MmixF0lCDV",
            ..NO_SPEC
        },
        "php" => RunnerSpec {
            code: b"rBRE",
            code_long: &["--run"],
            value: b"dcfFzSt",
            value_long: &["--define", "--php-ini", "--file"],
            ..NO_SPEC
        },
        "osascript" => RunnerSpec {
            code: b"e",
            value: b"ls",
            ..NO_SPEC
        },
        "lua" | "luajit" | "Rscript" | "julia" | "elixir" => RunnerSpec {
            code: b"e",
            value: b"l",
            code_long: &["--eval"],
            value_long: &["--project", "--sysimage", "--threads", "--load"],
            ..NO_SPEC
        },
        _ => NO_SPEC,
    }
}

/// Long options that say what runs, so nothing is read from the input.
const WORK_FLAGS: &[&str] = &[
    "--test",
    "--version",
    "--help",
    "--run",
    "--v8-options",
    "--completion-bash",
    "--prof-process",
];

/// Long options known to take no value.
fn is_plain_long_flag(name: &str) -> bool {
    // These carry a value: the next argument is not the script.
    let takes_value = matches!(
        name,
        "--experimental-default-type"
            | "--experimental-loader"
            | "--experimental-sea-config"
            | "--experimental-config-file"
            | "--trace-event-categories"
            | "--trace-event-file-pattern"
            | "--inspect-port"
            | "--disable-warning"
    );
    if takes_value {
        return false;
    }
    WORK_FLAGS.contains(&name)
        || matches!(
            name,
            "--check" | "--watch" | "--hot" | "--interactive" | "--enable-source-maps"
        )
        || [
            "--no-",
            "--experimental-",
            "--trace-",
            "--inspect",
            "--expose",
            "--allow-",
            "--harmony",
            "--use-",
            "--preserve-",
            "--disable-",
            "--enable-",
        ]
        .iter()
        .any(|prefix| name.starts_with(prefix))
}

pub(super) fn runner_input<'a>(exe: &str, args: &'a [String]) -> RunnerInput<'a> {
    let spec = runner_spec(exe);
    let mut out = RunnerInput::default();
    // Flags such as `--test` or `-m` name what runs without giving code.
    let mut names_work = false;
    let mut unknown = false;
    let mut idx = 0;
    while let Some(arg) = args.get(idx) {
        if arg == "--" {
            idx += 1;
            break;
        }
        if !arg.starts_with('-') || arg == "-" {
            break;
        }
        if arg.starts_with("--") {
            let (name, inline) = match arg.split_once('=') {
                Some((name, value)) => (name, Some(value)),
                None => (arg.as_str(), None),
            };
            if spec.code_long.contains(&name) {
                idx += push_code(&mut out, inline, args.get(idx + 1));
            } else {
                let takes_value = inline.is_none() && spec.value_long.contains(&name);
                names_work |= WORK_FLAGS.contains(&name);
                // `elixir --rpc-eval <node> <code>`.
                out.uncertain |= name == "--rpc-eval";
                unknown |= inline.is_none() && !takes_value && !is_plain_long_flag(name);
                idx += 1 + usize::from(takes_value);
            }
            continue;
        }
        let step = read_runner_cluster(&spec, arg, args.get(idx + 1), &mut out);
        names_work |= step.names_work;
        idx += step.consumed;
        if is_python(exe) && arg[1..].contains('m') && out.bodies.is_empty() {
            names_work = true;
            out.read_timed_code(arg, &args[idx..]);
            break;
        }
        if spec.code_ends_options && !out.bodies.is_empty() {
            break;
        }
    }
    let rest = args.get(idx..).unwrap_or(&[]);
    if !out.bodies.is_empty() {
        out.extra = rest;
        return out;
    }
    if unknown {
        out.bodies.extend(code_after_unknown_option(&spec, rest));
        if !out.bodies.is_empty() {
            out.uncertain = true;
            return out;
        }
    }
    read_operand(exe, rest, names_work, &mut out);
    out
}

impl<'a> RunnerInput<'a> {
    /// `python3 -m timeit <code>`: `rest` follows the `-m` of `flag`.
    fn read_timed_code(&mut self, flag: &str, rest: &'a [String]) {
        let is_attached = flag.ends_with("mtimeit");
        if is_attached || rest.first().is_some_and(|module| module == "timeit") {
            self.bodies.extend(rest.iter().skip(1).map(String::as_str));
            self.uncertain = true;
        }
    }
}

/// The first operand may be the value of an unknown option, and the code
/// still to come.
fn code_after_unknown_option<'a>(spec: &RunnerSpec, rest: &'a [String]) -> Vec<&'a str> {
    rest.windows(2)
        .filter(|pair| {
            spec.code_long.contains(&pair[0].as_str())
                || pair[0].strip_prefix('-').is_some_and(
                    |flag| matches!(flag.as_bytes(), [only] if spec.code.contains(only)),
                )
        })
        .map(|pair| pair[1].as_str())
        .collect()
}

/// What the first operand is: a verb, a file, or the input.
fn read_operand<'a>(exe: &str, rest: &'a [String], names_work: bool, out: &mut RunnerInput<'a>) {
    let Some(first) = rest.first() else {
        out.stdin = !names_work;
        return;
    };
    match (exe, first.as_str()) {
        ("deno" | "bun", "eval") => {
            // Options may take a value: every operand can be the code.
            out.bodies.extend(
                rest[1..]
                    .iter()
                    .filter(|arg| !arg.starts_with('-'))
                    .map(String::as_str),
            );
        }
        ("deno" | "bun", "run") => {
            let operand = rest[1..]
                .iter()
                .find(|arg| !arg.starts_with('-') || *arg == "-")
                .map(String::as_str);
            out.stdin = operand == Some("-");
            out.operand = operand.filter(|file| *file != "-");
            out.extra = &rest[1..];
        }
        (_, "-") => {
            out.stdin = true;
            out.extra = &rest[1..];
        }
        _ if names_work => out.extra = rest,
        _ => {
            out.operand = Some(first);
            out.extra = &rest[1..];
        }
    }
}

/// Record a code argument; returns how many arguments it took.
fn push_code<'a>(
    out: &mut RunnerInput<'a>,
    attached: Option<&'a str>,
    next: Option<&'a String>,
) -> usize {
    match (attached, next) {
        (Some(code), _) => out.bodies.push(code),
        // `node -p -e <code>`: an option is not the code of another one.
        (None, Some(code)) if !(code.starts_with('-') && code.len() == 2) => {
            out.bodies.push(code);
            return 2;
        }
        (None, Some(_)) => {}
        (None, None) => {}
    }
    1
}

struct ClusterStep {
    consumed: usize,
    names_work: bool,
}

fn read_runner_cluster<'a>(
    spec: &RunnerSpec,
    arg: &'a str,
    next: Option<&'a String>,
    out: &mut RunnerInput<'a>,
) -> ClusterStep {
    let mut step = ClusterStep {
        consumed: 1,
        names_work: false,
    };
    for (pos, flag) in arg.bytes().enumerate().skip(1) {
        let attached = arg.get(pos + 1..).filter(|rest| !rest.is_empty());
        if spec.code.contains(&flag) {
            // `node -pe <code>`: both letters announce the same code.
            if attached
                .is_some_and(|rest| rest.len() == 1 && spec.code.contains(&rest.as_bytes()[0]))
            {
                continue;
            }
            step.consumed = push_code(out, attached, next);
            return step;
        }
        if spec.value.contains(&flag) {
            step.consumed = 1 + usize::from(attached.is_none());
            return step;
        }
        if spec.attached.contains(&flag) {
            out.in_place |= flag == b'i' && !spec.code_ends_options;
            // `-l012e` and `-0777e` take digits only.
            if matches!(flag, b'0' | b'l') {
                continue;
            }
            return step;
        }
        if matches!(flag, b'v' | b'V' | b'h') {
            step.names_work = true;
        }
    }
    step
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(raw: &str) -> Vec<String> {
        raw.split(' ').map(str::to_owned).collect()
    }

    #[test]
    fn finds_the_code_a_shell_runs() {
        for (exe, raw, expected) in [
            ("bash", "-euo pipefail -c X", ShellInput::Script("X")),
            ("bash", "-O extglob -lc X", ShellInput::Script("X")),
            ("zsh", "-oerrexit -c X", ShellInput::Script("X")),
            ("fish", "--command=X", ShellInput::Script("X")),
            ("bash", "--rcfile f -c X", ShellInput::Script("X")),
            ("bash", "-e run.sh -c X", ShellInput::Operand("run.sh")),
            ("bash", "-s -- a", ShellInput::Stdin),
            ("bash", "--version", ShellInput::Info),
            ("bash", "-oerrexit -c X", ShellInput::Unknown),
        ] {
            assert_eq!(shell_input(exe, &args(raw)), expected, "{exe} {raw}");
        }
    }

    #[test]
    fn finds_the_code_a_script_runner_runs() {
        for (exe, raw, bodies, operand, stdin) in [
            ("python3", "-uc X a", vec!["X"], None, false),
            ("python3", "-W ignore x.py", vec![], Some("x.py"), false),
            ("python3", "-m json.tool f", vec![], None, false),
            ("python3", "-u -", vec![], None, true),
            ("node", "-pe X", vec!["X"], None, false),
            ("node", "-r mod -e X", vec!["X"], None, false),
            ("node", "--test", vec![], None, false),
            ("perl", "-MFile::Path -e X", vec!["X"], None, false),
            ("perl", "-e X -e Y f", vec!["X", "Y"], None, false),
            ("perl", "-0777ne X f", vec!["X"], None, false),
            ("ruby", "-rfileutils -e X", vec!["X"], None, false),
            ("deno", "eval X", vec!["X"], None, false),
            ("bun", "run --watch x.ts", vec![], Some("x.ts"), false),
        ] {
            let raw_args = args(raw);
            let input = runner_input(exe, &raw_args);
            assert_eq!(input.bodies, bodies, "{exe} {raw}");
            assert_eq!(input.operand, operand, "{exe} {raw}");
            assert_eq!(input.stdin, stdin, "{exe} {raw}");
        }
        assert!(runner_input("perl", &args("-pi -e X f")).in_place);
        assert!(runner_input("perl", &args("-i.bak -pe X f")).in_place);
    }
}
