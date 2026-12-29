//! Shell variable and tilde expansion for path targets (leaf module, std-only).

use std::borrow::Cow;
use std::path::Path;

/// Read-only view of process environment paths for variable expansion.
#[derive(Clone, Copy)]
pub(crate) struct EnvVars<'a> {
    pub(crate) home: Option<&'a Path>,
    pub(crate) xdg_data_home: Option<&'a Path>,
    pub(crate) tmpdir: Option<&'a Path>,
    pub(crate) username: Option<&'a str>,
}

/// Whether `word` contains shell variable, parameter, or command-substitution
/// syntax (`$VAR`, `${...}`, `$(...)`, `$?`, backticks, etc.).
pub(crate) fn has_shell_expansion(word: &str) -> bool {
    let bytes = word.as_bytes();
    for (idx, &b) in bytes.iter().enumerate() {
        if b == b'`' {
            return true;
        }
        if b == b'$' {
            if let Some(&next) = bytes.get(idx + 1) {
                if is_shell_param_start(next) {
                    return true;
                }
            }
        }
    }
    false
}

/// Expand leading tilde and (when `expand_shell` is true) supported shell
/// variables (`$HOME`, `$XDG_DATA_HOME`, `$TMPDIR`, `$USER`, `$LOGNAME`, and
/// nested `${VAR:-default}` forms). Returns `(expanded, unresolved)`.
pub(crate) fn expand_target<'a>(
    value: &'a str,
    vars: EnvVars<'_>,
    expand_shell: bool,
) -> (Cow<'a, str>, bool) {
    let (after_tilde, tilde_unresolved) = expand_tilde_prefix(value, vars);
    if tilde_unresolved || !expand_shell {
        return (after_tilde, tilde_unresolved);
    }
    match after_tilde {
        Cow::Borrowed(s) => expand_shell_vars(s, vars, 0),
        Cow::Owned(s) => {
            let (expanded, unresolved) = expand_shell_vars(&s, vars, 0);
            (Cow::Owned(expanded.into_owned()), unresolved)
        }
    }
}

fn expand_tilde_prefix<'a>(value: &'a str, vars: EnvVars<'_>) -> (Cow<'a, str>, bool) {
    let Some(rest) = value.strip_prefix('~') else {
        return (Cow::Borrowed(value), false);
    };
    let Some(home) = vars.home.and_then(Path::to_str) else {
        return (Cow::Borrowed(value), true);
    };
    if rest.is_empty() {
        return (Cow::Owned(home.to_owned()), false);
    }
    if let Some(after_slash) = rest.strip_prefix('/') {
        return (Cow::Owned(format!("{home}/{after_slash}")), false);
    }
    let (user_part, tail) = match rest.split_once('/') {
        Some((user, tail)) => (user, Some(tail)),
        None => (rest, None),
    };
    if vars.username == Some(user_part) {
        return match tail {
            Some(t) => (Cow::Owned(format!("{home}/{t}")), false),
            None => (Cow::Owned(home.to_owned()), false),
        };
    }
    (Cow::Borrowed(value), true)
}

fn expand_shell_vars<'a>(input: &'a str, vars: EnvVars<'_>, depth: usize) -> (Cow<'a, str>, bool) {
    if !input.as_bytes().iter().any(|&b| b == b'$' || b == b'`') {
        return (Cow::Borrowed(input), false);
    }
    if depth > 4 {
        return (Cow::Borrowed(""), true);
    }
    let bytes = input.as_bytes();
    let mut out = String::with_capacity(input.len());
    let mut pos = 0;
    while pos < bytes.len() {
        match bytes[pos] {
            b'`' => return (Cow::Borrowed(""), true),
            b'$' => match expand_dollar_at(input, bytes, pos, vars, depth) {
                Some((replacement, next_pos)) => {
                    out.push_str(&replacement);
                    pos = next_pos;
                }
                None => return (Cow::Borrowed(""), true),
            },
            _ => {
                let start = pos;
                pos += 1;
                while pos < bytes.len() && !matches!(bytes[pos], b'$' | b'`') {
                    pos += 1;
                }
                out.push_str(&input[start..pos]);
            }
        }
    }
    (Cow::Owned(out), false)
}

fn expand_dollar_at(
    input: &str,
    bytes: &[u8],
    pos: usize,
    vars: EnvVars<'_>,
    depth: usize,
) -> Option<(String, usize)> {
    let Some(&next) = bytes.get(pos + 1) else {
        return Some(("$".to_owned(), pos + 1));
    };
    if next == b'(' {
        return None;
    }
    if next == b'{' {
        let close = find_matching_brace(input, pos + 2)?;
        let expr = &input[pos + 2..close];
        let val = resolve_braced_var(expr, vars, depth + 1)?;
        return Some((val, close + 1));
    }
    if next.is_ascii_alphabetic() || next == b'_' {
        let start = pos + 1;
        let mut end = start + 1;
        while end < bytes.len() && (bytes[end].is_ascii_alphanumeric() || bytes[end] == b'_') {
            end += 1;
        }
        let val = lookup_known_var(&input[start..end], vars)?;
        return Some((val.to_owned(), end));
    }
    if is_shell_param_start(next) {
        return None;
    }
    Some(("$".to_owned(), pos + 1))
}

fn find_matching_brace(input: &str, start: usize) -> Option<usize> {
    let bytes = input.as_bytes();
    let mut depth = 1usize;
    let mut idx = start;
    while idx < bytes.len() {
        match bytes[idx] {
            b'\\' => idx += 2,
            b'{' => {
                depth += 1;
                idx += 1;
            }
            b'}' => {
                depth -= 1;
                if depth == 0 {
                    return Some(idx);
                }
                idx += 1;
            }
            _ => idx += 1,
        }
    }
    None
}

fn resolve_braced_var(expr: &str, vars: EnvVars<'_>, depth: usize) -> Option<String> {
    if expr.is_empty() {
        return None;
    }
    if expr.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_') {
        return lookup_known_var(expr, vars).map(str::to_owned);
    }
    let (name, default_expr) = expr
        .split_once(":-")
        .or_else(|| expr.split_once('-'))
        .filter(|(n, _)| {
            !n.is_empty() && n.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
        })?;
    if !is_known_var_name(name) {
        return None;
    }
    if let Some(val) = lookup_known_var(name, vars) {
        return Some(val.to_owned());
    }
    let (expanded, unresolved) = expand_shell_vars(default_expr, vars, depth);
    (!unresolved).then(|| expanded.into_owned())
}

fn is_shell_param_start(byte: u8) -> bool {
    byte.is_ascii_alphabetic()
        || matches!(
            byte,
            b'_' | b'{' | b'(' | b'0'..=b'9' | b'@' | b'*' | b'#' | b'?' | b'!' | b'-' | b'$'
        )
}

fn is_known_var_name(name: &str) -> bool {
    matches!(
        name,
        "HOME" | "XDG_DATA_HOME" | "TMPDIR" | "USER" | "LOGNAME"
    )
}

fn lookup_known_var<'a>(name: &str, vars: EnvVars<'a>) -> Option<&'a str> {
    match name {
        "HOME" => vars.home.and_then(Path::to_str),
        "XDG_DATA_HOME" => vars.xdg_data_home.and_then(Path::to_str),
        "TMPDIR" => vars.tmpdir.and_then(Path::to_str),
        "USER" | "LOGNAME" => vars.username,
        _ => None,
    }
}
