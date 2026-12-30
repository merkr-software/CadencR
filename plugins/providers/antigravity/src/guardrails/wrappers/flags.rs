//! Options of the commands that run another one.

/// Options of a wrapper: those followed by a value, and those without one.
/// Any other option means the command cannot be located for sure.
pub(super) struct Flags {
    values: &'static str,
    plain: &'static str,
}

impl Flags {
    fn takes_value(&self, flag: &str) -> bool {
        self.values
            .split_ascii_whitespace()
            .any(|known| known == flag)
    }

    fn is_plain(&self, flag: &str) -> bool {
        self.plain
            .split_ascii_whitespace()
            .any(|known| known == flag)
    }
}

const NO_FLAGS: Flags = Flags {
    values: "",
    plain: "",
};

pub(super) const ENV_FLAGS: Flags = Flags {
    values: "-u --unset -P -a --argv0",
    // The value of the signal options can only be attached.
    plain: "- -i -0 -v --ignore-environment --null --debug --block-signal --default-signal --ignore-signal --list-signal-handling",
};

pub(super) fn wrapper_flags(wrapper: &str) -> Option<Flags> {
    Some(match wrapper {
        "builtin" | "noglob" | "nocorrect" | "nohup" => NO_FLAGS,
        "setsid" => Flags {
            values: "",
            plain: "-w -f -c --wait --fork --ctty",
        },
        "chronic" => Flags {
            values: "",
            plain: "-v -e",
        },
        "unbuffer" => Flags {
            values: "",
            plain: "-p",
        },
        "time" => Flags {
            // `-o` writes a file: left out, so it is confirmed.
            values: "-f --format",
            plain: "-p -v -a -l -h -q --portability --verbose --append",
        },
        "exec" => Flags {
            values: "-a",
            plain: "-c -l",
        },
        "nice" => Flags {
            values: "-n --adjustment",
            plain: "",
        },
        "ionice" => Flags {
            values: "-c -n -p -P -u --class --classdata",
            plain: "-t --ignore",
        },
        "stdbuf" => Flags {
            values: "-i -o -e --input --output --error",
            plain: "",
        },
        "watch" => Flags {
            values: "-n --interval -q --equexit",
            plain: "-d -t -b -e -g -c -x -p --differences --no-title",
        },
        "arch" => Flags {
            values: "-arch -d -e",
            plain: "-x86_64 -arm64 -arm64e -i386 -c -h",
        },
        "caffeinate" => Flags {
            values: "-t -w",
            plain: "-d -i -m -s -u",
        },
        "timeout" => Flags {
            values: "-k -s --kill-after --signal",
            plain: "-v -p -f --foreground --preserve-status --verbose",
        },
        "xargs" => Flags {
            values: "-n -L -P -I -J -R -S -s -d -E -a --max-args --max-procs --max-chars --arg-file --delimiter --process-slot-var",
            plain: "-0 -r -t -p -x -o -i -l -e --null --no-run-if-empty --verbose --interactive --exit --open-tty --max-lines --replace --eof",
        },
        _ => return None,
    })
}

/// Arguments after the options, or `None` when one of them is not known.
pub(super) fn skip_flags<'a>(mut args: &'a [String], flags: &Flags) -> Option<&'a [String]> {
    while let Some(arg) = args.first() {
        if arg == "--" {
            return Some(&args[1..]);
        }
        if !arg.starts_with('-') || arg == "-" {
            break;
        }
        args = &args[flag_length(args, flags)?..];
    }
    Some(args)
}

/// How many arguments the option at the start of `args` takes.
pub(super) fn flag_length(args: &[String], flags: &Flags) -> Option<usize> {
    let arg = args.first()?.as_str();
    if flags.takes_value(arg) {
        return (args.len() >= 2).then_some(2);
    }
    if flags.is_plain(arg) {
        return Some(1);
    }
    if let Some((name, _)) = arg.split_once('=').filter(|_| arg.starts_with("--")) {
        return (flags.takes_value(name) || flags.is_plain(name)).then_some(1);
    }
    if arg.starts_with("--") || !arg.is_ascii() {
        return None;
    }
    // `-n10`, `-0n1`, `-rI{}`, and the `-10` of `nice`.
    for (at, letter) in arg.char_indices().skip(1) {
        let short = format!("-{letter}");
        if flags.takes_value(short.as_str()) {
            let attached = at + 1 < arg.len();
            return (attached || args.len() >= 2).then_some(if attached { 1 } else { 2 });
        }
        // GNU `-i{}`, `-l5` and `-e,` carry an optional value.
        if matches!(letter, 'i' | 'l' | 'e') && flags.is_plain("--replace") {
            return Some(1);
        }
        if !letter.is_ascii_digit() && !flags.is_plain(short.as_str()) {
            return None;
        }
    }
    Some(1)
}
