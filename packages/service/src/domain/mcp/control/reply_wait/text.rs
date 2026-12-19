//! The body of a reply: every top-level text the responder wrote for the
//! request, oldest first. Its last text alone is not always the answer: a
//! report can be followed by a short line from a background wake-up, or a
//! deferred answer by the text of the turn that settled it.

use crate::domain::mcp::message_queries::RecentText;

/// The most a reply's texts take, in bytes: about 8k tokens in the
/// requester's context. Half of what one turn end may take on its way to
/// another machine (`mesh_follow::reply_page`), so the JSON escapes of a
/// typical body still fit and the body travels whole.
pub(crate) const REPLY_TEXT_BYTES: usize = 32 * 1024;

const SEPARATOR: &str = "\n\n---\n\n";

/// Room kept for the marker a cut body starts with.
const MARKER_ROOM: usize = 100;

/// What a cut body starts with: how much of its start is left out.
pub(crate) fn omitted_marker(omitted: usize) -> String {
    format!("… ({omitted} earlier characters omitted; read the session for the full text)\n\n")
}

/// The `texts` joined in order, `None` when none has content. A body over
/// [`REPLY_TEXT_BYTES`] keeps its end, where the latest word is, after a
/// marker saying how many characters it left out. Only the newest texts
/// need their content (see `recent_assistant_texts`); the rest are counted.
pub(super) fn reply_body<'a>(
    texts: impl DoubleEndedIterator<Item = &'a RecentText>,
) -> Option<String> {
    let texts: Vec<&RecentText> = texts
        .filter(|text| text.content.as_deref().is_none_or(|c| !c.trim().is_empty()))
        .collect();
    let read: Option<Vec<&str>> = texts.iter().map(|text| text.content.as_deref()).collect();
    match read {
        _ if texts.is_empty() => None,
        Some(read) if joined_len(&read) <= REPLY_TEXT_BYTES => Some(read.join(SEPARATOR)),
        _ => Some(keep_end(&texts)),
    }
}

fn joined_len(texts: &[&str]) -> usize {
    texts.iter().map(|text| text.len()).sum::<usize>() + SEPARATOR.len() * (texts.len() - 1)
}

/// The newest texts that fit, the oldest of them cut at a character
/// boundary, after the marker.
fn keep_end(texts: &[&RecentText]) -> String {
    let chars = |text: &RecentText| usize::try_from(text.chars).unwrap_or(0);
    let total =
        texts.iter().map(|text| chars(text)).sum::<usize>() + SEPARATOR.len() * (texts.len() - 1);
    let mut room = REPLY_TEXT_BYTES - MARKER_ROOM;
    let mut kept = Vec::new();
    for content in texts.iter().rev().map(|text| text.content.as_deref()) {
        let separator = if kept.is_empty() { 0 } else { SEPARATOR.len() };
        let Some(content) = content.filter(|_| room > separator) else {
            break;
        };
        let fits = content.len().min(room - separator);
        kept.push(&content[content.ceil_char_boundary(content.len() - fits)..]);
        room -= fits + separator;
    }
    kept.reverse();
    let body = kept.join(SEPARATOR);
    let omitted = total.saturating_sub(body.chars().count());
    omitted_marker(omitted) + &body
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(texts: &[&str]) -> Vec<RecentText> {
        (0..)
            .zip(texts)
            .map(|(id, text)| RecentText {
                id,
                chars: text.chars().count() as i64,
                content: Some((*text).into()),
            })
            .collect()
    }

    #[test]
    fn every_text_comes_in_order_separated_by_a_rule() {
        let body = reply_body(read(&["Full report", "  ", "Nothing new, waiting"]).iter());
        assert_eq!(body.unwrap(), "Full report\n\n---\n\nNothing new, waiting");
        assert_eq!(reply_body(read(&["only"]).iter()).unwrap(), "only");
        assert_eq!(reply_body(read(&["", " \n"]).iter()), None);
    }

    #[test]
    fn a_body_too_long_keeps_its_end_and_says_how_much_it_left_out() {
        let first = "é".repeat(REPLY_TEXT_BYTES);
        let body = reply_body(read(&[&first, "LATEST"]).iter()).unwrap();
        assert!(body.len() <= REPLY_TEXT_BYTES, "{}", body.len());
        assert!(body.ends_with("é\n\n---\n\nLATEST"));
        let kept = body.split_once(")\n\n").unwrap().1.chars().count();
        let omitted = REPLY_TEXT_BYTES + SEPARATOR.len() + "LATEST".len() - kept;
        assert!(
            body.starts_with(&format!(
                "… ({omitted} earlier characters omitted; read the session for the full text)\n\n"
            )),
            "{}",
            &body[..120]
        );
    }

    #[test]
    fn texts_left_unread_count_among_the_characters_left_out() {
        let mut texts = read(&["x".repeat(REPLY_TEXT_BYTES).as_str(), "LATEST"]);
        texts.insert(
            0,
            RecentText {
                id: -1,
                chars: 1000,
                content: None,
            },
        );
        let body = reply_body(texts.iter()).unwrap();
        let kept = body.split_once(")\n\n").unwrap().1.chars().count();
        let total = 1000 + REPLY_TEXT_BYTES + "LATEST".len() + 2 * SEPARATOR.len();
        assert!(body.starts_with(&format!("… ({} earlier", total - kept)));
        assert!(body.ends_with("x\n\n---\n\nLATEST"));
    }
}
