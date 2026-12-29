//! Target extraction and flag/argument parsing for destructive and mutating
//! shell commands (leaf module, std-only).

pub(crate) const DELETE_BINS: &[&str] = &[
    "rm",
    "rmdir",
    "unlink",
    "shred",
    "srm",
    "trash",
    "trash-put",
];

pub(super) struct MutationTargets<'a> {
    pub(super) delete: Vec<&'a str>,
    pub(super) write: Vec<&'a str>,
    pub(super) allow_dev_write: bool,
    pub(super) recursive_perm: bool,
}

pub(super) fn extract_mutation_targets<'a>(exe: &str, args: &'a [String]) -> MutationTargets<'a> {
    let mut out = MutationTargets {
        delete: Vec::new(),
        write: Vec::new(),
        allow_dev_write: exe != "mv",
        recursive_perm: false,
    };
    if DELETE_BINS.contains(&exe) {
        out.delete = positional_args(args, &[]);
        return out;
    }
    if exe == "gio"
        && args
            .first()
            .is_some_and(|sub| matches!(sub.as_str(), "trash" | "remove"))
    {
        out.delete = positional_args(&args[1..], &[]);
        return out;
    }
    match exe {
        "mv" => extract_mv_targets(args, &mut out),
        "cp" | "install" | "ln" => extract_copy_targets(exe, args, &mut out),
        "tee" | "truncate" | "touch" | "mkdir" => extract_direct_write_targets(exe, args, &mut out),
        "sqlite3" => extract_sqlite_targets(args, &mut out),
        "dd" => {
            out.write = args
                .iter()
                .filter_map(|arg| arg.strip_prefix("of="))
                .collect();
        }
        "sed" if has_sed_in_place_flag(args) => {
            out.write = sed_in_place_files(args);
        }
        "rsync" => extract_rsync_targets(args, &mut out),
        "chmod" | "chown" => {
            out.recursive_perm = has_recursive_flag(args);
            out.write = perm_targets(exe, args);
        }
        _ => {}
    }
    out
}

fn extract_mv_targets<'a>(args: &'a [String], out: &mut MutationTargets<'a>) {
    let target_dir = extract_target_directory(args);
    let rest = positional_args(args, &["-t", "--target-directory"]);
    match target_dir {
        Some(dir) => {
            out.delete = rest;
            out.write.push(dir);
        }
        None => {
            let split = rest.len().saturating_sub(1);
            out.delete.extend_from_slice(&rest[..split]);
            if let Some(&dest) = rest.last() {
                out.write.push(dest);
            }
        }
    }
}

fn extract_copy_targets<'a>(exe: &str, args: &'a [String], out: &mut MutationTargets<'a>) {
    let value_flags = &["-t", "--target-directory", "-m", "-o", "-g"];
    if exe == "install" && has_short_or_long_flag_with_values(args, 'd', "--directory", value_flags)
    {
        out.write = positional_args(args, value_flags);
        return;
    }
    let dest = extract_target_directory(args).or_else(|| {
        let pos = positional_args(args, value_flags);
        if exe == "ln" && pos.len() == 1 {
            Some(".")
        } else {
            pos.last().copied()
        }
    });
    if let Some(dest) = dest {
        out.write.push(dest);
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
    if let Some(&db) = pos.first().filter(|&&p| p != ":memory:") {
        out.write.push(db);
    }
}

fn extract_rsync_targets<'a>(args: &'a [String], out: &mut MutationTargets<'a>) {
    let targets = positional_args(
        args,
        &[
            "-e",
            "--rsh",
            "--exclude",
            "--include",
            "--filter",
            "--exclude-from",
            "--include-from",
        ],
    );
    if let Some(&dest) = targets.last() {
        if args
            .iter()
            .any(|arg| arg == "--del" || arg.starts_with("--delete"))
        {
            out.delete.push(dest);
        } else {
            out.write.push(dest);
        }
    }
}

fn has_sed_in_place_flag(args: &[String]) -> bool {
    any_flag(args, &["-e", "-f", "--expression", "--file"], |arg| {
        arg == "--in-place"
            || arg.starts_with("--in-place=")
            || (arg.starts_with('-')
                && !arg.starts_with("--")
                && !arg.starts_with("-e")
                && !arg.starts_with("-f")
                && arg[1..].contains('i'))
    })
}

fn sed_in_place_files(args: &[String]) -> Vec<&str> {
    let has_explicit_script = any_flag(args, &[], |arg| {
        matches!(arg, "-e" | "-f" | "--expression" | "--file")
            || arg.starts_with("--expression=")
            || arg.starts_with("--file=")
            || (arg.starts_with("-e") && arg.len() > 2)
            || (arg.starts_with("-f") && arg.len() > 2)
    });
    let mut files = Vec::new();
    let mut skip_script = !has_explicit_script;
    let mut literal = false;
    let mut idx = 0;
    while idx < args.len() {
        let arg = &args[idx];
        if !literal && arg == "--" {
            literal = true;
            idx += 1;
            continue;
        }
        if !literal && matches!(arg.as_str(), "-e" | "-f" | "--expression" | "--file") {
            idx += 2;
            continue;
        }
        if !literal && is_standalone_sed_i(arg) {
            if let Some(next) = args.get(idx + 1) {
                let remaining_after_next = count_remaining_positionals(&args[idx + 2..]);
                let min_following = if has_explicit_script { 1 } else { 2 };
                if next.is_empty()
                    || (is_bsd_backup_suffix(next) && remaining_after_next >= min_following)
                {
                    idx += 2;
                    continue;
                }
            }
            idx += 1;
            continue;
        }
        if !literal && arg.starts_with('-') && arg.len() > 1 {
            idx += 1;
            continue;
        }
        if skip_script {
            skip_script = false;
            idx += 1;
            continue;
        }
        if !arg.is_empty() {
            files.push(arg.as_str());
        }
        idx += 1;
    }
    files
}

fn is_standalone_sed_i(arg: &str) -> bool {
    arg == "-i"
        || (arg.starts_with('-')
            && !arg.starts_with("--")
            && arg.ends_with('i')
            && arg[1..].bytes().all(|b| b.is_ascii_alphabetic()))
}

fn is_bsd_backup_suffix(token: &str) -> bool {
    token.starts_with('.')
        && !token.contains('/')
        && !token.chars().any(char::is_whitespace)
        && token.len() <= 16
}

fn count_remaining_positionals(args: &[String]) -> usize {
    positional_args(args, &["-e", "-f", "--expression", "--file"]).len()
}

fn extract_target_directory(args: &[String]) -> Option<&str> {
    for (idx, arg) in args.iter().enumerate() {
        if arg == "--" {
            break;
        }
        if matches!(arg.as_str(), "-t" | "--target-directory") {
            return args.get(idx + 1).map(String::as_str);
        }
        if let Some(dir) = arg
            .strip_prefix("--target-directory=")
            .or_else(|| arg.strip_prefix("-t").filter(|s| !s.is_empty()))
        {
            return Some(dir);
        }
    }
    None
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

pub(crate) fn positional_args<'a>(args: &'a [String], value_flags: &[&str]) -> Vec<&'a str> {
    let mut out = Vec::new();
    let mut literal = false;
    let mut idx = 0;
    while idx < args.len() {
        let arg = &args[idx];
        if literal {
            out.push(arg.as_str());
            idx += 1;
            continue;
        }
        if arg == "--" {
            literal = true;
            idx += 1;
            continue;
        }
        if value_flags.contains(&arg.as_str()) {
            idx += 2;
            continue;
        }
        if arg.starts_with('-') && arg.len() > 1 {
            idx += 1;
            continue;
        }
        out.push(arg.as_str());
        idx += 1;
    }
    out
}

fn has_recursive_flag(args: &[String]) -> bool {
    has_short_or_long_flag(args, 'r', "--recursive")
        || has_short_or_long_flag(args, 'R', "--recursive")
}

pub(crate) fn has_short_or_long_flag(args: &[String], short: char, long: &str) -> bool {
    has_short_or_long_flag_with_values(args, short, long, &[])
}

pub(crate) fn has_short_or_long_flag_with_values(
    args: &[String],
    short: char,
    long: &str,
    value_flags: &[&str],
) -> bool {
    any_flag(args, value_flags, |arg| {
        arg == long
            || (arg.starts_with('-')
                && !arg.starts_with("--")
                && !value_flag_attached(arg, value_flags)
                && arg[1..].contains(short))
    })
}

/// Scan flags before `--`, skipping values of `value_flags`, and test `pred`.
pub(crate) fn any_flag(
    args: &[String],
    value_flags: &[&str],
    mut pred: impl FnMut(&str) -> bool,
) -> bool {
    let mut idx = 0;
    while idx < args.len() {
        let arg = &args[idx];
        if arg == "--" {
            break;
        }
        if value_flags.contains(&arg.as_str()) {
            idx += 2;
            continue;
        }
        if pred(arg.as_str()) {
            return true;
        }
        idx += 1;
    }
    false
}

pub(crate) fn value_flag_attached(arg: &str, value_flags: &[&str]) -> bool {
    value_flags.iter().any(|flag| {
        flag.starts_with('-')
            && !flag.starts_with("--")
            && flag.len() == 2
            && arg.len() > 2
            && arg.starts_with(flag)
    })
}
