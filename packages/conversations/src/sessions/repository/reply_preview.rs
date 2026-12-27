//! The prose of an agent reply with the markdown syntax taken out, so a
//! one-line preview (a sidebar row, a notification) reads "Implemented Added
//! bon…" rather than "## Implemented - Added `bon`…".

use std::sync::LazyLock;

use regex_lite::Regex;

/// `[text](url)` and `![alt](url)` keep only their text.
static LINK: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"!?\[([^\]]*)\]\([^)]*\)").expect("valid link pattern"));
/// What opens a heading, quote, list item or checkbox line.
static LINE_MARKER: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^(?:#{1,6}\s+|>\s*|(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?)+")
        .expect("valid line marker pattern")
});
/// A line made only of a rule or a table separator.
static RULE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^[\s|:*_-]+$").expect("valid rule pattern"));

/// Markdown down to its prose: code blocks, rules and table separators go,
/// line markers, bold and code spans are stripped, links keep their text and
/// table cells their content. Stops once it holds `max_chars`: a preview never
/// needs the rest of a long reply.
pub(super) fn plain_text(markdown: &str, max_chars: usize) -> String {
    plain_lines(markdown, max_chars).join(" ")
}

/// [`plain_text`] on the lines the reply was written on, cut at `max_chars`
/// with an ellipsis.
pub(super) fn plain_excerpt(markdown: &str, max_chars: usize) -> String {
    cut(plain_lines(markdown, max_chars).join("\n"), max_chars)
}

/// The start of a text exactly as it was written, code and markers included,
/// without its empty lines: what the user typed is not markdown to clean up.
pub(crate) fn written_excerpt(text: &str, max_chars: usize) -> String {
    let lines: Vec<&str> = text
        .lines()
        .map(str::trim_end)
        .filter(|line| !line.is_empty())
        .collect();
    cut(lines.join("\n"), max_chars)
}

/// Ends `text` with an ellipsis after `max_chars`, on a char boundary.
pub(super) fn cut(text: String, max_chars: usize) -> String {
    match text.char_indices().nth(max_chars) {
        Some((end, _)) => format!("{}…", text[..end].trim_end()),
        None => text,
    }
}

fn plain_lines(markdown: &str, max_chars: usize) -> Vec<String> {
    let mut lines = Vec::new();
    let mut held = 0;
    let mut in_fence = false;
    for line in markdown.lines() {
        let line = line.trim();
        if line.starts_with("```") || line.starts_with("~~~") {
            in_fence = !in_fence;
            continue;
        }
        if in_fence || line.is_empty() || RULE.is_match(line) {
            continue;
        }
        let line = LINE_MARKER.replace(line, "");
        let line = LINK
            .replace_all(&line, "$1")
            .replace("**", "")
            .replace('`', "");
        let line = if line.starts_with('|') {
            line.replace('|', " ")
        } else {
            line
        };
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        lines.push(line.to_owned());
        held += line.chars().count();
        // Past the limit, so that whoever cuts there sees something was left out.
        if held > max_chars {
            break;
        }
        held += 1;
    }
    lines
}

#[cfg(test)]
mod tests {
    use super::super::queries::{preview_snippet, PREVIEW_MAX_CHARS};
    use super::*;

    fn preview(markdown: &str) -> String {
        preview_snippet(&plain_text(markdown, PREVIEW_MAX_CHARS), PREVIEW_MAX_CHARS)
    }

    #[test]
    fn strips_headings_lists_and_inline_markup() {
        let markdown = "## Implemented\n\n- Added `bon = \"3.9\"` to **all** crates.\n1. See [the docs](https://bon-rs.com).";
        assert_eq!(
            preview(markdown),
            "Implemented Added bon = \"3.9\" to all crates. See the docs."
        );
    }

    #[test]
    fn drops_code_blocks_rules_and_table_separators() {
        let markdown = "Run this:\n```sh\npnpm test\n```\n---\n| a | b |\n|---|---|\nDone.";
        assert_eq!(preview(markdown), "Run this: a b Done.");
    }

    #[test]
    fn keeps_identifiers_and_checkbox_text() {
        assert_eq!(
            preview("- [x] renamed snake_case_name"),
            "renamed snake_case_name"
        );
        assert_eq!(preview("Returns `Vec<T>`."), "Returns Vec<T>.");
        assert_eq!(
            preview("Calls `__init__` when `a || b`."),
            "Calls __init__ when a || b."
        );
    }

    #[test]
    fn stops_reading_once_the_preview_is_full() {
        let markdown = format!("{}\nnever read", "word ".repeat(30));
        assert!(!plain_text(&markdown, PREVIEW_MAX_CHARS).contains("never read"));
    }

    #[test]
    fn an_excerpt_keeps_the_lines_and_ends_on_an_ellipsis_once_cut() {
        let markdown = "## Done\n\n- first é\n- second\n\n```\ncode\n```\nand more";

        assert_eq!(
            plain_excerpt(markdown, 100),
            "Done\nfirst é\nsecond\nand more"
        );
        assert_eq!(plain_excerpt(markdown, 12), "Done\nfirst é…");
        assert_eq!(plain_excerpt("```\ncode only\n```", 100), "");
    }

    #[test]
    fn a_written_excerpt_keeps_the_text_as_it_was_typed() {
        let text = "# Fix this  \n\n```\n  let é = 1;\n```\n";

        assert_eq!(
            written_excerpt(text, 100),
            "# Fix this\n```\n  let é = 1;\n```"
        );
        assert_eq!(written_excerpt(text, 22), "# Fix this\n```\n  let é…");
        assert_eq!(written_excerpt(" \n\n", 100), "");
    }
}
