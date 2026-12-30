//! Files written by commands whose main job is something else: downloads,
//! archives, `sort -o`, `perl -i`.

use super::super::interpreters::runner_input;
use super::flags::positional_args;
use super::options::{parse, Options};
use super::sed::sed_runs_program;

const NO_VALUES: Options = Options {
    short_values: b"",
    long_values: &[],
};
const YQ: Options = Options {
    short_values: b"opI",
    long_values: &["indent", "output-format", "input-format"],
};
const LESS: Options = Options {
    short_values: b"oOpPbhjkTtxyz",
    long_values: &["log-file", "pattern"],
};
const BASE64: Options = Options {
    short_values: b"iobw",
    long_values: &["input", "output", "break", "wrap"],
};
const TREE: Options = Options {
    short_values: b"oLIPH",
    long_values: &[],
};
const UNIQ: Options = Options {
    short_values: b"fsw",
    long_values: &["skip-fields", "skip-chars", "check-chars"],
};
const XXD: Options = Options {
    short_values: b"clsgonR",
    long_values: &[],
};
const SPLIT: Options = Options {
    short_values: b"abClnt",
    long_values: &["suffix-length", "bytes", "lines", "number"],
};

pub(super) fn written_files<'a>(exe: &str, args: &'a [String]) -> Vec<&'a str> {
    match exe {
        "curl" => curl_outputs(args),
        "wget" => wget_outputs(args),
        "tar" => tar_outputs(args),
        "unzip" => {
            let parsed = parse(
                args,
                &Options {
                    short_values: b"dPx",
                    long_values: &[],
                },
            );
            if parsed.has(&["l", "t", "p", "Z", "z", "c"]) {
                return Vec::new();
            }
            or_current_dir(parsed.values(&["d"]))
        }
        "sort" => parse(
            args,
            &Options {
                short_values: b"okStT",
                long_values: &["output", "key", "buffer-size", "field-separator"],
            },
        )
        .values(&["o", "output"]),
        "yq" => {
            let parsed = parse(args, &YQ);
            if parsed.has(&["i", "inplace", "in-place"]) {
                parsed.operands.into_iter().skip(1).collect()
            } else {
                Vec::new()
            }
        }
        "gh" => gh_outputs(args),
        "less" => parse(args, &LESS).values(&["o", "O", "log-file"]),
        "base64" => parse(args, &BASE64).values(&["o", "output"]),
        "tree" => parse(args, &TREE).values(&["o"]),
        "uniq" => parse(args, &UNIQ).operands.into_iter().skip(1).collect(),
        "xxd" => parse(args, &XXD).operands.into_iter().skip(1).collect(),
        "sponge" | "patch" | "gzip" | "gunzip" | "bzip2" | "xz" | "zstd" => {
            parse(args, &NO_VALUES).operands
        }
        "split" => parse(args, &SPLIT).operands.into_iter().skip(1).collect(),
        "perl" | "ruby" => {
            let input = runner_input(exe, args);
            if input.in_place {
                positional_args(input.extra, &[])
            } else {
                Vec::new()
            }
        }
        _ => Vec::new(),
    }
}

fn or_current_dir(dirs: Vec<&str>) -> Vec<&str> {
    if dirs.is_empty() {
        vec!["."]
    } else {
        dirs
    }
}

fn curl_outputs(args: &[String]) -> Vec<&str> {
    let parsed = parse(
        args,
        &Options {
            short_values: b"AbcCdDeEFhHKmoPQrtTuUwxXyYz",
            long_values: &[
                "output",
                "dump-header",
                "cookie-jar",
                "output-dir",
                "trace",
                "trace-ascii",
                "stderr",
                "hsts",
                "alt-svc",
                "etag-save",
                "libcurl",
            ],
        },
    );
    let mut out = parsed.values(&[
        "o",
        "D",
        "c",
        "output",
        "dump-header",
        "cookie-jar",
        "output-dir",
        "trace",
        "trace-ascii",
        "stderr",
        "hsts",
        "alt-svc",
        "etag-save",
        "libcurl",
    ]);
    if parsed.has(&["O", "remote-name", "remote-name-all"]) && !parsed.has(&["output-dir"]) {
        out.push(".");
    }
    out
}

fn wget_outputs(args: &[String]) -> Vec<&str> {
    let parsed = parse(
        args,
        &Options {
            short_values: b"OPoaeitTwQUBlADRIX",
            long_values: &[
                "output-document",
                "directory-prefix",
                "output-file",
                "append-output",
                "save-cookies",
            ],
        },
    );
    let mut out = parsed.values(&["o", "a", "output-file", "append-output", "save-cookies"]);
    if parsed.has(&["O", "output-document"]) {
        out.extend(parsed.values(&["O", "output-document"]));
    } else if !parsed.has(&["spider"]) {
        out.extend(or_current_dir(parsed.values(&["P", "directory-prefix"])));
    }
    out
}

fn tar_outputs(args: &[String]) -> Vec<&str> {
    let Some(first) = args.first() else {
        return Vec::new();
    };
    // `tar xzf a.tgz -C dir`: the first word may omit its dash, and its flags
    // then take their values from the arguments that follow, in order.
    let mut options: Vec<(&str, Option<&str>)> = Vec::new();
    let mut rest = args;
    if !first.starts_with('-') && first.bytes().all(|b| b.is_ascii_alphanumeric()) {
        let mut next = 1;
        for (pos, _) in first.char_indices() {
            let name = &first[pos..=pos];
            if matches!(name, "f" | "C" | "b" | "X" | "T" | "I") {
                options.push((name, args.get(next).map(String::as_str)));
                next += 1;
            } else {
                options.push((name, None));
            }
        }
        rest = args.get(next..).unwrap_or(&[]);
    }
    let mut parsed = parse(
        rest,
        &Options {
            short_values: b"fCbXTIKNVFgH",
            long_values: &["file", "directory", "exclude", "exclude-from", "files-from"],
        },
    );
    parsed.options.extend(options);
    if parsed.has(&["x", "extract", "get"]) {
        let mut dirs = or_current_dir(parsed.values(&["C", "directory"]));
        dirs.extend(parsed.values(&["one-top-level"]));
        dirs
    } else if parsed.has(&[
        "c",
        "r",
        "u",
        "A",
        "create",
        "append",
        "update",
        "delete",
        "concatenate",
    ]) {
        parsed.values(&["f", "file"])
    } else {
        Vec::new()
    }
}

/// Options that make an ordinary command run another program, or write where
/// this module does not look.
pub(in super::super) fn runs_hidden_program(exe: &str, args: &[String]) -> bool {
    if matches!(args, [only] if only == "--version" || only == "--help") {
        return false;
    }
    let any = |prefixes: &[&str]| {
        args.iter()
            .any(|arg| prefixes.iter().any(|prefix| arg.starts_with(prefix)))
    };
    match exe {
        "tar" => {
            any(&[
                "--checkpoint-action",
                "--to-command",
                "--use-compress",
                "--rsh-command",
                "--info-script",
                "--new-volume-script",
                "--absolute-names",
                "-I",
            ]) || args.iter().any(|arg| arg == "-P")
                || args
                    .first()
                    .is_some_and(|first| !first.starts_with("--") && first.contains('P'))
        }
        "rg" => any(&["--pre=", "--hostname-bin"]) || args.iter().any(|arg| arg == "--pre"),
        "sort" => any(&["--compress-program"]),
        "curl" => any(&["-K", "--config"]),
        "wget" => any(&["-e", "--execute", "--use-askpass", "--config"]),
        "zip" => any(&["-TT", "--unzip-command"]),
        "man" => any(&["-P", "--pager", "-H", "--html"]),
        "rsync" => rsync_runs_program(args),
        "scp" | "sftp" => any(&["-S", "-oProxyCommand", "ProxyCommand", "-D"]),
        "open" => args.iter().any(|arg| {
            matches!(arg.as_str(), "Terminal" | "iTerm" | "Script Editor")
                || [
                    ".command",
                    ".sh",
                    ".tool",
                    ".scpt",
                    ".workflow",
                    ".app",
                    ".pkg",
                ]
                .iter()
                .any(|extension| arg.ends_with(extension))
        }),
        "less" => args
            .iter()
            .any(|arg| arg.starts_with('+') && arg.contains('!')),
        "vi" | "vim" | "nvim" | "view" | "gvim" | "mvim" | "vimdiff" | "rvim" | "ex" | "ed"
        | "emacs" | "gdb" | "lldb" | "expect" => true,
        "sqlite3" => args.iter().any(|arg| {
            let lower = arg.to_ascii_lowercase();
            [
                ".shell",
                ".system",
                ".output |",
                ".once |",
                ".import |",
                "edit(",
            ]
            .iter()
            .any(|command| lower.contains(command))
        }),
        "sed" => sed_runs_program(args),
        _ => false,
    }
}

/// `gh release download -D dir`, `gh repo clone owner/name dir`.
fn gh_outputs(args: &[String]) -> Vec<&str> {
    let is = |at: usize, name: &str| args.get(at).is_some_and(|arg| arg == name);
    if is(0, "repo") && is(1, "clone") {
        return args
            .get(3)
            .map(String::as_str)
            .filter(|dir| !dir.starts_with('-'))
            .into_iter()
            .collect();
    }
    if !is(1, "download") {
        return Vec::new();
    }
    args.iter()
        .enumerate()
        .filter_map(|(idx, arg)| match arg.as_str() {
            "-D" | "--dir" | "-O" | "--output" => args.get(idx + 1).map(String::as_str),
            _ => arg
                .strip_prefix("--dir=")
                .or_else(|| arg.strip_prefix("--output=")),
        })
        .collect()
}

fn rsync_runs_program(args: &[String]) -> bool {
    let plain_ssh = |shell: &str| {
        shell.split_whitespace().next() == Some("ssh") && !shell.contains("ProxyCommand")
    };
    args.iter().enumerate().any(|(idx, arg)| {
        if arg.starts_with("--rsync-path") {
            return true;
        }
        let value = arg.strip_prefix("--rsh=").or_else(|| {
            let takes_next = arg == "--rsh"
                || (arg.starts_with('-') && !arg.starts_with("--") && arg.ends_with('e'));
            takes_next
                .then(|| args.get(idx + 1).map(String::as_str))
                .flatten()
        });
        value.is_some_and(|shell| !plain_ssh(shell))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(raw: &str) -> Vec<String> {
        raw.split(' ').map(str::to_owned).collect()
    }

    #[test]
    fn finds_the_files_written() {
        for (exe, raw, expected) in [
            ("curl", "-fsSLo f https://x", vec!["f"]),
            ("curl", "-H o https://x", vec![]),
            ("curl", "-o - https://x", vec![]),
            ("curl", "-sO https://x", vec!["."]),
            ("wget", "-qO- https://x", vec![]),
            ("wget", "https://x -P d", vec!["d"]),
            ("tar", "xzf a.tgz -C d", vec!["d"]),
            ("tar", "-xzf a.tgz", vec!["."]),
            ("tar", "czfC a.tgz d x", vec!["a.tgz"]),
            ("tar", "-tzf a.tgz", vec![]),
            ("unzip", "a.zip -d d", vec!["d"]),
            ("unzip", "-l a.zip", vec![]),
            ("sort", "-u -o f a", vec!["f"]),
            ("perl", "-pi -e s/a/b/ f g", vec!["f", "g"]),
            ("perl", "-ne print f", vec![]),
        ] {
            assert_eq!(written_files(exe, &args(raw)), expected, "{exe} {raw}");
        }
    }

    #[test]
    fn spots_options_that_run_programs() {
        for (exe, raw) in [
            ("sed", "s/a/b/e f"),
            ("sed", "1e id"),
            ("rsync", "-e sh a b"),
        ] {
            assert!(runs_hidden_program(exe, &args(raw)), "{exe} {raw}");
        }
        for (exe, raw) in [
            ("sed", "-n 1,20p f"),
            ("sed", "s/a/we/g f"),
            ("sed", "/start/,/end/p f"),
            ("rsync", "-e ssh a h:b"),
        ] {
            assert!(!runs_hidden_program(exe, &args(raw)), "{exe} {raw}");
        }
    }
}
