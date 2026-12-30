//! Lexical helpers for scanning inline script bodies (leaf module, std-only).

/// Extract quoted string literals in linear `O(N)` time, skipping escaped
/// characters and avoiding repeated scans on unclosed delimiters.
pub(super) fn extract_string_literals(code: &str) -> Vec<String> {
    let mut out = Vec::new();
    let bytes = code.as_bytes();
    let mut unclosed = [false; 3];
    let mut i = 0;
    while i < bytes.len() {
        let b = bytes[i];
        if b == b'\\' {
            i = (i + 2).min(bytes.len());
            continue;
        }
        let slot = match b {
            b'"' => Some((0usize, '"')),
            b'\'' => Some((1usize, '\'')),
            b'`' => Some((2usize, '`')),
            _ => None,
        };
        if let Some((idx, quote)) = slot {
            if !unclosed[idx] {
                if let Some((lit, rest)) = read_quoted_literal(&code[i + 1..], quote) {
                    let consumed = code.len() - rest.len();
                    if !lit.is_empty() {
                        out.push(lit);
                    }
                    i = consumed;
                    continue;
                }
                unclosed[idx] = true;
            }
        }
        i += 1;
    }
    out
}

/// Extract the first `count` direct, standalone string-literal arguments
/// following an opening parenthesis (rejecting variables, concatenations,
/// method chains like `.split(...)`, f-strings, and template interpolations).
pub(super) fn leading_static_path_args(
    after_open_paren: &str,
    count: usize,
) -> Option<Vec<String>> {
    let mut args = Vec::with_capacity(count);
    let mut rest = after_open_paren;
    for idx in 0..count {
        let trimmed = rest.trim_start();
        let (quote, after_q) = if let Some(r) = trimmed.strip_prefix('"') {
            ('"', r)
        } else if let Some(r) = trimmed.strip_prefix('\'') {
            ('\'', r)
        } else {
            return None;
        };
        let (lit, after_lit) = read_quoted_literal(after_q, quote)?;
        if lit.contains("${") {
            return None;
        }
        let after_ws = after_lit.trim_start();
        let next = after_ws.as_bytes().first().copied();
        if idx + 1 < count {
            if next != Some(b',') {
                return None;
            }
            rest = &after_ws[1..];
        } else if !matches!(next, Some(b')' | b',')) {
            return None;
        }
        args.push(lit);
    }
    Some(args)
}

/// Extract a static literal from an immediately preceding `Path("...")` or
/// `pathlib.Path("...")` receiver before `.write_text(` / `.write_bytes(`.
/// Rejects chained operators, parenthesized expressions, or earlier statements.
pub(super) fn leading_path_before_method(code: &str, marker_start: usize) -> Option<String> {
    let prefix = code[..marker_start]
        .trim_end()
        .strip_suffix('.')?
        .trim_end();
    let without_close = prefix.strip_suffix(')')?;
    let call_start = without_close
        .rfind("Path(")
        .or_else(|| without_close.rfind("path("))?;
    // Ensure the receiver is not wrapped in an outer grouping like `(Path("a") / "b")`.
    let before = without_close[..call_start].trim_end();
    if before.ends_with('(') {
        return None;
    }
    let inner = without_close[call_start + 5..].trim();
    let (quote, after_q) = if let Some(r) = inner.strip_prefix('"') {
        ('"', r)
    } else if let Some(r) = inner.strip_prefix('\'') {
        ('\'', r)
    } else {
        return None;
    };
    let (lit, trailing) = read_quoted_literal(after_q, quote)?;
    (trailing.trim().is_empty() && !lit.contains("${")).then_some(lit)
}

/// Whether `lower` contains a mutating `open(` / `opensync(` / `file.open(` call.
/// Inspects only the argument list inside each `open(...)` call for write modes
/// (plus explicit `.write(` / POSIX write flags) so read-only calls like
/// `print("all" in open("/etc/hosts").read())` do not false-positive.
pub(super) fn has_mutating_open_call(lower: &str) -> bool {
    let has_open =
        lower.contains("open(") || lower.contains("opensync(") || lower.contains("file.open(");
    if !has_open {
        return false;
    }
    if [
        ".write(",
        ".writelines(",
        "o_wronly",
        "o_rdwr",
        "o_creat",
        "o_trunc",
    ]
    .iter()
    .any(|marker| lower.contains(marker))
    {
        return true;
    }
    for marker in ["open(", "opensync(", "file.open("] {
        for (start, _) in lower.match_indices(marker) {
            let after = &lower[start + marker.len()..];
            let call_body = take_until_closing_paren(after);
            if open_args_have_write_mode(call_body) {
                return true;
            }
        }
    }
    false
}

fn take_until_closing_paren(s: &str) -> &str {
    let bytes = s.as_bytes();
    let mut depth = 1usize;
    let mut quote: Option<u8> = None;
    let mut i = 0;
    while i < bytes.len() {
        let b = bytes[i];
        if let Some(q) = quote {
            if b == b'\\' {
                i += 2;
                continue;
            }
            if b == q {
                quote = None;
            }
            i += 1;
            continue;
        }
        match b {
            b'"' | b'\'' => quote = Some(b),
            b'(' => depth += 1,
            b')' => {
                depth -= 1;
                if depth == 0 {
                    return &s[..i];
                }
            }
            _ => {}
        }
        i += 1;
    }
    s
}

fn open_args_have_write_mode(call_body: &str) -> bool {
    let Some((_, rest)) = call_body.split_once(',') else {
        return false;
    };
    for lit in extract_string_literals(rest) {
        if lit.len() <= 5
            && lit
                .bytes()
                .all(|b| matches!(b, b'r' | b'w' | b'a' | b'x' | b'b' | b't' | b'+' | b'u'))
            && lit.bytes().any(|b| matches!(b, b'w' | b'a' | b'x' | b'+'))
        {
            return true;
        }
    }
    false
}

pub(super) fn read_quoted_literal(rest: &str, quote: char) -> Option<(String, &str)> {
    let mut out = String::new();
    let mut chars = rest.char_indices();
    while let Some((idx, ch)) = chars.next() {
        if ch == '\\' {
            if let Some((_, esc)) = chars.next() {
                out.push(esc);
            }
            continue;
        }
        if ch == quote {
            return Some((out, &rest[idx + ch.len_utf8()..]));
        }
        out.push(ch);
    }
    None
}

pub(super) fn starts_with_root_literal(arg: &str) -> bool {
    let trimmed = arg
        .strip_prefix("path(")
        .or_else(|| arg.strip_prefix("pathlib.path("))
        .unwrap_or(arg)
        .trim_start();
    for quote in ['"', '\''] {
        if let Some(rest) = trimmed.strip_prefix(quote) {
            if let Some(after_slash) = rest.strip_prefix('/') {
                if let Some(after_quote) = after_slash.strip_prefix(quote) {
                    let next = after_quote.trim_start().as_bytes().first().copied();
                    if matches!(next, None | Some(b')' | b',')) {
                        return true;
                    }
                }
            }
        }
    }
    false
}

pub(super) fn contains_word(haystack: &str, needle: &str) -> bool {
    haystack.match_indices(needle).any(|(start, _)| {
        let before_ok = start == 0
            || !haystack[..start]
                .chars()
                .next_back()
                .is_some_and(|c| c.is_ascii_alphanumeric() || c == '_');
        let end = start + needle.len();
        let after_ok = end == haystack.len()
            || !haystack[end..]
                .chars()
                .next()
                .is_some_and(|c| c.is_ascii_alphanumeric() || c == '_');
        before_ok && after_ok
    })
}
