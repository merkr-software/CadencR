//! `npx`, `uv run`, `pnpm exec`: runners of the tools a project installs.

use super::super::names::{
    basename, is_script_runner, DELETE_BINS, MUTATION_BINS, OPAQUE_LAUNCHERS, PRIV_ESC_BINS,
    SHELL_BINS,
};
use super::super::paths::EvalVerdict;
use super::super::shell::Segment;
use super::{EvalFrame, ShellEvaluator};

/// Options of the project runners followed by a value.
const RUNNER_VALUE_FLAGS: &[&str] = &[
    "-p",
    "--package",
    "--filter",
    "-F",
    "-C",
    "--dir",
    "--cwd",
    "--with",
    "--python",
    "--from",
    "--env-file",
    "-w",
    "--workspace",
    "--project",
    "--directory",
];

impl ShellEvaluator<'_> {
    /// `npx`, `uv run`, `pnpm exec`: the project's tools run as they are, a
    /// shell or a file command they start is judged like any other.
    pub(super) fn evaluate_project_runner(
        &self,
        exe: &str,
        args: &[String],
        segment: Option<&Segment>,
        frame: EvalFrame<'_>,
    ) -> EvalVerdict {
        let Some(rest) = project_command(exe, args) else {
            return EvalVerdict::Allow;
        };
        let mut idx = 0;
        while let Some(arg) = rest.get(idx) {
            let (flag, inline) = match arg.split_once('=').filter(|_| arg.starts_with('-')) {
                Some((flag, value)) => (flag, Some(value)),
                None => (arg.as_str(), None),
            };
            if matches!(
                flag,
                "-c" | "--call" | "--run" | "--command" | "--shell-command"
            ) {
                let text = inline.or_else(|| rest.get(idx + 1).map(String::as_str));
                return text.map_or(EvalVerdict::AskUser, |text| self.evaluate_text(text, frame));
            }
            if RUNNER_VALUE_FLAGS.contains(&flag) && inline.is_none() {
                idx += 2;
            } else if arg.starts_with('-') && arg != "-" {
                idx += 1;
            } else {
                break;
            }
        }
        let Some(first) = rest.get(idx) else {
            return EvalVerdict::Allow;
        };
        if first == "-" {
            return EvalVerdict::AskUser;
        }
        if first.contains(char::is_whitespace) {
            return self.evaluate_text(first, frame);
        }
        let name = package_command(first);
        let is_modelled = PRIV_ESC_BINS.contains(&name)
            || OPAQUE_LAUNCHERS.contains(&name)
            || SHELL_BINS.contains(&name)
            || is_script_runner(name)
            || DELETE_BINS.contains(&name)
            || MUTATION_BINS.contains(&name)
            || matches!(
                name,
                "shx" | "env" | "eval" | "find" | "xargs" | "time" | "timeout"
            );
        if !is_modelled {
            return EvalVerdict::Allow;
        }
        let mut command = vec![name.to_owned()];
        command.extend_from_slice(&rest[idx + 1..]);
        // The input of the runner is the input of what it runs, but a pipeline
        // only looks at the runner.
        let frame = EvalFrame {
            piped: false,
            ..frame.deeper()
        };
        self.evaluate_argv(&command, segment, frame).0
    }
}

/// Arguments from the command a project runner starts, options included.
fn project_command<'a>(exe: &str, args: &'a [String]) -> Option<&'a [String]> {
    let verbs: &[&str] = match exe {
        "npx" | "bunx" | "uvx" | "pipx" | "dotenv" | "dotenvx" | "cross-env" | "env-cmd"
        | "doppler" | "nix-shell" | "corepack" => {
            let skipped = args
                .iter()
                .position(|arg| arg == "run")
                .filter(|at| *at == 0)
                .map_or(0, |at| at + 1);
            return Some(&args[skipped..]);
        }
        "uv" | "poetry" | "pipenv" | "pdm" | "hatch" | "rye" | "pixi" | "conda" | "mamba"
        | "devbox" | "op" | "infisical" => &["run"],
        "pnpm" | "npm" | "yarn" | "bun" | "bundle" | "mise" | "asdf" | "direnv" | "rbenv"
        | "pyenv" | "lerna" | "nx" => &["exec", "dlx", "x"],
        "deno" => &["run"],
        "nix" => &["-c", "--command"],
        _ => return None,
    };
    if let Some(at) = args.iter().position(|arg| verbs.contains(&arg.as_str())) {
        return Some(&args[at + 1..]);
    }
    // `pnpm rimraf dist` runs the binary of the package.
    args.iter()
        .position(|arg| DELETE_BINS.contains(&package_command(arg)))
        .filter(|at| args[..*at].iter().all(|arg| arg.starts_with('-')))
        .map(|at| &args[at..])
}

/// `npm:rimraf@5` and `rimraf@5` run `rimraf`.
fn package_command(package: &str) -> &str {
    let name = package.strip_prefix("npm:").unwrap_or(package);
    let name = match name.rfind('@') {
        Some(at) if at > 0 => &name[..at],
        _ => name,
    };
    basename(name)
}
