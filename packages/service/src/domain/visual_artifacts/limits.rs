//! What a visual may hold, checked where the agent's call arrives (the MCP
//! tool, before any round trip) and again where it is stored (the service).

use super::model::VisualEdit;

/// Largest HTML document a version may hold, in bytes.
pub(crate) const MAX_HTML_BYTES: usize = 512 * 1024;
/// Longest title, in characters, after trimming.
pub(crate) const MAX_TITLE_CHARS: usize = 120;
/// Most replacements one `project_visual_edit` call may carry.
pub(crate) const MAX_EDITS: usize = 64;

/// `title` trimmed, or why it cannot name a visual.
pub(crate) fn normalize_title(title: &str) -> Result<String, String> {
    let title = title.trim();
    if title.is_empty() {
        return Err("`title` must not be empty".to_string());
    }
    let chars = title.chars().count();
    if chars > MAX_TITLE_CHARS {
        return Err(format!(
            "`title` is {chars} characters long; the limit is {MAX_TITLE_CHARS}"
        ));
    }
    Ok(title.to_string())
}

/// Why `html` cannot be a visual's document, if it cannot.
pub(crate) fn check_html(html: &str) -> Result<(), String> {
    if html.trim().is_empty() {
        return Err("`html` must not be empty".to_string());
    }
    if html.len() > MAX_HTML_BYTES {
        return Err(format!(
            "`html` is {} bytes; the limit is {MAX_HTML_BYTES}",
            html.len()
        ));
    }
    Ok(())
}

/// Why `edits` cannot be applied, judged on their shape alone: how many there
/// are and whether each says what to replace.
pub(crate) fn check_edits(edits: &[VisualEdit]) -> Result<(), String> {
    if edits.is_empty() || edits.len() > MAX_EDITS {
        return Err(format!(
            "`edits` holds {} replacements; send 1 to {MAX_EDITS}",
            edits.len()
        ));
    }
    match edits.iter().position(|edit| edit.old_text.is_empty()) {
        Some(index) => Err(format!(
            "edit {}: old_text is empty; copy the exact text to replace from the visual's HTML",
            index + 1
        )),
        None => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn edit(old_text: &str) -> VisualEdit {
        VisualEdit {
            old_text: old_text.into(),
            new_text: String::new(),
        }
    }

    #[test]
    fn a_title_is_trimmed_and_bounded_in_characters() {
        assert_eq!(normalize_title("  Build times ").unwrap(), "Build times");
        assert!(normalize_title("   ")
            .unwrap_err()
            .contains("must not be empty"));
        assert!(normalize_title(&"é".repeat(MAX_TITLE_CHARS)).is_ok());
        let long = normalize_title(&"é".repeat(MAX_TITLE_CHARS + 1)).unwrap_err();
        assert!(long.contains("121 characters"), "{long}");
    }

    #[test]
    fn html_must_hold_something_and_fit_the_cap() {
        assert!(check_html("<div>ok</div>").is_ok());
        assert!(check_html(" \n").unwrap_err().contains("must not be empty"));
        assert!(check_html(&"x".repeat(MAX_HTML_BYTES)).is_ok());
        let error = check_html(&"x".repeat(MAX_HTML_BYTES + 1)).unwrap_err();
        assert!(error.contains("the limit is 524288"), "{error}");
    }

    #[test]
    fn edits_need_one_to_sixty_four_replacements_that_name_their_text() {
        assert!(check_edits(&[edit("a")]).is_ok());
        assert!(check_edits(&vec![edit("a"); MAX_EDITS]).is_ok());
        assert!(check_edits(&[]).unwrap_err().contains("send 1 to 64"));
        assert!(check_edits(&vec![edit("a"); MAX_EDITS + 1])
            .unwrap_err()
            .contains("65 replacements"));
        let error = check_edits(&[edit("a"), edit("")]).unwrap_err();
        assert!(error.starts_with("edit 2: old_text is empty"), "{error}");
    }
}
