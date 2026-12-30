//! Expansions whose value cannot be a path, and arithmetic: both are common
//! in file names and loops, and neither hides anything.

/// Stands for a number, a date or a short hash.
pub(super) const TOKEN: char = '0';

/// `$$`, `$?`, `$#`: the length of the expansion.
pub(super) fn special_parameter_length(text: &str) -> Option<usize> {
    if ["$$", "$?", "$#"].iter().any(|name| text.starts_with(name)) {
        return Some(2);
    }
    ["$RANDOM", "$SECONDS", "$EPOCHSECONDS"]
        .iter()
        .find(|name| {
            text.strip_prefix(**name).is_some_and(|rest| {
                !rest.starts_with(|c: char| c.is_ascii_alphanumeric() || c == '_')
            })
        })
        .map(|name| name.len())
}

/// Whether a substitution prints one word without a slash: `date +%s`.
pub(super) fn prints_a_token(script: &str) -> bool {
    let is_plain = script.bytes().all(|b| {
        b.is_ascii_alphanumeric()
            || matches!(
                b,
                b' ' | b'+' | b'%' | b'-' | b'_' | b'=' | b':' | b'"' | b'\''
            )
    });
    let mut words = script.split_ascii_whitespace();
    is_plain
        && match words.next() {
            Some("date") => words.all(|word| {
                // `%D` and `%x` print slashes.
                word == "-u"
                    || (word.trim_start_matches(['"', '\'']).starts_with('+')
                        && !word.contains("%D")
                        && !word.contains("%x")
                        && !word.contains("%E")
                        && !word.contains("%c"))
            }),
            Some("git") => {
                words.next() == Some("rev-parse")
                    && words.next().is_some_and(|word| word.starts_with("--short"))
                    && words.all(|word| word == "HEAD")
            }
            Some("uuidgen") => words.next().is_none(),
            Some("id") => words.next() == Some("-u") && words.next().is_none(),
            _ => false,
        }
}

/// Whether `text`, found between `((` and `))`, only computes. dash runs it
/// as commands, so anything that could be one is not arithmetic here.
pub(super) fn only_computes(text: &str) -> bool {
    let mut previous = ' ';
    let mut after_space = false;
    let mut chars = text.chars().peekable();
    let is_operand = |c: char| c.is_ascii_alphanumeric() || matches!(c, '_' | '$');
    while let Some(ch) = chars.next() {
        if ch.is_ascii_whitespace() {
            after_space = true;
            continue;
        }
        if !is_operand(ch) && !"+-*/%<>=!&|?:(),{}#[]".contains(ch) {
            return false;
        }
        let follows_a_word = after_space && (is_operand(previous) || previous == ')');
        // `rm x`, `rm -r /x`.
        let starts_an_argument = is_operand(ch)
            || (matches!(ch, '/' | '-')
                && chars.peek().is_none_or(|next| !next.is_ascii_whitespace()));
        if follows_a_word && starts_an_argument {
            return false;
        }
        previous = ch;
        after_space = false;
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tells_arithmetic_from_nested_groups() {
        for text in [
            "i++",
            "i=0;",
            " a > 3 ",
            "x = a / b",
            "i<3",
            "n % 2 == 0",
            "",
        ] {
            let text = text.trim_end_matches(';');
            assert!(only_computes(text), "{text}");
        }
        for text in [
            "rm x",
            "rm -r /x",
            "rm -rf /",
            "ls; id",
            "echo ~",
            "rm -r $x",
            "\"ls\" -l",
        ] {
            assert!(!only_computes(text), "{text}");
        }
    }

    #[test]
    fn knows_the_substitutions_that_print_a_token() {
        for script in [
            "date +%s",
            "date -u +%Y-%m-%d",
            "date '+%H:%M'",
            "git rev-parse --short HEAD",
        ] {
            assert!(prints_a_token(script), "{script}");
        }
        for script in [
            "date +%D",
            "date -r /x",
            "echo ../..",
            "git rev-parse --show-toplevel",
        ] {
            assert!(!prints_a_token(script), "{script}");
        }
    }
}
