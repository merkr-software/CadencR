//! The edit engine: a new version from a base version and the agent's
//! `old_text` / `new_text` replacements, all or nothing.

use std::fmt::Display;

use serde::{Deserialize, Serialize};

use super::limits::{check_edits, check_html, normalize_title};

/// One replacement. `old_text` must occur exactly once in the document as the
/// edits before it left it; an empty `new_text` deletes it.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
pub(crate) struct VisualEdit {
    pub old_text: String,
    pub new_text: String,
}

/// The stored version an edit starts from.
#[derive(Debug, Clone, Copy)]
pub(crate) struct BaseVersion<'a> {
    pub version: i64,
    pub title: &'a str,
    pub html: &'a str,
}

/// What the new version holds.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct EditedVisual {
    pub title: String,
    pub html: String,
}

/// Where `needle` occurs in a document.
#[derive(Debug, PartialEq, Eq)]
enum Occurrence {
    Missing,
    Once(usize),
    /// How many times, at least two.
    Many(usize),
}

/// Apply `edits` in order to `base`, then rename it to `title` when given.
/// Any failure applies nothing, and its message says which edit failed and
/// why, so the agent can fix its call.
pub(crate) fn edit_visual(
    base: BaseVersion<'_>,
    edits: &[VisualEdit],
    title: Option<&str>,
) -> Result<EditedVisual, String> {
    let refuse = |cause: &dyn Display| refused(base.version, cause);
    check_edits(edits).map_err(|cause| refuse(&cause))?;
    let title = match title {
        Some(title) => normalize_title(title).map_err(|cause| refuse(&cause))?,
        None => base.title.to_string(),
    };
    let mut html = base.html.to_string();
    for (index, edit) in edits.iter().enumerate() {
        let (cause, advice) = match occurrence(&html, &edit.old_text) {
            Occurrence::Once(start) => {
                html = replace_at(&html, start, edit);
                continue;
            }
            Occurrence::Missing => (
                "not found".to_string(),
                "copy it exactly, whitespace included (project_visual_read returns the HTML)",
            ),
            Occurrence::Many(count) => (
                format!("occurs {count} times"),
                "include more surrounding text so it occurs exactly once",
            ),
        };
        return Err(refuse(&format!(
            "edit {}: old_text {cause} {}; {advice}",
            index + 1,
            document_state(base.version, index)
        )));
    }
    if html == base.html && title == base.title {
        return Err(refuse(&format!(
            "the edits leave the HTML and title of version {} unchanged",
            base.version
        )));
    }
    // The same rules as a new visual's HTML: an edit may not empty it either.
    check_html(&html).map_err(|cause| refuse(&format!("after the edits, {cause}")))?;
    Ok(EditedVisual { title, html })
}

fn refused(base_version: i64, cause: &dyn Display) -> String {
    format!("{cause}. Nothing was saved; version {base_version} is unchanged.")
}

/// The document the edit at `index` (0-based) is matched against.
fn document_state(base_version: i64, index: usize) -> String {
    match index {
        0 => format!("in version {base_version}"),
        1 => format!("in version {base_version} after edit 1"),
        _ => format!("in version {base_version} after edits 1-{index}"),
    }
}

/// `html` with `edit.old_text`, found at `start`, replaced by `edit.new_text`.
fn replace_at(html: &str, start: usize, edit: &VisualEdit) -> String {
    let end = start + edit.old_text.len();
    let mut replaced =
        String::with_capacity(html.len() - edit.old_text.len() + edit.new_text.len());
    replaced.push_str(&html[..start]);
    replaced.push_str(&edit.new_text);
    replaced.push_str(&html[end..]);
    replaced
}

/// Where `needle` (not empty) occurs in `haystack`. Overlapping occurrences
/// count, so `aa` is not unique in `aaa`; the reported count is the
/// non-overlapping one, which a linear scan finds.
fn occurrence(haystack: &str, needle: &str) -> Occurrence {
    let Some(first) = haystack.find(needle) else {
        return Occurrence::Missing;
    };
    let step = needle.chars().next().map_or(1, char::len_utf8);
    if haystack[first + step..].contains(needle) {
        Occurrence::Many(haystack.matches(needle).count().max(2))
    } else {
        Occurrence::Once(first)
    }
}

#[cfg(test)]
mod tests {
    use super::super::limits::MAX_HTML_BYTES;
    use super::*;

    const HTML: &str = "<h1>Builds</h1><p class=\"note\">p50 1.2s</p><p class=\"note\">p90 3s</p>";

    fn base(html: &str) -> BaseVersion<'_> {
        BaseVersion {
            version: 2,
            title: "Build times",
            html,
        }
    }

    fn edit(old_text: &str, new_text: &str) -> VisualEdit {
        VisualEdit {
            old_text: old_text.into(),
            new_text: new_text.into(),
        }
    }

    #[test]
    fn edits_apply_in_order_each_to_the_document_the_previous_left() {
        let edited = edit_visual(
            base(HTML),
            &[
                edit("<h1>Builds</h1>", "<h1>CI builds</h1>"),
                // Only exists once the first edit ran.
                edit("CI builds", "CI build times"),
                edit("p90 3s", "p90 2.8s"),
            ],
            None,
        )
        .unwrap();
        assert_eq!(
            edited.html,
            "<h1>CI build times</h1><p class=\"note\">p50 1.2s</p><p class=\"note\">p90 2.8s</p>"
        );
        assert_eq!(edited.title, "Build times");
    }

    #[test]
    fn an_empty_new_text_deletes_and_a_title_renames() {
        let edited = edit_visual(
            base(HTML),
            &[edit("<p class=\"note\">p90 3s</p>", "")],
            Some("  Median build "),
        )
        .unwrap();
        assert_eq!(edited.html, "<h1>Builds</h1><p class=\"note\">p50 1.2s</p>");
        assert_eq!(edited.title, "Median build");
    }

    #[test]
    fn a_text_that_occurs_several_times_is_refused_with_its_count() {
        let error = edit_visual(
            base(HTML),
            &[
                edit("Builds", "CI"),
                edit("class=\"note\"", "class=\"muted\""),
            ],
            None,
        )
        .unwrap_err();
        assert_eq!(
            error,
            "edit 2: old_text occurs 2 times in version 2 after edit 1; include more surrounding \
             text so it occurs exactly once. Nothing was saved; version 2 is unchanged."
        );
    }

    #[test]
    fn overlapping_occurrences_are_not_unique() {
        let error = edit_visual(base("<b>aaa</b>"), &[edit("aa", "a")], None).unwrap_err();
        assert!(
            error.starts_with("edit 1: old_text occurs 2 times"),
            "{error}"
        );
        assert_eq!(occurrence("ééé", "éé"), Occurrence::Many(2));
        assert_eq!(occurrence("xéy", "é"), Occurrence::Once(1));
    }

    #[test]
    fn a_missing_text_names_the_edit_and_the_document_it_was_matched_against() {
        let error = edit_visual(base(HTML), &[edit("<h2>", "<h3>")], None).unwrap_err();
        assert_eq!(
            error,
            "edit 1: old_text not found in version 2; copy it exactly, whitespace included \
             (project_visual_read returns the HTML). Nothing was saved; version 2 is unchanged."
        );
        let third = edit_visual(
            base(HTML),
            &[
                edit("p50", "median"),
                edit("p90", "tail"),
                edit("p50 1.2s", "x"),
            ],
            None,
        )
        .unwrap_err();
        assert!(
            third.starts_with("edit 3: old_text not found in version 2 after edits 1-2;"),
            "{third}"
        );
    }

    #[test]
    fn edits_that_change_nothing_are_refused_unless_the_title_changes() {
        let error = edit_visual(base(HTML), &[edit("Builds", "Builds")], None).unwrap_err();
        assert_eq!(
            error,
            "the edits leave the HTML and title of version 2 unchanged. Nothing was saved; \
             version 2 is unchanged."
        );
        let same_title = edit_visual(base(HTML), &[edit("Builds", "Builds")], Some("Build times"));
        assert!(same_title.is_err());
        let renamed = edit_visual(base(HTML), &[edit("Builds", "Builds")], Some("Builds")).unwrap();
        assert_eq!(
            (renamed.html.as_str(), renamed.title.as_str()),
            (HTML, "Builds")
        );
    }

    #[test]
    fn the_result_must_fit_the_size_cap() {
        let html = format!("<p>{}</p>", "x".repeat(MAX_HTML_BYTES - 10));
        let error = edit_visual(base(&html), &[edit("<p>", "<p>more ")], None).unwrap_err();
        assert!(error.contains("the limit is 524288"), "{error}");
        assert!(
            error.ends_with("Nothing was saved; version 2 is unchanged."),
            "{error}"
        );
        // A later edit can bring an intermediate document back under the cap.
        let fits = edit_visual(
            base(&html),
            &[edit("<p>", "<p>more "), edit("more ", "")],
            Some("Renamed"),
        );
        assert!(fits.is_ok());
    }

    #[test]
    fn an_edit_may_not_empty_the_document() {
        let error = edit_visual(base(HTML), &[edit(HTML, "  ")], None).unwrap_err();
        assert!(
            error.contains("after the edits, `html` must not be empty"),
            "{error}"
        );
        assert!(
            error.ends_with("Nothing was saved; version 2 is unchanged."),
            "{error}"
        );
    }

    #[test]
    fn malformed_calls_are_refused_before_any_edit() {
        let empty = edit_visual(base(HTML), &[], None).unwrap_err();
        assert!(empty.contains("send 1 to 64"), "{empty}");
        assert!(empty.ends_with("version 2 is unchanged."), "{empty}");
        let blank = edit_visual(base(HTML), &[edit("Builds", "x"), edit("", "y")], None);
        assert!(blank.unwrap_err().starts_with("edit 2: old_text is empty"));
        let title = edit_visual(base(HTML), &[edit("Builds", "x")], Some(" ")).unwrap_err();
        assert!(title.starts_with("`title` must not be empty"), "{title}");
    }
}
