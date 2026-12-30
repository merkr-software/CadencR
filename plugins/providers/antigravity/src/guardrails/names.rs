//! Executable names the guardrails reason about, and their canonical form.

mod tools;

pub(super) const SHELL_BINS: &[&str] = &[
    "sh", "bash", "zsh", "dash", "ksh", "ash", "fish", "csh", "tcsh", "rbash", "mksh", "yash",
];

pub(super) const PRIV_ESC_BINS: &[&str] = &[
    "sudo", "su", "doas", "pkexec", "pfexec", "run0", "dzdo", "gsudo", "sudoedit", "sudo-rs",
    "please", "gosu", "su-exec",
];

/// Commands that change the accounts and groups of the machine.
pub(super) const ACCOUNT_BINS: &[&str] = &[
    "dseditgroup",
    "sysadminctl",
    "useradd",
    "userdel",
    "usermod",
    "groupadd",
    "groupdel",
    "groupmod",
    "gpasswd",
    "adduser",
    "deluser",
    "visudo",
    "chpasswd",
];

/// Launchers whose options are not modelled: never auto-approved.
pub(super) const OPAQUE_LAUNCHERS: &[&str] = &[
    "at",
    "batch",
    "busybox",
    "bwrap",
    "capsh",
    "chroot",
    "chrt",
    "concurrently",
    "dtruss",
    "entr",
    "expect",
    "fakeroot",
    "firejail",
    "flock",
    "hyperfine",
    "lockf",
    "ltrace",
    "machinectl",
    "nodemon",
    "nsenter",
    "numactl",
    "parallel",
    "proot",
    "rlwrap",
    "runuser",
    "sandbox-exec",
    "script",
    "setpriv",
    "sg",
    "socat",
    "start-stop-daemon",
    "strace",
    "systemd-run",
    "taskset",
    "toybox",
    "unshare",
    "valgrind",
    "watchexec",
];

/// Interpreters whose code is not read at all.
pub(super) const OPAQUE_INTERPRETERS: &[&str] = &[
    "R", "clojure", "dc", "elvish", "expect", "gdb", "ghci", "groovy", "guile", "ipython",
    "jshell", "lldb", "nu", "pwsh", "raku", "sbcl", "scala", "tclsh", "wish", "xonsh",
];

/// What outlives the turn, reaches another machine, or changes the system.
pub(super) const REVIEWED_IN_AUTO: &[&str] = &[
    "crontab",
    "csrutil",
    "defaults",
    "dscl",
    "launchctl",
    "loginctl",
    "mosh",
    "networksetup",
    "nvram",
    "pmset",
    "screen",
    "scutil",
    "spctl",
    "ssh",
    "systemctl",
    "systemsetup",
    "tmutil",
    "tmux",
];

pub(super) const DELETE_BINS: &[&str] = &[
    "rm",
    "rmdir",
    "unlink",
    "shred",
    "srm",
    "trash",
    "trash-put",
    "trash-cli",
    "rimraf",
    "del-cli",
];

pub(super) const SCRIPT_RUNNERS: &[&str] = &[
    "python",
    "python3",
    "pypy",
    "pypy3",
    "node",
    "deno",
    "bun",
    "tsx",
    "ts-node",
    "ruby",
    "perl",
    "php",
    "lua",
    "luajit",
    "Rscript",
    "julia",
    "elixir",
    "osascript",
];

/// Commands that change files and whose targets `destructive` extracts.
pub(super) const MUTATION_BINS: &[&str] = &[
    "mv", "cp", "install", "ln", "tee", "truncate", "touch", "mkdir", "dd", "rsync", "chmod",
    "chown", "gio", "ditto", "chgrp", "chflags",
];

/// Commands that download, upload or unpack, whose outputs `destructive` extracts.
pub(super) const TRANSFER_BINS: &[&str] = &["curl", "wget", "tar", "unzip"];

/// Commands that only read their operands or their input.
pub(super) const READ_ONLY_BINS: &[&str] = &[
    "((",
    ":",
    "[",
    "[[",
    "ack",
    "ag",
    "awk",
    "base64",
    "basename",
    "bat",
    "bc",
    "cal",
    "break",
    "case",
    "cat",
    "cd",
    "cksum",
    "cmp",
    "column",
    "comm",
    "continue",
    "cut",
    "date",
    "declare",
    "df",
    "diff",
    "dirname",
    "do",
    "done",
    "du",
    "echo",
    "egrep",
    "esac",
    "exit",
    "export",
    "expr",
    "false",
    "fd",
    "fgrep",
    "fi",
    "file",
    "find",
    "fmt",
    "fold",
    "for",
    "grep",
    "head",
    "hexdump",
    "hostname",
    "id",
    "join",
    "jq",
    "kill",
    "ldd",
    "less",
    "let",
    "local",
    "ls",
    "lsof",
    "man",
    "md5",
    "md5sum",
    "mdls",
    "more",
    "nl",
    "nm",
    "od",
    "otool",
    "paste",
    "pgrep",
    "popd",
    "printenv",
    "printf",
    "ps",
    "pushd",
    "pwd",
    "read",
    "readlink",
    "readonly",
    "realpath",
    "return",
    "rev",
    "rg",
    "sed",
    "select",
    "seq",
    "set",
    "sha256sum",
    "shasum",
    "shift",
    "sleep",
    "sort",
    "stat",
    "strings",
    "sum",
    "sw_vers",
    "tac",
    "tail",
    "test",
    "tr",
    "tree",
    "true",
    "type",
    "typeset",
    "uname",
    "uniq",
    "unset",
    "wait",
    "wc",
    "whereis",
    "which",
    "whoami",
    "xxd",
    "yq",
    "}",
];

/// Names recognized whatever their case: macOS runs `/usr/bin/SUDO` as `sudo`.
const OTHER_KNOWN_BINS: &[&str] = &[
    "arch",
    "caffeinate",
    "ionice",
    "noglob",
    "nocorrect",
    "setsid",
    "time",
    "unbuffer",
    "chronic",
    "repeat",
    "watch",
    "command",
    "date",
    "env",
    "eval",
    "exec",
    "git",
    "mktemp",
    "launchctl",
    "nice",
    "nohup",
    "sqlite3",
    "stdbuf",
    "timeout",
    "xargs",
    "diskutil",
    "shutdown",
    "reboot",
    "halt",
    "poweroff",
];

/// Coreutils and findutils that Homebrew installs with a `g` prefix.
const GNU_PREFIXED: &[&str] = &[
    "awk", "cat", "chmod", "chown", "cp", "cut", "date", "dd", "du", "echo", "env", "find", "grep",
    "head", "install", "ln", "ls", "mkdir", "mv", "nice", "nohup", "printf", "readlink",
    "realpath", "rm", "rmdir", "sed", "shred", "sort", "stat", "stdbuf", "tac", "tail", "tar",
    "tee", "time", "timeout", "touch", "truncate", "unlink", "wc", "xargs",
];

/// Canonical name of an executable: without its directory, its case (when the
/// name is one the guardrails know) nor an alternative packaging prefix.
pub(super) fn basename(executable: &str) -> &str {
    let name = executable.rsplit('/').next().unwrap_or(executable);
    // zsh expands `=sudo` to the path of `sudo`.
    let name = name
        .strip_prefix('=')
        .filter(|s| !s.is_empty())
        .unwrap_or(name);
    if name.bytes().any(|b| b.is_ascii_uppercase()) {
        return known_bins()
            .find(|known| known.eq_ignore_ascii_case(name))
            .unwrap_or(name);
    }
    if let Some(rest) = name.strip_prefix('g') {
        if let Some(known) = GNU_PREFIXED.iter().find(|known| **known == rest) {
            return known;
        }
    }
    match name {
        "mawk" | "nawk" => "awk",
        "nodejs" => "node",
        "bsdtar" => "tar",
        "fdfind" => "fd",
        "batcat" => "bat",
        "docker-compose" | "podman-compose" => "docker",
        _ => without_version(name),
    }
}

/// `perl5.34`, `ruby3.2` and `bash-5.2` run `perl`, `ruby` and `bash`.
fn without_version(name: &str) -> &str {
    let stem = name.trim_end_matches(|c: char| c.is_ascii_digit() || matches!(c, '.' | '-'));
    let is_versioned = stem != name
        && !SCRIPT_RUNNERS.contains(&name)
        && !is_python(name)
        && [SHELL_BINS, SCRIPT_RUNNERS, OPAQUE_INTERPRETERS]
            .iter()
            .any(|known| known.contains(&stem));
    if is_versioned {
        stem
    } else {
        name
    }
}

fn known_bins() -> impl Iterator<Item = &'static str> {
    [
        PRIV_ESC_BINS,
        ACCOUNT_BINS,
        SHELL_BINS,
        DELETE_BINS,
        SCRIPT_RUNNERS,
        MUTATION_BINS,
        TRANSFER_BINS,
        READ_ONLY_BINS,
        OTHER_KNOWN_BINS,
        OPAQUE_LAUNCHERS,
        OPAQUE_INTERPRETERS,
        REVIEWED_IN_AUTO,
    ]
    .into_iter()
    .flatten()
    .copied()
    .chain(tools::DEVELOPER_TOOLS.split_whitespace())
}

/// Whether the rules give this command name a meaning.
pub(super) fn is_known_command(name: &str) -> bool {
    is_python(name) || known_bins().any(|known| known == name)
}

/// Runtimes of JavaScript and TypeScript code.
pub(super) fn is_javascript(exe: &str) -> bool {
    matches!(exe, "node" | "bun" | "deno" | "tsx" | "ts-node")
}

pub(super) fn is_script_runner(exe: &str) -> bool {
    SCRIPT_RUNNERS.contains(&exe) || is_python(exe)
}

pub(super) fn is_python(exe: &str) -> bool {
    matches!(exe, "python" | "python2" | "python3" | "pypy" | "pypy3")
        || exe.starts_with("python3.")
        || exe.starts_with("python2.")
}

#[cfg(test)]
mod tests {
    use super::basename;

    #[test]
    fn canonicalizes_case_directories_and_packaging_prefixes() {
        for (raw, expected) in [
            ("/usr/bin/SUDO", "sudo"),
            ("gtimeout", "timeout"),
            ("gawk", "awk"),
            ("=sudo", "sudo"),
            ("gsudo", "gsudo"),
            ("git", "git"),
            ("perl5.34", "perl"),
            ("python3.12", "python3.12"),
            ("/usr/bin/TIME", "time"),
            ("MyTool", "MyTool"),
        ] {
            assert_eq!(basename(raw), expected);
        }
    }
}
