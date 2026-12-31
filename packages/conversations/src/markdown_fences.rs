//! Where the code blocks of a message start and end, in a list or a quote too.

/// The line that opens a code block.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct OpenFence<'a> {
    mark: char,
    length: usize,
    /// The quotes it sits in: each of its lines repeats their `>`.
    quotes: usize,
    /// The columns before it inside those quotes, a list's bullet included.
    indent: usize,
    info: &'a str,
}

impl<'a> OpenFence<'a> {
    /// The fence `line` opens. Read it only outside another one.
    pub(crate) fn opened_by(line: &'a str) -> Option<Self> {
        let mut quotes = 0;
        let mut inner = line;
        let mut text = without_blanks(line);
        while let Some(next) = quoted(text).or_else(|| list_item(text)) {
            if text.starts_with('>') {
                quotes += 1;
                inner = next;
            }
            text = without_blanks(next);
        }
        let mark = text.chars().next().filter(|c| matches!(c, '`' | '~'))?;
        let info = text.trim_start_matches(mark);
        let length = text.len() - info.len();
        // With a backtick in its info string, it is an inline span.
        let opens = length >= 3 && !(mark == '`' && info.contains('`'));
        opens.then_some(Self {
            mark,
            length,
            quotes,
            indent: inner.len() - text.len(),
            info,
        })
    }

    pub(crate) fn language(&self) -> &'a str {
        self.info.split_whitespace().next().unwrap_or_default()
    }

    /// Its quote stops before `line`, and the block with it: read the line as
    /// one outside it.
    pub(crate) fn left_by(&self, line: &str) -> bool {
        self.unquoted(line).is_none()
    }

    pub(crate) fn closed_by(&self, line: &str) -> bool {
        self.unquoted(line).is_some_and(|text| {
            let text = without_blanks(text).trim_end();
            text.len() >= self.length && text.chars().all(|c| c == self.mark)
        })
    }

    /// `line` of the block as it reads in it, without what it repeats of the
    /// quotes and the indentation of its fence.
    pub(crate) fn body_line<'l>(&self, line: &'l str) -> &'l str {
        let text = self.unquoted(line).unwrap_or(line);
        let blanks = text.len() - without_blanks(text).len();
        &text[blanks.min(self.indent)..]
    }

    fn unquoted<'l>(&self, line: &'l str) -> Option<&'l str> {
        (0..self.quotes).try_fold(line, |text, _| quoted(without_blanks(text)))
    }
}

fn without_blanks(text: &str) -> &str {
    text.trim_start_matches([' ', '\t'])
}

/// What a quote holds: its mark takes the space after it.
fn quoted(text: &str) -> Option<&str> {
    let inner = text.strip_prefix('>')?;
    Some(inner.strip_prefix(' ').unwrap_or(inner))
}

/// What follows the bullet or the number of a list item.
fn list_item(text: &str) -> Option<&str> {
    let unnumbered = text.trim_start_matches(|c: char| c.is_ascii_digit());
    let marks: &[char] = if unnumbered.len() == text.len() {
        &['-', '*', '+']
    } else {
        &['.', ')']
    };
    unnumbered
        .strip_prefix(marks)
        .filter(|item| item.starts_with([' ', '\t']))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The body of the block that `block` is, from its first line to its last.
    fn body(block: &str) -> Vec<&str> {
        let mut lines = block.lines();
        let fence = OpenFence::opened_by(lines.next().unwrap()).unwrap();
        lines
            .take_while(|line| !fence.closed_by(line))
            .map(|line| fence.body_line(line))
            .collect()
    }

    #[test]
    fn a_block_loses_what_surrounds_it_only() {
        for block in [
            "```rust\na\n  b\n```",
            "  ```rust\n  a\n    b\n  ```",
            "- ```rust\n  a\n    b\n  ```",
            "12. ```rust\n    a\n      b\n    ```",
            "> ```rust\n> a\n>   b\n> ```",
            "> - ```rust\n>   a\n>     b\n>   ```",
            "- > ```rust\n  > a\n  >   b\n  > ```",
        ] {
            assert_eq!(body(block), ["a", "  b"], "{block}");
            let opening = OpenFence::opened_by(block.lines().next().unwrap());
            assert_eq!(opening.unwrap().language(), "rust", "{block}");
        }
    }

    #[test]
    fn a_line_less_indented_than_its_fence_keeps_its_text() {
        // The wide space is no indentation, and is longer than the fence's.
        assert_eq!(
            body("  ```\na\n\u{3000}b\n \n  ```"),
            ["a", "\u{3000}b", ""]
        );
    }

    #[test]
    fn only_a_long_enough_run_of_its_mark_closes_a_block() {
        assert_eq!(
            body("~~~~\n~~~\n```\n> ~~~~\n~~~~~\nafter"),
            ["~~~", "```", "> ~~~~"]
        );
    }

    #[test]
    fn a_block_ends_with_the_quote_it_sits_in() {
        let fence = OpenFence::opened_by("> > ```sh").unwrap();
        for line in ["> > ls", ">> ls", "> > ```"] {
            assert!(!fence.left_by(line), "{line}");
        }
        for line in ["ls", "", "> ls", "```"] {
            assert!(fence.left_by(line), "{line}");
            assert!(!fence.closed_by(line), "{line}");
        }
        assert!(!OpenFence::opened_by("```sh").unwrap().left_by("ls"));
    }

    #[test]
    fn an_inline_span_opens_nothing() {
        for line in ["```a``` b", "`` x", "-```", "text ```", ""] {
            assert_eq!(OpenFence::opened_by(line), None, "{line}");
        }
    }
}
