//! Brace expansion (`{a,b}`, `{1..9}`) of unquoted words.
//!
//! The lexer marks unquoted braces and commas with private-use characters, so
//! quoted ones stay literal here.

pub(super) const OPEN: char = '\u{E000}';
pub(super) const SEPARATOR: char = '\u{E001}';
pub(super) const CLOSE: char = '\u{E002}';

const MAX_WORDS: usize = 256;
const MAX_GROUPS: usize = 64;

pub(super) fn is_marker(ch: char) -> bool {
    matches!(ch, OPEN | SEPARATOR | CLOSE)
}

/// Restore the characters the markers stand for.
pub(super) fn literal(word: &str) -> String {
    word.chars()
        .map(|ch| match ch {
            OPEN => '{',
            SEPARATOR => ',',
            CLOSE => '}',
            other => other,
        })
        .collect()
}

/// Every word `marked` expands to, or `None` when there are too many to check.
/// A sequence becomes the glob `*`: its exact values never matter.
pub(super) fn expand(marked: &str) -> Option<Vec<String>> {
    if marked.matches(OPEN).count() > MAX_GROUPS {
        return None;
    }
    expand_from(marked)
}

fn expand_from(marked: &str) -> Option<Vec<String>> {
    for (open, _) in marked.match_indices(OPEN) {
        let body_start = open + OPEN.len_utf8();
        let Some((body, after)) = split_group(&marked[body_start..]) else {
            continue;
        };
        let alternatives = top_level_parts(body);
        let values = if alternatives.len() > 1 {
            let mut values = Vec::new();
            for part in alternatives {
                values.extend(expand_from(part)?);
            }
            values
        } else if is_sequence(body) {
            vec!["*".to_owned()]
        } else {
            continue;
        };
        let suffixes = expand_from(after)?;
        if values.len().saturating_mul(suffixes.len()) > MAX_WORDS {
            return None;
        }
        let prefix = literal(&marked[..open]);
        return Some(
            values
                .iter()
                .flat_map(|value| suffixes.iter().map(move |suffix| (value, suffix)))
                .map(|(value, suffix)| format!("{prefix}{value}{suffix}"))
                .collect(),
        );
    }
    Some(vec![literal(marked)])
}

fn split_group(rest: &str) -> Option<(&str, &str)> {
    let mut depth = 1usize;
    for (idx, ch) in rest.char_indices() {
        match ch {
            OPEN => depth += 1,
            CLOSE => {
                depth -= 1;
                if depth == 0 {
                    return Some((&rest[..idx], &rest[idx + ch.len_utf8()..]));
                }
            }
            _ => {}
        }
    }
    None
}

fn top_level_parts(body: &str) -> Vec<&str> {
    let mut parts = Vec::new();
    let mut depth = 0usize;
    let mut start = 0;
    for (idx, ch) in body.char_indices() {
        match ch {
            OPEN => depth += 1,
            CLOSE => depth = depth.saturating_sub(1),
            SEPARATOR if depth == 0 => {
                parts.push(&body[start..idx]);
                start = idx + ch.len_utf8();
            }
            _ => {}
        }
    }
    parts.push(&body[start..]);
    parts
}

fn is_sequence(body: &str) -> bool {
    let bounds: Vec<&str> = body.split("..").collect();
    matches!(bounds.len(), 2 | 3)
        && bounds.iter().all(|bound| {
            let digits = bound.strip_prefix('-').unwrap_or(bound);
            !digits.is_empty()
                && (digits.bytes().all(|b| b.is_ascii_digit())
                    || (digits.len() == 1 && digits.as_bytes()[0].is_ascii_alphabetic()))
        })
}

#[cfg(test)]
mod tests {
    use super::super::parse_command_line;

    fn words(command: &str) -> Vec<String> {
        parse_command_line(command).pipelines[0].segments[0]
            .words
            .clone()
    }

    #[test]
    fn expands_unquoted_groups_only() {
        assert_eq!(words("a{b,c}d x"), ["abd", "acd", "x"]);
        assert_eq!(words("{a,b{c,d}}"), ["a", "bc", "bd"]);
        assert_eq!(words("echo f{1..3}"), ["echo", "f*"]);
        assert_eq!(words("echo '{a,b}' \"{a,b}\""), ["echo", "{a,b}", "{a,b}"]);
        assert_eq!(
            words("echo {} {a} HEAD@{1}"),
            ["echo", "{}", "{a}", "HEAD@{1}"]
        );
        assert_eq!(words("echo ${X:-a,b}"), ["echo", "${X:-a,b}"]);
    }

    #[test]
    fn gives_up_on_too_many_words_and_on_forged_markers() {
        assert!(!parse_command_line(&format!("echo {}", "{a,b}".repeat(10))).complete);
        assert!(!parse_command_line("echo \u{E000}a\u{E001}b\u{E002}").complete);
    }
}
