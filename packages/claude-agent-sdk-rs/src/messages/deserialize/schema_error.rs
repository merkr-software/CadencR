//! A schema error's text with the payload's values masked. Serde quotes the
//! value it could not use (`invalid type: string "…"`, `invalid value:
//! integer `5``, `unknown variant `x``), and a string there can be the user's
//! prompt or the agent's reply: the text is logged and shown. Masked: every
//! double-quoted string, and the backticked value serde names by its kind
//! (boolean, integer, floating point, character, variant). Kept: the kind of
//! mismatch, what was expected (`expected one of `a`, `b``) and the names of
//! fields (`missing field `x``, `unknown field `x``).
//!
//! A local copy of the service's `shared::cli_stderr::mask_config_values`:
//! this crate cannot depend on the service.

const MASK: &str = "•••";

/// Words serde puts before a backticked value it refuses.
const BACKTICKED_VALUE_KINDS: [&str; 5] = ["boolean", "integer", "point", "character", "variant"];

/// `error`'s message with the values it quotes masked.
pub(super) fn describe(error: &serde_json::Error) -> String {
    mask_values(&error.to_string())
}

fn mask_values(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(start) = rest.find(['"', '`']) {
        let (before, from_quote) = rest.split_at(start);
        out.push_str(before);
        let quote = if from_quote.starts_with('"') {
            '"'
        } else {
            '`'
        };
        let body = &from_quote[1..];
        let masks = quote == '"'
            || before
                .split_whitespace()
                .next_back()
                .is_some_and(|word| BACKTICKED_VALUE_KINDS.contains(&word));
        out.push(quote);
        match closing_quote(body, quote) {
            Some(end) => {
                out.push_str(if masks { MASK } else { &body[..end] });
                out.push(quote);
                rest = &body[end + 1..];
            }
            // Never closed: the rest may be the value.
            None => {
                out.push_str(if masks { MASK } else { body });
                rest = "";
            }
        }
    }
    out.push_str(rest);
    out
}

/// Where `body` closes: the first `quote` no backslash escapes. Serde writes
/// a string with `{:?}`, so a `"` inside it is escaped.
fn closing_quote(body: &str, quote: char) -> Option<usize> {
    let mut escaped = false;
    for (index, character) in body.char_indices() {
        if escaped {
            escaped = false;
        } else if character == '\\' && quote == '"' {
            escaped = true;
        } else if character == quote {
            return Some(index);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use serde::Deserialize;

    use super::*;

    #[test]
    fn a_payload_string_is_masked_and_the_mismatch_kept() {
        let error =
            serde_json::from_value::<bool>(serde_json::json!("my secret prompt")).unwrap_err();
        assert_eq!(
            describe(&error),
            "invalid type: string \"•••\", expected a boolean"
        );
    }

    #[test]
    fn an_unknown_variant_masks_what_was_received_and_keeps_what_was_expected() {
        #[derive(Debug, Deserialize)]
        #[serde(rename_all = "snake_case")]
        enum Kind {
            Text,
            Image,
        }
        let error =
            serde_json::from_value::<Kind>(serde_json::json!("my secret prompt")).unwrap_err();
        assert_eq!(
            describe(&error),
            "unknown variant `•••`, expected `text` or `image`"
        );
    }

    #[test]
    fn numbers_and_booleans_are_masked_field_names_kept() {
        let error = serde_json::from_value::<u8>(serde_json::json!(-7)).unwrap_err();
        assert_eq!(
            describe(&error),
            "invalid value: integer `•••`, expected u8"
        );
        assert_eq!(
            mask_values("invalid type: boolean `true`, expected a string"),
            "invalid type: boolean `•••`, expected a string"
        );
        assert_eq!(
            mask_values("missing field `subtype`"),
            "missing field `subtype`"
        );
    }

    #[test]
    fn escaped_and_unclosed_quotes_are_masked_whole() {
        assert_eq!(
            mask_values(r#"invalid value: string "a \"quoted\" \\ word", expected x; string "b""#),
            "invalid value: string \"•••\", expected x; string \"•••\""
        );
        assert_eq!(
            mask_values("cut: string \"never closed"),
            "cut: string \"•••"
        );
    }
}
