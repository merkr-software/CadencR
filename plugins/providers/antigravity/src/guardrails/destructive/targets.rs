//! Files that destructive and mutating shell commands delete or write.

use super::super::names::DELETE_BINS;
use super::flags::{has_recursive_flag, has_short_or_long_flag, positional_args};
use super::options::{parse, Options};
use super::sed::{sed_call, sed_written_files};
use super::writers::written_files;

pub(in super::super) struct MutationTargets<'a> {
    pub(in super::super) delete: Vec<&'a str>,
    pub(in super::super) write: Vec<&'a str>,
    /// Sources of the links created.
    pub(in super::super) linked: Vec<&'a str>,
    pub(in super::super) allow_dev_write: bool,
    pub(in super::super) recursive_perm: bool,
}

pub(in super::super) fn extract_mutation_targets<'a>(
    exe: &str,
    args: &'a [String],
) -> MutationTargets<'a> {
    let mut out = MutationTargets {
        delete: Vec::new(),
        write: Vec::new(),
        linked: Vec::new(),
        allow_dev_write: exe != "mv",
        recursive_perm: false,
    };
    if DELETE_BINS.contains(&exe) {
        out.delete = positional_args(args, &[]);
        return out;
    }
    match exe {
        "gio" => extract_gio_targets(args, &mut out),
        "mv" => extract_mv_targets(args, &mut out),
        "cp" | "install" | "ln" | "ditto" => extract_copy_targets(exe, args, &mut out),
        "tee" | "truncate" | "touch" | "mkdir" => extract_direct_write_targets(exe, args, &mut out),
        "sqlite3"
            if !args
                .iter()
                .any(|arg| arg.trim_start_matches('-') == "readonly") =>
        {
            extract_sqlite_targets(args, &mut out);
        }
        "dd" => {
            out.write = args
                .iter()
                .filter_map(|arg| arg.strip_prefix("of="))
                .collect();
        }
        "sed" => out.write = sed_written_files(&sed_call(args)),
        "rsync" => extract_rsync_targets(args, &mut out),
        "rclone" => extract_rclone_targets(args, &mut out),
        "tar" if args.iter().any(|arg| arg.starts_with("--remove-f")) => {
            out.delete = positional_args(args, &["-f", "-C"]);
            out.write = written_files(exe, args);
        }
        "zip" if has_short_or_long_flag(args, 'm', "--move") => {
            out.delete = positional_args(args, &[]);
        }
        "chmod" | "chown" | "chgrp" | "chflags" => {
            out.recursive_perm = has_recursive_flag(args);
            out.write = perm_targets(exe, args);
        }
        "scp" => {
            // The last operand is a destination; `host:path` is not local.
            let last = positional_args(args, &["-P", "-i", "-o", "-F", "-J", "-S", "-l", "-c"])
                .last()
                .copied();
            out.write.extend(last.filter(|dest| !dest.contains(':')));
        }
        _ => out.write = written_files(exe, args),
    }
    out
}

/// Options of `mv`, `cp`, `ln` and `install` that take a value.
const COPY_OPTIONS: Options = Options {
    short_values: b"tSmog",
    long_values: &["target-directory", "suffix", "mode", "owner", "group"],
};

/// `-o` and `-g` only take a value in `install`.
const MOVE_OPTIONS: Options = Options {
    short_values: b"tS",
    long_values: &["target-directory", "suffix"],
};

fn extract_gio_targets<'a>(args: &'a [String], out: &mut MutationTargets<'a>) {
    let Some((verb, rest)) = args.split_first() else {
        return;
    };
    match verb.as_str() {
        "trash" | "remove" => out.delete = positional_args(rest, &[]),
        "move" => extract_mv_targets(rest, out),
        "copy" | "mkdir" | "save" => out.write.extend(positional_args(rest, &[]).last()),
        _ => {}
    }
}

fn extract_mv_targets<'a>(args: &'a [String], out: &mut MutationTargets<'a>) {
    let mut parsed = parse(args, &MOVE_OPTIONS);
    let directory = parsed.values(&["t", "target-directory"]).pop();
    if let Some(dest) = directory.or_else(|| parsed.operands.pop()) {
        out.write.push(dest);
    }
    out.delete = parsed.operands;
}

fn extract_copy_targets<'a>(exe: &str, args: &'a [String], out: &mut MutationTargets<'a>) {
    let is_install = exe == "install";
    let options = if is_install {
        &COPY_OPTIONS
    } else {
        &MOVE_OPTIONS
    };
    let parsed = parse(args, options);
    if is_install && parsed.has(&["d", "directory"]) {
        out.write = parsed.operands;
        return;
    }
    let directory = parsed.values(&["t", "target-directory"]).pop();
    let only_source = exe == "ln" && parsed.operands.len() == 1;
    let dest = directory
        .or_else(|| only_source.then_some("."))
        .or_else(|| parsed.operands.last().copied());
    out.write.extend(dest);
    // Whatever is later written through the link reaches its source.
    if exe == "ln" {
        let sources = parsed
            .operands
            .len()
            .saturating_sub(usize::from(directory.is_none() && !only_source));
        out.linked = parsed.operands[..sources].to_vec();
    }
}

fn extract_direct_write_targets<'a>(exe: &str, args: &'a [String], out: &mut MutationTargets<'a>) {
    let value_flags: &[&str] = match exe {
        "truncate" => &["-s", "--size", "-r", "--reference"],
        "touch" => &["-d", "--date", "-r", "--reference", "-t"],
        "mkdir" => &["-m", "--mode"],
        _ => &[],
    };
    out.write = positional_args(args, value_flags);
}

fn extract_sqlite_targets<'a>(args: &'a [String], out: &mut MutationTargets<'a>) {
    let pos = positional_args(
        args,
        &["-cmd", "-init", "-separator", "-newline", "-nullvalue"],
    );
    let Some(&db) = pos.first() else {
        return;
    };
    let (file, options) = db.split_once('?').unwrap_or((db, ""));
    if file != ":memory:" && !options.contains("mode=ro") {
        out.write.push(file.strip_prefix("file:").unwrap_or(file));
    }
}

const RSYNC_OPTIONS: Options = Options {
    short_values: b"efMBT@",
    long_values: &[
        "rsh",
        "exclude",
        "include",
        "filter",
        "exclude-from",
        "include-from",
        "files-from",
        "log-file",
        "log-file-format",
        "timeout",
        "contimeout",
        "port",
        "bwlimit",
        "backup-dir",
        "suffix",
        "partial-dir",
        "temp-dir",
        "compare-dest",
        "copy-dest",
        "link-dest",
        "chmod",
        "chown",
        "usermap",
        "groupmap",
        "max-size",
        "min-size",
        "max-delete",
        "block-size",
        "out-format",
        "info",
        "debug",
        "password-file",
        "rsync-path",
        "iconv",
        "modify-window",
        "write-batch",
        "only-write-batch",
        "read-batch",
        "sockopts",
        "address",
        "skip-compress",
        "compress-level",
        "compress-choice",
        "checksum-choice",
    ],
};

fn extract_rsync_targets<'a>(args: &'a [String], out: &mut MutationTargets<'a>) {
    let mut parsed = parse(args, &RSYNC_OPTIONS);
    out.write = parsed.values(&["log-file", "backup-dir", "partial-dir", "write-batch"]);
    let removes = |options: &[(&str, Option<&str>)], prefix: &str| {
        options.iter().any(|(name, _)| name.starts_with(prefix))
    };
    let dest = parsed.operands.pop();
    if removes(&parsed.options, "del") {
        out.delete.extend(dest);
    } else {
        out.write.extend(dest);
    }
    if removes(&parsed.options, "remove-s") {
        out.delete.extend(parsed.operands);
    }
}

/// `remote:path` operands are on another machine.
fn extract_rclone_targets<'a>(args: &'a [String], out: &mut MutationTargets<'a>) {
    let operands = positional_args(args, &[]);
    let Some((verb, paths)) = operands.split_first() else {
        return;
    };
    let is_local = |path: &&&str| !path.contains(':');
    match *verb {
        "purge" | "delete" | "deletefile" | "rmdir" | "rmdirs" => {
            out.delete.extend(paths.iter().filter(is_local));
        }
        // The destination loses what the source does not hold.
        "sync" | "bisync" => out.delete.extend(paths.iter().skip(1).filter(is_local)),
        "move" | "moveto" => {
            out.delete.extend(paths.iter().take(1).filter(is_local));
            out.write.extend(paths.iter().skip(1).filter(is_local));
        }
        "copy" | "copyto" => out.write.extend(paths.iter().skip(1).filter(is_local)),
        _ => {}
    }
}

/// Whether `exe` writes or deletes any file its arguments name.
pub(in super::super) fn changes_operands(exe: &str, args: &[String]) -> bool {
    let targets = extract_mutation_targets(exe, args);
    !targets.write.is_empty() || !targets.delete.is_empty()
}

fn perm_targets<'a>(exe: &str, args: &'a [String]) -> Vec<&'a str> {
    let has_reference = args
        .iter()
        .any(|arg| arg == "--reference" || arg.starts_with("--reference="));
    let mut skip_mode = !has_reference;
    let mut literal = false;
    let mut out = Vec::new();
    for arg in args {
        if !literal && arg == "--" {
            literal = true;
            continue;
        }
        if !literal && arg.starts_with("--") {
            continue;
        }
        if !literal && exe == "chmod" && is_symbolic_chmod_mode(arg) {
            skip_mode = false;
            continue;
        }
        if !literal && arg.starts_with('-') && arg.len() > 1 {
            continue;
        }
        if skip_mode {
            skip_mode = false;
            continue;
        }
        out.push(arg.as_str());
    }
    out
}

fn is_symbolic_chmod_mode(arg: &str) -> bool {
    arg.len() >= 2
        && arg.starts_with('-')
        && arg[1..]
            .bytes()
            .all(|b| matches!(b, b'r' | b'w' | b'x' | b'X' | b's' | b't'))
}
