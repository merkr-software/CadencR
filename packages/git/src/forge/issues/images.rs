//! The images of an issue's description and comments, fetched as a pull
//! request's are.
//!
//! A page may have no network of its own, so it gets the images people put in
//! the issue and nothing else: an address it made up would carry what it reads
//! out of Cadencr. What is fetched is one spelling of the address, not the
//! page's, for the same reason.

use super::super::image_routes::fetch_content_image;
use super::super::provider::ForgeContext;
use super::{github, IssuesError};
use crate::host::GitHost;

/// A signed attachment address takes about 1,000.
const MAX_SOURCE_CHARS: usize = 2_048;
/// The default branch: an issue belongs to no commit.
const DEFAULT_BRANCH: &str = "HEAD";

/// The bytes and MIME type of the image `source` of issue `number`, `source`
/// being what its description or a comment says: absolute, or relative to the
/// repository.
pub async fn image(
    ctx: &ForgeContext,
    number: u64,
    source: &str,
) -> Result<(Vec<u8>, String), IssuesError> {
    let issue = github::detail(ctx, number).await?;
    let written = match written_in(&issue.body_markdown, source) {
        Some(written) => written,
        None => super::comments(ctx, number)
            .await?
            .comments
            .iter()
            .find_map(|comment| written_in(&comment.body_markdown, source))
            .ok_or(IssuesError::ImageNotFound)?,
    };
    fetch_content_image(ctx, GitHost::GitHub, Some(DEFAULT_BRANCH), &written)
        .await
        .map_err(IssuesError::Host)
}

/// `source` as [`encoded`] spells it, when `body` holds it as a whole address.
pub(in crate::forge) fn written_in(body: &str, source: &str) -> Option<String> {
    let source = source.trim();
    if source.is_empty() || source.len() > MAX_SOURCE_CHARS {
        return None;
    }
    let wanted = encoded(source);
    let body = body.replace("&amp;", "&");
    // Each character of the body, and where its spelling starts.
    let mut spelled = String::with_capacity(body.len());
    let mut characters = Vec::with_capacity(body.len());
    for (at, character) in body.char_indices() {
        characters.push((spelled.len(), character));
        spelled.push_str(&encoded_at(&body, at, character));
    }
    let closes = |end: usize| match characters.binary_search_by_key(&end, |(start, _)| *start) {
        Ok(index) => closes_address(characters[index].1),
        Err(_) => end == spelled.len(),
    };
    let mut before = None;
    for &(start, character) in &characters {
        if before.is_none_or(opens_address)
            && spelled[start..].starts_with(&wanted)
            && closes(start + wanted.len())
        {
            return Some(wanted);
        }
        before = Some(character);
    }
    None
}

fn opens_address(character: char) -> bool {
    character.is_whitespace() || matches!(character, '(' | '<' | '"' | '\'' | '=' | ':')
}

fn closes_address(character: char) -> bool {
    character.is_whitespace() || matches!(character, ')' | '>' | '"' | '\'')
}

/// The spelling Markdown readers give an address: what they leave as it is, and
/// what they percent-encode. Encoding twice changes nothing.
fn encoded(source: &str) -> String {
    source
        .char_indices()
        .map(|(at, character)| encoded_at(source, at, character))
        .collect()
}

fn encoded_at(text: &str, at: usize, character: char) -> String {
    let kept = match character {
        '%' => text
            .as_bytes()
            .get(at + 1..at + 3)
            .is_some_and(|digits| digits.iter().all(u8::is_ascii_hexdigit)),
        '"' | '<' | '>' | '[' | '\\' | ']' | '^' | '`' | '{' | '|' | '}' => false,
        _ => character.is_ascii_graphic(),
    };
    if kept {
        return character.to_string();
    }
    let mut buffer = [0; 4];
    character
        .encode_utf8(&mut buffer)
        .bytes()
        .map(|byte| format!("%{byte:02X}"))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const SHOT: &str = "https://github.com/user-attachments/assets/1f-2";

    #[test]
    fn an_image_is_found_however_the_issue_writes_it() {
        for body in [
            format!("![shot]({SHOT})"),
            format!("![shot]({SHOT} \"title\")"),
            format!("text <img width=\"10\" src=\"{SHOT}\" />"),
            format!("<img src='{SHOT}'>"),
            format!("<img src={SHOT}>"),
            format!("[![shot]({SHOT})](https://example.com)"),
            format!("![shot][1]\n\n[1]: {SHOT}"),
            SHOT.to_string(),
        ] {
            assert_eq!(written_in(&body, SHOT).as_deref(), Some(SHOT), "{body}");
        }
    }

    #[test]
    fn a_page_cannot_ask_for_an_address_the_issue_does_not_hold() {
        let body = format!("![shot]({SHOT}) and https://evil.test/collect?q=a");
        for source in [
            "https://evil.test/collect?q=secret",
            "https://evil.test/collect?q=",
            "https://evil.test/collect",
            "evil.test/collect?q=a",
            "https://github.com/user-attachments/assets/1f-2?leak",
            "",
            "   ",
        ] {
            assert_eq!(written_in(&body, source), None, "{source}");
        }
        assert_eq!(
            written_in(&"a".repeat(5_000), &"a".repeat(MAX_SOURCE_CHARS + 1)),
            None
        );
    }

    /// Each choice of spelling would be a bit sent out.
    #[test]
    fn what_is_fetched_does_not_depend_on_how_the_page_spells_it() {
        let body = "![a](<docs/écran d'accueil|1.png>) ![b](https://a.test/x?a=1&amp;b=%41)";
        for source in [
            "docs/écran d'accueil|1.png",
            "docs/%C3%A9cran%20d'accueil%7C1.png",
        ] {
            assert_eq!(
                written_in(body, source).as_deref(),
                Some("docs/%C3%A9cran%20d'accueil%7C1.png")
            );
        }
        assert_eq!(
            written_in(body, "https://a.test/x?a=1&b=%41").as_deref(),
            Some("https://a.test/x?a=1&b=%41")
        );
        for respelled in ["https://a.test/x?a=1&b=A", "https://A.test/x?a=1&b=%41"] {
            assert_eq!(written_in(body, respelled), None, "{respelled}");
        }
    }

    #[test]
    fn a_crafted_description_stays_quick() {
        let started = std::time::Instant::now();
        let hostile = "(".repeat(65_536);
        let source = format!("{}x", "(".repeat(MAX_SOURCE_CHARS - 1));
        assert_eq!(written_in(&hostile, &source), None);
        assert!(started.elapsed().as_secs() < 5, "{:?}", started.elapsed());
    }
}
