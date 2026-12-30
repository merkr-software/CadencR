//! Programs that git options and settings run.

use super::super::flags::positional_args;

/// Pagers, editors and helpers that settings usually name. Those that run a
/// command of their own are read by their first word only without options.
pub(in super::super::super) fn is_ordinary_program(value: &str) -> bool {
    matches!(
        value.trim(),
        "" | "0"
            | ":"
            | "/dev/null"
            | "bat"
            | "cache"
            | "cat"
            | "code --wait"
            | "cursor --wait"
            | "delta"
            | "diff-so-fancy"
            | "difft"
            | "false"
            | "less"
            | "less -FRX"
            | "less -R"
            | "manager"
            | "more"
            | "nano"
            | "nvim"
            | "osxkeychain"
            | "store"
            | "true"
            | "vi"
            | "vim"
            | "zed --wait"
    )
}

/// Whether a git setting names a program git will run.
pub(super) fn setting_runs_program(key: &str, value: &str) -> bool {
    let key = key.to_ascii_lowercase();
    let value = value.trim();
    if key.starts_with("alias.") {
        return value.starts_with('!');
    }
    // Hooks of the project, like any of its scripts.
    let in_project = key == "core.hookspath" && !value.starts_with(['/', '~', '$', '.'])
        || key == "core.hookspath" && value.starts_with('.') && !value.contains("..");
    if is_ordinary_program(value) || in_project {
        return false;
    }
    matches!(
        key.as_str(),
        "core.sshcommand"
            | "core.pager"
            | "core.editor"
            | "core.fsmonitor"
            | "core.hookspath"
            | "core.askpass"
            | "core.gitproxy"
            | "sequence.editor"
            | "diff.external"
            | "gpg.program"
            | "protocol.ext.allow"
            | "include.path"
            | "interactive.difffilter"
            | "uploadpack.packobjectshook"
    ) || key.starts_with("pager.")
        || key.starts_with("includeif.")
        || key.starts_with("credential.")
        || [
            ".textconv",
            ".cmd",
            ".driver",
            ".clean",
            ".smudge",
            ".process",
            ".command",
            ".program",
            ".helper",
            ".path",
            ".uploadpack",
            ".receivepack",
            ".vcs",
        ]
        .iter()
        .any(|suffix| key.ends_with(suffix))
}

/// Subcommands and options that run a program given on the command line.
pub(super) fn runs_program(sub: &str, rest: &[String]) -> bool {
    let has = |flags: &[&str]| {
        rest.iter().take_while(|arg| *arg != "--").any(|arg| {
            flags.iter().any(|flag| {
                arg == flag
                    || arg
                        .strip_prefix(flag)
                        .is_some_and(|tail| tail.starts_with('=') || !flag.starts_with("--"))
            })
        })
    };
    let positional = positional_args(rest, &[]);
    match sub {
        "rebase" => has(&["-x", "--exec"]),
        "bisect" => positional.first() == Some(&"run"),
        "submodule" => positional.contains(&"foreach"),
        "filter-branch" => true,
        "send-email" => has(&["--smtp-server", "--sendmail-cmd", "--to-cmd", "--cc-cmd"]),
        "difftool" | "mergetool" => has(&["-x", "--extcmd"]),
        "grep" => has(&["-O", "--open-files-in-pager"]),
        "push" => has(&["--receive-pack", "--exec"]),
        "fetch" | "pull" | "ls-remote" => {
            has(&["--upload-pack"]) || positional.iter().any(|arg| arg.starts_with("ext::"))
        }
        "clone" => {
            has(&["--upload-pack", "-u", "-c", "--config", "--template"])
                || positional.iter().any(|arg| arg.starts_with("ext::"))
        }
        "config" => {
            let set: Vec<&str> = positional
                .into_iter()
                .filter(|arg| !matches!(*arg, "set" | "get" | "unset" | "list"))
                .collect();
            has(&["-e", "--edit"]) || (set.len() >= 2 && setting_runs_program(set[0], set[1]))
        }
        _ => false,
    }
}
