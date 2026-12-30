//! What a shell runs: `-c` text, a file, or its input.

/// Code source of `sh`, `bash`, `zsh`, `fish`...
#[derive(Debug, PartialEq, Eq)]
pub(in super::super) enum ShellInput<'a> {
    /// `-c <script>`.
    Script(&'a str),
    /// A script file, or whatever stands in its place.
    Operand(&'a str),
    Stdin,
    /// `--version`, `--help`: runs nothing.
    Info,
    /// The options were not understood.
    Unknown,
}

pub(in super::super) fn shell_input<'a>(exe: &str, args: &'a [String]) -> ShellInput<'a> {
    let mut saw_c = false;
    let mut saw_s = false;
    let mut idx = 0;
    while let Some(arg) = args.get(idx) {
        if arg == "--" || arg == "-" {
            idx += 1;
            break;
        }
        if let Some(long) = arg.strip_prefix("--") {
            match long {
                "version" | "help" => return ShellInput::Info,
                "rcfile" | "init-file" => idx += 2,
                "command" => {
                    return args
                        .get(idx + 1)
                        .map_or(ShellInput::Unknown, |s| ShellInput::Script(s));
                }
                "init-command" => return ShellInput::Unknown,
                _ => match long.split_once('=') {
                    Some(("command", script)) => return ShellInput::Script(script),
                    Some(("init-command", _)) => return ShellInput::Unknown,
                    _ => idx += 1,
                },
            }
            continue;
        }
        if !(arg.starts_with('-') || arg.starts_with('+')) || arg.len() < 2 {
            break;
        }
        let Some(cluster) = shell_cluster(exe, arg) else {
            return ShellInput::Unknown;
        };
        saw_c |= cluster.command;
        saw_s |= cluster.stdin;
        idx += 1 + usize::from(cluster.takes_next);
    }
    match (saw_c, saw_s, args.get(idx)) {
        (true, _, Some(script)) => ShellInput::Script(script),
        (true, _, None) => ShellInput::Unknown,
        (false, false, Some(operand)) => ShellInput::Operand(operand),
        _ => ShellInput::Stdin,
    }
}

#[derive(Default)]
struct ShellCluster {
    command: bool,
    stdin: bool,
    takes_next: bool,
}

/// Read a cluster such as `-euo` (whose `o` takes the next argument), or
/// `-oextendedglob` in zsh and ksh. `None` when it can be read several ways.
fn shell_cluster(exe: &str, arg: &str) -> Option<ShellCluster> {
    let mut out = ShellCluster::default();
    let flags = &arg[1..];
    for (pos, flag) in flags.char_indices() {
        match flag {
            'c' if arg.starts_with('-') => out.command = true,
            's' if arg.starts_with('-') => out.stdin = true,
            'C' if exe == "fish" => return None,
            'o' | 'O' => {
                let attached = &flags[pos + 1..];
                if attached.is_empty() {
                    out.takes_next = true;
                } else if matches!(exe, "zsh" | "ksh") {
                    return Some(out);
                } else if attached.len() > 4 {
                    return None;
                } else {
                    out.takes_next = true;
                }
            }
            other if !other.is_ascii_alphabetic() => return None,
            _ => {}
        }
    }
    Some(out)
}
