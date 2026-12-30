//! Commands that start another command given in their arguments.

use crate::access::AccessMode;

use super::super::cwd::CwdTracker;
use super::super::names::{
    basename, OPAQUE_INTERPRETERS, OPAQUE_LAUNCHERS, PRIV_ESC_BINS, READ_ONLY_BINS,
    REVIEWED_IN_AUTO,
};
use super::super::paths::EvalVerdict;
use super::super::shell::Segment;
use super::code::stdin_texts;
use super::{EvalFrame, ShellEvaluator};

const MAX_SUFFIXES: usize = 16;

impl ShellEvaluator<'_> {
    pub(super) fn evaluate_launcher(
        &self,
        exe: &str,
        args: &[String],
        segment: Option<&Segment>,
        frame: EvalFrame<'_>,
    ) -> EvalVerdict {
        if OPAQUE_LAUNCHERS.contains(&exe) || OPAQUE_INTERPRETERS.contains(&exe) {
            let prints_version = matches!(args, [only] if only == "--version");
            return self
                .deny_any_suffix(args, frame)
                .unwrap_or_else(|| EvalVerdict::from_ask(!prints_version));
        }
        if REVIEWED_IN_AUTO.contains(&exe) {
            return self.evaluate_system_tool(exe, args, segment, frame);
        }
        match exe {
            // Prints keychain passwords.
            "security" => EvalVerdict::from_ask(!matches!(
                args.first().map(String::as_str),
                Some("find-identity" | "list-keychains")
            )),
            "alias" => self.evaluate_texts(
                args.iter()
                    .filter_map(|arg| arg.split_once('=').map(|(_, value)| value)),
                frame,
            ),
            // `make CC='sudo cc'`, `make --eval='$(shell ...)'`.
            "make" | "gmake" => {
                let opaque = args.windows(2).any(|pair| {
                    matches!(pair[0].as_str(), "-f" | "--file" | "--makefile")
                        && (pair[1] == "-" || pair[1].starts_with("/dev/"))
                }) || args.iter().any(|arg| arg.starts_with("--eval"));
                let values = args
                    .iter()
                    .filter_map(|arg| arg.split_once('=').map(|(_, value)| value))
                    .filter(|value| value.contains(char::is_whitespace));
                let mut ask_user = opaque;
                self.evaluate_texts(values, frame)
                    .fold(&mut ask_user)
                    .unwrap_or_else(|| EvalVerdict::from_ask(ask_user))
            }
            "cargo" if args.iter().any(|arg| arg == "watch") => self
                .deny_any_suffix(args, frame)
                .unwrap_or(EvalVerdict::Allow),
            "xcrun" => {
                let at = args
                    .iter()
                    .enumerate()
                    .position(|(idx, arg)| {
                        let is_sdk = idx > 0 && matches!(args[idx - 1].as_str(), "--sdk" | "-sdk");
                        !arg.starts_with('-') && !is_sdk
                    })
                    .unwrap_or(args.len());
                self.evaluate_argv(&args[at..], None, frame.deeper()).0
            }
            // `\!` and `\copy ... program` run a shell from the client.
            "psql" | "mysql" => EvalVerdict::from_ask(
                args.iter()
                    .map(String::as_str)
                    .chain(stdin_texts(segment))
                    .any(|text| {
                        text.contains("\\!") || text.to_ascii_lowercase().contains("program")
                    }),
            ),
            "gh" => self.evaluate_gh(args, frame),
            // A portable `rm`, `cp`, `mv`...
            "shx" => self.evaluate_argv(args, None, frame.deeper()).0,
            "bat" | "man" => EvalVerdict::from_ask(
                args.iter()
                    .any(|arg| arg.starts_with("--pager") || arg == "-P"),
            ),
            _ => self.evaluate_project_runner(exe, args, segment, frame),
        }
    }

    fn evaluate_gh(&self, args: &[String], frame: EvalFrame<'_>) -> EvalVerdict {
        let sets_alias = args.first().is_some_and(|arg| arg == "alias");
        if sets_alias {
            let is_shell = args.iter().any(|arg| arg == "--shell" || arg == "-s");
            let command = args.last().map_or("", String::as_str);
            if is_shell || command.starts_with('!') {
                return self
                    .deny_text(command.trim_start_matches('!'), frame)
                    .unwrap_or(EvalVerdict::AskUser);
            }
        }
        let deletes = args.iter().any(|arg| {
            matches!(
                arg.as_str(),
                "delete" | "DELETE" | "-XDELETE" | "--method=DELETE"
            )
        });
        EvalVerdict::from_ask(deletes && self.access == AccessMode::AutoReview)
    }

    fn evaluate_texts<'t>(
        &self,
        texts: impl Iterator<Item = &'t str>,
        frame: EvalFrame<'_>,
    ) -> EvalVerdict {
        let mut ask_user = false;
        for text in texts {
            if let Some(denied) = self.evaluate_text(text, frame).fold(&mut ask_user) {
                return denied;
            }
        }
        EvalVerdict::from_ask(ask_user)
    }

    /// `launchctl`, `defaults`, `tmux`, `ssh`...
    fn evaluate_system_tool(
        &self,
        exe: &str,
        args: &[String],
        segment: Option<&Segment>,
        frame: EvalFrame<'_>,
    ) -> EvalVerdict {
        if only_queries(exe, args) {
            return EvalVerdict::Allow;
        }
        match exe {
            "ssh" | "mosh" => {
                // These options name a command that runs on this machine.
                let local = args.iter().filter_map(|arg| {
                    let option = arg.strip_prefix("-o").unwrap_or(arg);
                    ["ProxyCommand", "LocalCommand", "KnownHostsCommand"]
                        .iter()
                        .find_map(|name| option.strip_prefix(name))
                        .map(|value| value.trim_start_matches(['=', ' ']))
                });
                let mut ask_user = false;
                if let Some(denied) = self.evaluate_texts(local, frame).fold(&mut ask_user) {
                    return denied;
                }
                let is_local = args.iter().any(|arg| {
                    matches!(arg.as_str(), "localhost" | "127.0.0.1" | "::1")
                        || arg.ends_with("@localhost")
                });
                if is_local {
                    if let Some(denied) = self.deny_any_suffix(args, frame) {
                        return denied;
                    }
                }
            }
            "crontab" => {
                let tables = segment
                    .into_iter()
                    .flat_map(|seg| seg.heredocs.iter().chain(&seg.herestrings));
                let commands = tables
                    .flat_map(|table| table.lines())
                    .filter_map(cron_command);
                if let denied @ EvalVerdict::Deny(_) = self.evaluate_texts(commands, frame) {
                    return denied;
                }
                return EvalVerdict::AskUser;
            }
            "dscl" if args.iter().any(|arg| arg.contains("-delete")) => {
                return EvalVerdict::Deny(
                    "changing the accounts of the machine is forbidden".into(),
                )
            }
            _ => {
                if let Some(denied) = self.deny_any_suffix(args, frame) {
                    return denied;
                }
            }
        }
        EvalVerdict::from_ask(self.access == AccessMode::AutoReview)
    }

    /// Deny when any suffix of `args`, or any argument that is itself a shell
    /// line, is denied as a command.
    pub(super) fn deny_any_suffix(
        &self,
        args: &[String],
        frame: EvalFrame<'_>,
    ) -> Option<EvalVerdict> {
        for (idx, arg) in args.iter().take(MAX_SUFFIXES).enumerate() {
            let is_message = idx > 0
                && matches!(
                    args[idx - 1].as_str(),
                    "-m" | "--message" | "--title" | "--body" | "--description"
                );
            if is_message {
                continue;
            }
            let text = match arg.strip_prefix('-') {
                Some(_) => arg.split_once('=').map(|(_, value)| value),
                None => Some(arg.as_str()),
            };
            let Some(text) = text.filter(|text| !text.is_empty()) else {
                continue;
            };
            let name = basename(text);
            let verdict = if text.contains(char::is_whitespace) || arg.starts_with('-') {
                self.evaluate_text(text, frame)
            } else if (PRIV_ESC_BINS.contains(&name) || matches!(name, "halt" | "reboot"))
                && (idx + 1 == args.len() || (text.contains('/') && !text.starts_with('/')))
            {
                // A file or a search term: `vitest run sudo`.
                continue;
            } else {
                self.evaluate_argv(&args[idx..], None, frame.deeper()).0
            };
            if matches!(verdict, EvalVerdict::Deny(_)) {
                return Some(verdict);
            }
            // What follows a plain command is its data: `parallel grep sudo`.
            if READ_ONLY_BINS.contains(&name) {
                break;
            }
        }
        None
    }

    pub(super) fn deny_text(&self, text: &str, frame: EvalFrame<'_>) -> Option<EvalVerdict> {
        Some(self.evaluate_text(text, frame)).filter(|v| matches!(v, EvalVerdict::Deny(_)))
    }

    pub(super) fn evaluate_text(&self, text: &str, frame: EvalFrame<'_>) -> EvalVerdict {
        let tracker = CwdTracker::from_frame(frame.cwd, frame.prev_cwd, frame.unknown);
        self.eval_nested(text, &tracker, frame.depth)
    }
}

/// Queries of the tools that otherwise change the system.
fn only_queries(exe: &str, args: &[String]) -> bool {
    let first = args.first().map_or("", String::as_str);
    match exe {
        "defaults" => matches!(first, "read" | "read-type" | "domains" | "find" | "export"),
        "pmset" => first == "-g",
        "launchctl" => matches!(first, "list" | "print" | "blame" | "print-disabled"),
        "systemctl" => args
            .iter()
            .find(|arg| !arg.starts_with('-'))
            .is_some_and(|verb| {
                matches!(
                    verb.as_str(),
                    "status"
                        | "show"
                        | "cat"
                        | "is-active"
                        | "is-enabled"
                        | "list-units"
                        | "list-unit-files"
                        | "list-timers"
                )
            }),
        "crontab" => args.len() == 1 && first == "-l",
        "tmux" => matches!(
            first,
            "ls" | "list-sessions" | "list-windows" | "list-panes" | "capture-pane" | "-V"
        ),
        "screen" => first == "-ls",
        "ssh" => args.len() == 1 && first == "-V",
        "scutil" => first.starts_with("--get") || first == "--nwi" || first == "--dns",
        "dscl" => args
            .iter()
            .any(|arg| matches!(arg.as_str(), "-read" | "-list")),
        "csrutil" | "spctl" => matches!(first, "status" | "--status"),
        "networksetup" => first.starts_with("-get") || first.starts_with("-list"),
        "tmutil" => matches!(first, "status" | "listbackups" | "destinationinfo"),
        _ => false,
    }
}

/// Command of a crontab line, after its five fields or `@daily`.
fn cron_command(line: &str) -> Option<&str> {
    let mut rest = line.trim();
    let fields = if rest.starts_with('@') { 1 } else { 5 };
    for _ in 0..fields {
        rest = rest.split_once(char::is_whitespace)?.1.trim_start();
    }
    Some(rest)
}
