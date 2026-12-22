//! Claude Code's `system/api_retry` frame: the CLI lost or was refused an API
//! response and retries the request itself. Surfaced as a degraded stream so
//! the user sees "Reconnecting…" instead of an agent that silently froze.

use serde_json::Value;

use crate::domain::agents::adapter::RuntimeStreamStatus;

/// The degraded status an `api_retry` frame reports; `None` for any other frame.
pub(super) fn api_retry_status(raw: &Value) -> Option<RuntimeStreamStatus> {
    if raw.get("subtype").and_then(Value::as_str) != Some("api_retry") {
        return None;
    }
    let status = raw.get("error_status").and_then(Value::as_u64);
    let cause = match (raw.get("error").and_then(Value::as_str), status) {
        (Some("overloaded"), _) => "the Claude API is overloaded".to_string(),
        (Some("rate_limit"), _) => "the Claude API is rate limiting requests".to_string(),
        (_, Some(status)) => format!("the Claude API answered {status}"),
        (_, None) => "the connection to the Claude API was lost".to_string(),
    };
    let mut reason = format!("Claude Code is retrying: {cause}");
    let attempt = raw.get("attempt").and_then(Value::as_u64);
    let max_retries = raw.get("max_retries").and_then(Value::as_u64);
    if let (Some(attempt), Some(max_retries)) = (attempt, max_retries) {
        reason.push_str(&format!(" (attempt {attempt} of {max_retries})"));
    }
    Some(RuntimeStreamStatus::Degraded { reason })
}

/// The code of a failed API call: `API_ERROR_<status>`, else `API_ERROR` when
/// the connection or the server failed without a status, else the CLI's own
/// category (`API_ERROR_AUTHENTICATION_FAILED`): the CLI also reports without a
/// status what it refuses by itself (an expired login, a flagged request).
pub(super) fn api_error_code(status: Option<u16>, category: Option<&str>) -> String {
    match (status, category) {
        (Some(status), _) => format!("API_ERROR_{status}"),
        (None, None | Some("server_error" | "overloaded")) => "API_ERROR".to_string(),
        (None, Some(category)) => format!("API_ERROR_{}", category.to_uppercase()),
    }
}

/// Whether a failed API call, as [`api_error_code`] codes it, is worth trying
/// again later: a lost connection or a server-side failure (5xx, overloaded),
/// not a refused request (auth, rate limit, an invalid prompt).
pub(in crate::domain::agents::claude_code) fn api_error_is_transient(code: &str) -> bool {
    match code.strip_prefix("API_ERROR") {
        Some("") => true,
        Some(status) => status
            .strip_prefix('_')
            .and_then(|status| status.parse::<u16>().ok())
            .is_some_and(|status| status >= 500),
        None => false,
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn reason(raw: Value) -> String {
        match api_retry_status(&raw) {
            Some(RuntimeStreamStatus::Degraded { reason }) => reason,
            other => panic!("expected a degraded status, got {other:?}"),
        }
    }

    #[test]
    fn a_connection_error_reads_as_a_lost_connection() {
        let raw = json!({
            "type": "system", "subtype": "api_retry", "attempt": 2, "max_retries": 10,
            "retry_delay_ms": 1200, "error_status": null, "error": "unknown"
        });
        assert_eq!(
            reason(raw),
            "Claude Code is retrying: the connection to the Claude API was lost (attempt 2 of 10)"
        );
    }

    #[test]
    fn an_overload_and_a_server_error_name_their_cause() {
        let overloaded =
            json!({"subtype": "api_retry", "error_status": 529, "error": "overloaded"});
        assert!(reason(overloaded).contains("overloaded"));
        let server = json!({"subtype": "api_retry", "error_status": 503, "error": "server_error"});
        assert!(reason(server).contains("answered 503"));
    }

    #[test]
    fn only_lost_connections_and_server_failures_are_transient() {
        assert!(api_error_is_transient("API_ERROR"));
        assert!(api_error_is_transient("API_ERROR_500"));
        assert!(api_error_is_transient("API_ERROR_529"));
        assert!(!api_error_is_transient("API_ERROR_429"));
        assert!(!api_error_is_transient("API_ERROR_401"));
        assert!(!api_error_is_transient("ERROR_DURING_EXECUTION"));
    }

    #[test]
    fn a_failure_without_a_status_is_transient_only_when_the_server_or_link_failed() {
        // (status, category) pairs the CLI really reports.
        for (status, category, code, transient) in [
            (None, Some("server_error"), "API_ERROR", true),
            (None, None, "API_ERROR", true),
            (Some(529), Some("server_error"), "API_ERROR_529", true),
            (Some(429), Some("rate_limit"), "API_ERROR_429", false),
            (
                None,
                Some("authentication_failed"),
                "API_ERROR_AUTHENTICATION_FAILED",
                false,
            ),
            (
                None,
                Some("invalid_request"),
                "API_ERROR_INVALID_REQUEST",
                false,
            ),
            (None, Some("unknown"), "API_ERROR_UNKNOWN", false),
        ] {
            assert_eq!(api_error_code(status, category), code);
            assert_eq!(api_error_is_transient(code), transient, "{code}");
        }
    }

    #[test]
    fn other_system_frames_are_not_retries() {
        assert!(api_retry_status(&json!({"type": "system", "subtype": "hook_started"})).is_none());
    }
}
