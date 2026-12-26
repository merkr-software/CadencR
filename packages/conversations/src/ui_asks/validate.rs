//! Limits of an ask and of its answer. The MCP subprocess checks the spec
//! before calling the service so the agent gets the error at once; the
//! service checks it again (and the user's answer).

use serde_json::Value;

use super::model::{UiAskAnswerRequest, UiAskCancelReason, UiAskOutcome, UiAskResult};

/// Largest spec, serialized.
const MAX_SPEC_BYTES: usize = 64 * 1024;
const MAX_TITLE_CHARS: usize = 200;
const MAX_BUTTON_CHARS: usize = 100;
/// Largest widget state sent with an answer, serialized.
const MAX_VALUES_BYTES: usize = 64 * 1024;

/// A spec the desktop can render: a JSON object with a string `root` and an
/// object `elements`, at most 64 KiB serialized.
pub fn validate_spec(spec: &Value) -> Result<(), String> {
    let Some(object) = spec.as_object() else {
        return Err(
            "`spec` must be a JSON object: a cadencr-ui spec with `root` and `elements` \
             (call project_get_ui_catalog for the format)"
                .to_string(),
        );
    };
    if !object.get("root").is_some_and(Value::is_string) {
        return Err("`spec.root` must be a string: the key of the top element".to_string());
    }
    if !object.get("elements").is_some_and(Value::is_object) {
        return Err(
            "`spec.elements` must be an object mapping element keys to elements".to_string(),
        );
    }
    let size = serialized_len(spec);
    if size > MAX_SPEC_BYTES {
        return Err(format!(
            "`spec` is {size} bytes serialized; the limit is {MAX_SPEC_BYTES}. Show fewer elements or rows."
        ));
    }
    Ok(())
}

/// The ask's title, trimmed; `None` when absent or blank.
pub fn normalize_title(title: Option<&str>) -> Result<Option<String>, String> {
    let Some(title) = title.map(str::trim).filter(|title| !title.is_empty()) else {
        return Ok(None);
    };
    if title.chars().count() > MAX_TITLE_CHARS {
        return Err(format!(
            "`title` is longer than {MAX_TITLE_CHARS} characters"
        ));
    }
    Ok(Some(title.to_string()))
}

/// The result the waiting agent receives for the user's answer.
pub(super) fn answer_result(answer: UiAskAnswerRequest) -> Result<UiAskResult, String> {
    if answer.outcome == UiAskOutcome::Cancelled {
        return Ok(UiAskResult::cancelled(UiAskCancelReason::User));
    }
    let button = answer
        .button
        .as_deref()
        .map(str::trim)
        .filter(|button| !button.is_empty());
    if button.is_some_and(|button| button.chars().count() > MAX_BUTTON_CHARS) {
        return Err(format!(
            "`button` is longer than {MAX_BUTTON_CHARS} characters"
        ));
    }
    if let Some(values) = &answer.values {
        if !values.is_object() {
            return Err("`values` must be a JSON object".to_string());
        }
        let size = serialized_len(values);
        if size > MAX_VALUES_BYTES {
            return Err(format!(
                "`values` is {size} bytes serialized; the limit is {MAX_VALUES_BYTES}"
            ));
        }
    }
    Ok(UiAskResult::Submitted {
        button: button.map(str::to_string),
        values: answer.values,
    })
}

/// A JSON value's serialized size. Serializing a `Value` cannot fail; were it
/// to, the value counts as too large rather than passing unchecked.
fn serialized_len(value: &Value) -> usize {
    serde_json::to_vec(value).map_or(usize::MAX, |bytes| bytes.len())
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn answer(
        outcome: UiAskOutcome,
        button: Option<&str>,
        values: Option<Value>,
    ) -> UiAskAnswerRequest {
        UiAskAnswerRequest {
            outcome,
            button: button.map(str::to_string),
            values,
        }
    }

    #[test]
    fn a_spec_needs_a_root_and_elements() {
        assert!(validate_spec(&json!({ "root": "main", "elements": {} })).is_ok());
        for (spec, needle) in [
            (json!("```cadencr-ui"), "must be a JSON object"),
            (json!([]), "must be a JSON object"),
            (json!({ "elements": {} }), "`spec.root`"),
            (json!({ "root": 3, "elements": {} }), "`spec.root`"),
            (json!({ "root": "main" }), "`spec.elements`"),
            (json!({ "root": "main", "elements": [] }), "`spec.elements`"),
        ] {
            let error = validate_spec(&spec).unwrap_err();
            assert!(error.contains(needle), "{spec}: {error}");
        }
    }

    #[test]
    fn a_spec_over_64_kib_is_refused() {
        let text = "x".repeat(MAX_SPEC_BYTES);
        let spec = json!({ "root": "main", "elements": { "main": { "type": "Text", "props": { "text": text } } } });
        assert!(validate_spec(&spec).unwrap_err().contains("limit is 65536"));
    }

    #[test]
    fn titles_are_trimmed_optional_and_bounded() {
        assert_eq!(normalize_title(None), Ok(None));
        assert_eq!(normalize_title(Some("   ")), Ok(None));
        assert_eq!(
            normalize_title(Some("  Pick one ")),
            Ok(Some("Pick one".to_string()))
        );
        let long = "é".repeat(MAX_TITLE_CHARS);
        assert_eq!(normalize_title(Some(&long)), Ok(Some(long.clone())));
        assert!(normalize_title(Some(&format!("{long}x"))).is_err());
    }

    #[test]
    fn a_cancel_ignores_its_payload() {
        let result = answer_result(answer(
            UiAskOutcome::Cancelled,
            Some(&"x".repeat(MAX_BUTTON_CHARS + 1)),
            Some(json!([1])),
        ));
        assert_eq!(result, Ok(UiAskResult::cancelled(UiAskCancelReason::User)));
    }

    #[test]
    fn a_submission_carries_a_bounded_button_and_object_values() {
        let result = answer_result(answer(
            UiAskOutcome::Submitted,
            Some(" approve "),
            Some(json!({ "engine": "sqlite" })),
        ));
        assert_eq!(
            result,
            Ok(UiAskResult::Submitted {
                button: Some("approve".to_string()),
                values: Some(json!({ "engine": "sqlite" })),
            })
        );
        let blank = answer_result(answer(UiAskOutcome::Submitted, Some("  "), None));
        assert_eq!(
            blank,
            Ok(UiAskResult::Submitted {
                button: None,
                values: None,
            })
        );
        let longest = "é".repeat(MAX_BUTTON_CHARS);
        assert!(answer_result(answer(UiAskOutcome::Submitted, Some(&longest), None)).is_ok());
    }

    #[test]
    fn an_oversized_or_malformed_submission_is_refused() {
        let long = "x".repeat(MAX_BUTTON_CHARS + 1);
        assert!(
            answer_result(answer(UiAskOutcome::Submitted, Some(&long), None))
                .unwrap_err()
                .contains("`button` is longer than 100 characters")
        );
        assert!(answer_result(answer(UiAskOutcome::Submitted, None, Some(json!("text")))).is_err());
        let big = json!({ "notes": "x".repeat(MAX_VALUES_BYTES) });
        assert!(
            answer_result(answer(UiAskOutcome::Submitted, None, Some(big)))
                .unwrap_err()
                .contains("limit is 65536")
        );
    }
}
