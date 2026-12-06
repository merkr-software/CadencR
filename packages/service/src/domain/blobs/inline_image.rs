//! Recognizes content blocks that carry image bytes inline.

use serde_json::{Map, Value};

use super::extract::BLOB_REF_SCHEME;

/// Whether `block` carries image bytes inline, rather than text or a
/// reference to the blob store:
/// - Anthropic / Claude Code: `{"type":"image","source":{"type":"base64","data":"…"}}`
/// - MCP: `{"type":"image","data":"…","mimeType":"image/png"}`
/// - Codex `view_image`: `{"type":"input_image","image_url":"data:image/…"}`
///
/// A payload already off-loaded (`cadencr-blob://…`) is not inline.
pub fn is_inline_image_block(block: &Map<String, Value>) -> bool {
    match block.get("type").and_then(Value::as_str) {
        Some("image") => {
            let source = block.get("source");
            let base64_source = source
                .and_then(|source| source.get("type"))
                .and_then(Value::as_str)
                == Some("base64");
            is_inline_payload(block.get("data"))
                || (base64_source
                    && is_inline_payload(source.and_then(|source| source.get("data"))))
        }
        Some("input_image") => block
            .get("image_url")
            .and_then(Value::as_str)
            .is_some_and(|url| url.starts_with("data:")),
        _ => false,
    }
}

fn is_inline_payload(data: Option<&Value>) -> bool {
    data.and_then(Value::as_str)
        .is_some_and(|data| !data.starts_with(BLOB_REF_SCHEME))
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn inline(block: Value) -> bool {
        is_inline_image_block(block.as_object().unwrap())
    }

    #[test]
    fn recognizes_every_inline_image_shape() {
        assert!(inline(json!({ "type": "image",
            "source": { "type": "base64", "media_type": "image/png", "data": "iVBOR" } })));
        assert!(inline(
            json!({ "type": "image", "data": "iVBOR", "mimeType": "image/png" })
        ));
        assert!(inline(
            json!({ "type": "input_image", "image_url": "data:image/png;base64,iVBOR" })
        ));
    }

    #[test]
    fn references_links_and_text_are_not_inline_images() {
        let blob = format!("{BLOB_REF_SCHEME}{}", "a".repeat(64));
        assert!(!inline(
            json!({ "type": "image", "source": { "type": "base64", "data": blob } })
        ));
        assert!(!inline(
            json!({ "type": "image", "data": blob, "mimeType": "image/png" })
        ));
        assert!(!inline(
            json!({ "type": "input_image", "image_url": "https://example.com/a.png" })
        ));
        assert!(!inline(
            json!({ "type": "image", "source": { "type": "url", "url": "https://x" } })
        ));
        assert!(!inline(
            json!({ "type": "text", "text": "data:image/png;base64,iVBOR" })
        ));
    }
}
