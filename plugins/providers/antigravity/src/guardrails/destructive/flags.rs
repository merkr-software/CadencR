//! Flags and operands of a command, told apart without its full syntax.

pub(in super::super) fn positional_args<'a>(
    args: &'a [String],
    value_flags: &[&str],
) -> Vec<&'a str> {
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

pub(super) fn has_recursive_flag(args: &[String]) -> bool {
    has_short_or_long_flag(args, 'r', "--recursive")
        || has_short_or_long_flag(args, 'R', "--recursive")
}

pub(in super::super) fn has_short_or_long_flag(args: &[String], short: char, long: &str) -> bool {
    has_short_or_long_flag_with_values(args, short, long, &[])
}

fn has_short_or_long_flag_with_values(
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
pub(super) fn any_flag(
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

pub(super) fn value_flag_attached(arg: &str, value_flags: &[&str]) -> bool {
    value_flags.iter().any(|flag| {
        flag.starts_with('-')
            && !flag.starts_with("--")
            && flag.len() == 2
            && arg.len() > 2
            && arg.starts_with(flag)
    })
}
