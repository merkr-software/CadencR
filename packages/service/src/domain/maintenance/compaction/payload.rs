//! The tool-output rewrite applied by archived-conversation cleanup.
//!
//! Two things are removed from a tool's output, whatever the tool:
//!
//! - **Inline images.** A base64 image block becomes a text block holding
//!   [`IMAGE_PLACEHOLDER`], and a `data:image/…;base64,…` URL inside any string
//!   becomes that same placeholder. Images are 53 % of all tool output bytes on
//!   a real installation, in only 2 % of the rows.
//! - **Oversized text.** A string longer than [`TEXT_LIMIT`] keeps its first
//!   [`KEEP_HEAD`] and last [`KEEP_TAIL`] bytes around a marker that says how
//!   many bytes were removed. On that same installation 89 % of tool outputs are
//!   under the limit and stay byte-for-byte; the 11 % above it hold most of the
//!   remaining bytes.
//!
//! [`Keep`] spares a file-change result's diff, or every text of a sub-agent
//! report, from shortening.
//!
//! JSON payloads are rewritten leaf by leaf, so the structure every renderer
//! parses (content-block arrays, Codex command envelopes, MCP results) is kept
//! and stays valid JSON. Anything else is treated as one text.
//!
//! The rewrite is idempotent: a shortened text is under the limit and a
//! placeholder is not an image, so a second pass finds nothing to remove.

use serde_json::Value;

use crate::domain::blobs::inline_image::is_inline_image_block;

/// What an inline image becomes. Renderers show it as ordinary text.
pub(crate) const IMAGE_PLACEHOLDER: &str = "[image removed by storage cleanup]";
/// Texts longer than this many bytes are shortened.
pub(crate) const TEXT_LIMIT: usize = 16 * 1024;
/// Bytes kept from the start of a shortened text: what the tool was doing.
const KEEP_HEAD: usize = 8 * 1024;
/// Bytes kept from the end of a shortened text: how it ended (errors, totals).
const KEEP_TAIL: usize = 2 * 1024;
/// How far a cut may move to land on a line break instead of mid-line.
const LINE_SNAP: usize = 1024;
/// Shortest base64 run treated as an image payload, so prose that merely
/// mentions `data:image/png;base64,` is left alone.
const MIN_INLINE_IMAGE_BASE64: usize = 64;

/// Top-level fields of a file-change result that carry its diff.
const DIFF_FIELDS: [&str; 3] = ["patch_text", "patch", "changes"];

/// What a rewrite keeps whole besides the output's structure.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Keep {
    /// Nothing: images go and oversized texts are shortened.
    Nothing,
    /// A file-change result's diff. When its tool call carries no
    /// `patch_text` of its own, the transcript draws the diff from the result
    /// (`merge_tool_result_patch`), and a shortened patch would render as a
    /// silently incomplete diff rather than as an explicit gap.
    Diff,
    /// Every text; only images go. A sub-agent carrier's result is the report
    /// the desktop shows as what the sub-agent wrote.
    Text,
}

/// Rewrite one tool output. `None` when it holds nothing to remove.
pub(crate) fn strip_output(content: &str, keep: Keep) -> Option<String> {
    let shorten = keep != Keep::Text;
    match serde_json::from_str::<Value>(content) {
        Ok(Value::Object(mut map)) if keep == Keep::Diff => {
            let changed = map
                .iter_mut()
                .filter(|(key, _)| !DIFF_FIELDS.contains(&key.as_str()))
                .fold(false, |changed, (_, item)| {
                    strip_value(item, shorten) | changed
                });
            changed.then(|| Value::Object(map).to_string())
        }
        Ok(mut value) => strip_value(&mut value, shorten).then(|| value.to_string()),
        Err(_) => strip_text(content, shorten),
    }
}

fn strip_value(value: &mut Value, shorten: bool) -> bool {
    if let Value::Object(map) = value {
        if is_inline_image_block(map) {
            *value = serde_json::json!({ "type": "text", "text": IMAGE_PLACEHOLDER });
            return true;
        }
    }
    match value {
        Value::String(text) => match strip_text(text, shorten) {
            Some(stripped) => {
                *text = stripped;
                true
            }
            None => false,
        },
        Value::Array(items) => items
            .iter_mut()
            .fold(false, |changed, item| strip_value(item, shorten) | changed),
        Value::Object(map) => map
            .values_mut()
            .fold(false, |changed, item| strip_value(item, shorten) | changed),
        _ => false,
    }
}

/// `text` without its inline images and, when `shorten`, cut to the limit.
/// `None` when nothing changed, without copying it.
fn strip_text(text: &str, shorten: bool) -> Option<String> {
    let without_images = replace_inline_images(text);
    let current = without_images.as_deref().unwrap_or(text);
    if !shorten || current.len() <= TEXT_LIMIT {
        return without_images;
    }
    Some(head_and_tail(current))
}

/// Replace every `data:image/<type>;base64,<payload>` with the placeholder.
fn replace_inline_images(text: &str) -> Option<String> {
    const PREFIX: &str = "data:image/";
    const MARKER: &str = ";base64,";
    let mut out = String::new();
    let mut copied = 0;
    let mut search = 0;
    while let Some(found) = text[search..].find(PREFIX) {
        let start = search + found;
        let after_prefix = start + PREFIX.len();
        search = after_prefix;
        let Some(subtype_len) = text[after_prefix..]
            .bytes()
            .take(64)
            .position(|byte| !(byte.is_ascii_alphanumeric() || b".+-".contains(&byte)))
        else {
            continue;
        };
        let payload_start = after_prefix + subtype_len + MARKER.len();
        if !text[after_prefix + subtype_len..].starts_with(MARKER) {
            continue;
        }
        let payload_len = text[payload_start..]
            .bytes()
            .take_while(|byte| byte.is_ascii_alphanumeric() || b"+/=".contains(byte))
            .count();
        if payload_len < MIN_INLINE_IMAGE_BASE64 {
            continue;
        }
        out.push_str(&text[copied..start]);
        out.push_str(IMAGE_PLACEHOLDER);
        copied = payload_start + payload_len;
        search = copied;
    }
    if copied == 0 {
        return None;
    }
    out.push_str(&text[copied..]);
    Some(out)
}

/// Keep the head and the tail, snapped to line breaks when one is close, with
/// an explicit marker of what was removed in between.
fn head_and_tail(text: &str) -> String {
    let mut head_end = text.floor_char_boundary(KEEP_HEAD);
    let snap_start = text.ceil_char_boundary(head_end - LINE_SNAP);
    if let Some(newline) = text[snap_start..head_end].rfind('\n') {
        head_end = snap_start + newline + 1;
    }
    let mut tail_start = text.ceil_char_boundary(text.len() - KEEP_TAIL);
    let snap_end = text.ceil_char_boundary((tail_start + LINE_SNAP).min(text.len()));
    if let Some(newline) = text[tail_start..snap_end].find('\n') {
        tail_start += newline + 1;
    }
    let head = &text[..head_end];
    let line_break = if head.ends_with('\n') { "" } else { "\n" };
    let removed = tail_start - head_end;
    format!(
        "{head}{line_break}[... {removed} bytes removed by storage cleanup ...]\n{}",
        &text[tail_start..]
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn base64_payload() -> String {
        "iVBORw0KGgoAAAANSUhEUgAA".repeat(2_000)
    }

    fn numbered_lines(count: usize) -> String {
        (1..=count)
            .map(|line| format!("{line:>6}\tsome source line of a file being read"))
            .collect::<Vec<_>>()
            .join("\n")
    }

    #[test]
    fn a_claude_screenshot_keeps_its_text_and_loses_its_image() {
        let content = json!([
            { "type": "text", "text": "Took a screenshot of the current page's viewport." },
            { "type": "image", "source": {
                "type": "base64", "media_type": "image/png", "data": base64_payload() } },
        ])
        .to_string();

        let stripped: Value =
            serde_json::from_str(&strip_output(&content, Keep::Nothing).unwrap()).unwrap();

        assert_eq!(
            stripped,
            json!([
                { "type": "text", "text": "Took a screenshot of the current page's viewport." },
                { "type": "text", "text": IMAGE_PLACEHOLDER },
            ])
        );
    }

    #[test]
    fn mcp_and_codex_image_blocks_become_text_blocks() {
        for block in [
            json!({ "type": "image", "data": base64_payload(), "mimeType": "image/png" }),
            json!({ "type": "input_image", "detail": "high",
                    "image_url": format!("data:image/png;base64,{}", base64_payload()) }),
        ] {
            let content = json!([block]).to_string();
            let stripped: Value =
                serde_json::from_str(&strip_output(&content, Keep::Nothing).unwrap()).unwrap();
            assert_eq!(
                stripped,
                json!([{ "type": "text", "text": IMAGE_PLACEHOLDER }])
            );
        }
    }

    #[test]
    fn a_data_url_in_metadata_becomes_the_placeholder() {
        let content = json!({
            "content": [{ "type": "text", "text": "Browser tab: 1, Title: Home" }],
            "structuredContent": null,
            "_meta": { "codex/toolSurface": { "screenshot": {
                "pageUrl": "https://example.com",
                "url": format!("data:image/jpeg;base64,{}", base64_payload()),
            } } },
        })
        .to_string();

        let stripped: Value =
            serde_json::from_str(&strip_output(&content, Keep::Nothing).unwrap()).unwrap();

        assert_eq!(
            stripped["_meta"]["codex/toolSurface"]["screenshot"]["url"],
            IMAGE_PLACEHOLDER
        );
        assert_eq!(
            stripped["content"][0]["text"],
            "Browser tab: 1, Title: Home"
        );
    }

    #[test]
    fn an_inline_data_url_inside_text_is_replaced_in_place() {
        let content = format!(
            "before ![shot](data:image/png;base64,{}) after",
            base64_payload()
        );
        assert_eq!(
            strip_output(&content, Keep::Nothing).unwrap(),
            format!("before ![shot]({IMAGE_PLACEHOLDER}) after")
        );
    }

    #[test]
    fn prose_that_only_mentions_a_data_url_is_untouched() {
        assert!(
            strip_output("use data:image/png;base64,AAAA for a pixel", Keep::Nothing).is_none()
        );
    }

    #[test]
    fn a_long_plain_text_keeps_its_head_and_tail_around_a_marker() {
        let content = numbered_lines(5_000);

        let stripped = strip_output(&content, Keep::Nothing).unwrap();

        assert!(stripped.len() < TEXT_LIMIT);
        assert!(stripped.starts_with("     1\tsome source line"));
        assert!(stripped.ends_with("  5000\tsome source line of a file being read"));
        let marker = stripped
            .lines()
            .find(|line| line.contains("removed by storage cleanup"))
            .expect("an explicit marker");
        let removed: usize = marker
            .trim_start_matches("[... ")
            .split(' ')
            .next()
            .unwrap()
            .parse()
            .unwrap();
        // Both cuts land on line breaks, so the marker is the only added line
        // and every original byte is either kept or counted in it.
        assert_eq!(stripped.len() - marker.len() - 1 + removed, content.len());
        assert!(stripped
            .lines()
            .all(|line| line.contains('\t') || line == marker));
    }

    #[test]
    fn json_string_fields_are_shortened_and_the_envelope_stays_valid() {
        let output = numbered_lines(5_000);
        let content = json!({
            "command": "/bin/zsh -lc 'rg foo'",
            "aggregatedOutput": output,
            "output": output,
            "exitCode": 0,
        })
        .to_string();

        let stripped: Value =
            serde_json::from_str(&strip_output(&content, Keep::Nothing).unwrap()).unwrap();

        assert_eq!(stripped["command"], "/bin/zsh -lc 'rg foo'");
        assert_eq!(stripped["exitCode"], 0);
        for key in ["aggregatedOutput", "output"] {
            let text = stripped[key].as_str().unwrap();
            assert!(text.len() < TEXT_LIMIT, "{key}");
            assert!(text.contains("bytes removed by storage cleanup"), "{key}");
        }
    }

    #[test]
    fn a_diff_the_transcript_draws_from_the_result_is_kept_whole() {
        let patch = numbered_lines(5_000);
        let content = json!({
            "patch_text": patch, "patch": patch,
            "changes": [{ "path": "a.rs", "diff": patch }],
            "status": "completed",
        })
        .to_string();

        assert!(strip_output(&content, Keep::Diff).is_none());
        let shortened: Value =
            serde_json::from_str(&strip_output(&content, Keep::Nothing).unwrap()).unwrap();
        assert!(shortened["patch_text"].as_str().unwrap().len() < TEXT_LIMIT);
    }

    #[test]
    fn keeping_text_still_removes_images() {
        let report = numbered_lines(5_000);
        let content = json!([
            { "type": "text", "text": report },
            { "type": "text", "text": format!("![shot](data:image/png;base64,{})", base64_payload()) },
        ])
        .to_string();

        let stripped: Value =
            serde_json::from_str(&strip_output(&content, Keep::Text).unwrap()).unwrap();

        assert_eq!(stripped[0]["text"], report);
        assert_eq!(stripped[1]["text"], format!("![shot]({IMAGE_PLACEHOLDER})"));
        assert!(strip_output(&report, Keep::Text).is_none());
    }

    #[test]
    fn multibyte_text_is_cut_on_character_boundaries() {
        // 2-, 3- and 4-byte characters put every cut and snap window bound
        // inside a character at some offset.
        for character in ["é", "→", "🦀"] {
            for offset in 0..4 {
                let content = format!("{}{}", "a".repeat(offset), character.repeat(TEXT_LIMIT));
                let stripped = strip_output(&content, Keep::Nothing).unwrap();
                assert!(stripped.len() < TEXT_LIMIT, "{character} {offset}");
                assert!(stripped.ends_with(character), "{character} {offset}");
            }
        }
    }

    #[test]
    fn small_outputs_are_untouched() {
        for content in [
            "ok".to_owned(),
            json!({ "output": "done", "exitCode": 0 }).to_string(),
            json!([{ "type": "text", "text": "short" }]).to_string(),
            "x".repeat(TEXT_LIMIT),
        ] {
            assert!(
                strip_output(&content, Keep::Nothing).is_none(),
                "{content:.40}"
            );
        }
    }

    #[test]
    fn is_idempotent() {
        for content in [
            numbered_lines(5_000),
            json!([
                { "type": "image", "source": { "type": "base64", "data": base64_payload() } },
                { "type": "text", "text": numbered_lines(5_000) },
            ])
            .to_string(),
            format!("data:image/png;base64,{}", base64_payload()),
        ] {
            let once = strip_output(&content, Keep::Nothing).expect("first pass strips");
            assert!(strip_output(&once, Keep::Nothing).is_none(), "{once:.60}");
        }
    }
}
