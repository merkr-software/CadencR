//! Wire shapes of interactive UI asks.

use serde::{Deserialize, Serialize};

/// The asks pending in a conversation changed (one was raised, answered or
/// withdrawn): `app.ui_asks_changed` tells each device to list them again.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct UiAsksChangedEvent {
    pub feature_id: i64,
}

/// How an ask ended, as the agent's `project_ask_ui` call reads it:
/// `{"outcome":"submitted","button":…,"values":…}` or
/// `{"outcome":"cancelled","reason":"user"|"interrupted"|"timeout"}`.
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(tag = "outcome", rename_all = "lowercase")]
pub enum UiAskResult {
    /// The user pressed the widget's submit button: which one, when it has
    /// several, and the widget's whole state.
    Submitted {
        button: Option<String>,
        values: Option<serde_json::Value>,
    },
    /// No answer will come.
    Cancelled { reason: UiAskCancelReason },
}

impl UiAskResult {
    pub fn cancelled(reason: UiAskCancelReason) -> Self {
        Self::Cancelled { reason }
    }
}

/// Why an ask ended without an answer.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum UiAskCancelReason {
    /// The user dismissed the widget.
    User,
    /// The agent's turn ended (a Stop) while the ask waited.
    Interrupted,
    /// Nobody answered in time.
    Timeout,
}

/// One ask waiting on the user.
#[derive(Clone, Debug, PartialEq, Serialize, utoipa::ToSchema)]
pub struct UiAskDto {
    pub request_id: String,
    /// The session whose agent waits on the answer.
    pub session_id: i64,
    pub title: Option<String>,
    /// The json-render spec of the widget (`root`, `state`, `elements`).
    #[schema(value_type = Object)]
    pub spec: serde_json::Value,
    /// When the agent asked, RFC 3339.
    pub created_at: String,
}

/// What the user did with an ask.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize, utoipa::ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum UiAskOutcome {
    Submitted,
    Cancelled,
}

/// The user's answer to a pending ask. `button` and `values` are read only
/// when the outcome is `submitted`.
#[derive(Debug, Deserialize, utoipa::ToSchema)]
pub struct UiAskAnswerRequest {
    pub outcome: UiAskOutcome,
    /// Which submit button the user pressed (e.g. `approve`) when the widget
    /// has several, at most 100 characters.
    #[serde(default)]
    pub button: Option<String>,
    /// The widget state sent along, a JSON object of at most 64 KiB.
    #[serde(default)]
    #[schema(value_type = Option<Object>)]
    pub values: Option<serde_json::Value>,
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::{UiAskCancelReason, UiAskResult};

    #[test]
    fn results_serialize_to_the_tool_contract() {
        let submitted = UiAskResult::Submitted {
            button: Some("approve".into()),
            values: Some(json!({ "engine": "sqlite" })),
        };
        assert_eq!(
            serde_json::to_value(submitted).unwrap(),
            json!({ "outcome": "submitted", "button": "approve", "values": { "engine": "sqlite" } })
        );
        let empty = UiAskResult::Submitted {
            button: None,
            values: None,
        };
        assert_eq!(
            serde_json::to_value(empty).unwrap(),
            json!({ "outcome": "submitted", "button": null, "values": null })
        );
        for (reason, text) in [
            (UiAskCancelReason::User, "user"),
            (UiAskCancelReason::Interrupted, "interrupted"),
            (UiAskCancelReason::Timeout, "timeout"),
        ] {
            assert_eq!(
                serde_json::to_value(UiAskResult::cancelled(reason)).unwrap(),
                json!({ "outcome": "cancelled", "reason": text })
            );
        }
    }
}
