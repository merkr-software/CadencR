//! When a launch whose attempt failed is tried again: soon after a machine
//! that is still syncing after its restart, with a doubling backoff after
//! any other transient failure, never after a typed refusal.

use chrono::{DateTime, Utc};
use serde_json::Value;

use super::model::LaunchError;
use super::store::{LaunchRow, Retry};

const BASE_BACKOFF_SECS: i64 = 30;
const MAX_BACKOFF_SECS: i64 = 5 * 60;
/// A machine refusing while its mesh gate is closed (syncing with its peers
/// after a restart, usually a few seconds) is asked again this soon…
const GATE_RETRY_SECS: i64 = 5;
/// …for this long at most: past it, its refusals count like any other.
const GATE_QUICK_SECS: i64 = 2 * 60;
const GATE_CLOSED: &str = "MESH_GATE_CLOSED";
const TIME_FORMAT: &str = "%Y-%m-%dT%H:%M:%SZ";

/// A short-lived sync refusal doesn't count against the launch. Remember
/// the first one so that a stuck gate eventually backs off too.
pub(super) fn after_failure(row: &LaunchRow, error: &mut LaunchError) -> Option<Retry> {
    if !is_transient(&error.code, error.details.as_ref()) {
        return None;
    }
    if refusal_code(error) == Some(GATE_CLOSED) {
        let now = Utc::now();
        let since = gate_closed_since(row).unwrap_or(now);
        if let Some(details) = error.details.as_mut() {
            details["gate_closed_since"] = since.format(TIME_FORMAT).to_string().into();
        }
        if (now - since).num_seconds() < GATE_QUICK_SECS {
            return Some(Retry {
                at: at(now + chrono::Duration::seconds(GATE_RETRY_SECS)),
                counted: false,
            });
        }
    }
    Some(Retry {
        at: retry_at(row.attempts),
        counted: true,
    })
}

/// Since when the launch's machine refuses it with a closed gate, if its
/// last attempt was such a refusal.
fn gate_closed_since(row: &LaunchRow) -> Option<DateTime<Utc>> {
    if row.last_error_code.as_deref() != Some("MESH_PEER_REFUSED") {
        return None;
    }
    let details: Value = serde_json::from_str(row.last_error_details.as_deref()?).ok()?;
    if details["code"].as_str() != Some(GATE_CLOSED) {
        return None;
    }
    let since = DateTime::parse_from_rfc3339(details["gate_closed_since"].as_str()?).ok()?;
    Some(since.with_timezone(&Utc))
}

fn refusal_code(error: &LaunchError) -> Option<&str> {
    if error.code == "MESH_PEER_REFUSED" {
        return error.details.as_ref()?["code"].as_str();
    }
    None
}

/// Worth trying again later: the machine was out of reach, busy starting,
/// or answered with a server error; anything it refused for a reason (a
/// clone error, a signed-out provider, an older CadencR) is final.
pub(super) fn is_transient(code: &str, details: Option<&Value>) -> bool {
    match code {
        "MESH_PEER_UNREACHABLE"
        | "MESH_PEER_OUTCOME_UNKNOWN"
        | "MESH_PEER_CLONE_TIMEOUT"
        | "MESH_PEER_CLONE_INTERRUPTED"
        | "MESH_PEER_NOT_LINKED" => true,
        "MESH_PEER_REFUSED" => {
            let Some(details) = details else {
                return false;
            };
            let status = details["status"].as_u64().unwrap_or_default();
            let code = details["code"].as_str().unwrap_or_default();
            status >= 500 || status == 429 || matches!(code, GATE_CLOSED | "MESH_SPAWN_IN_PROGRESS")
        }
        _ => false,
    }
}

/// 30 s doubling per attempt, 5 min at most.
fn backoff_secs(attempts: i64) -> i64 {
    let doublings = u32::try_from(attempts.saturating_sub(1).clamp(0, 10)).unwrap_or(10);
    (BASE_BACKOFF_SECS << doublings).min(MAX_BACKOFF_SECS)
}

pub(super) fn retry_at(attempts: i64) -> String {
    at(Utc::now() + chrono::Duration::seconds(backoff_secs(attempts)))
}

fn at(time: DateTime<Utc>) -> String {
    time.format(TIME_FORMAT).to_string()
}

#[cfg(test)]
mod tests {
    use axum::http::StatusCode;
    use serde_json::json;

    use super::super::test_support::refused;
    use super::*;
    use crate::error::AppError;

    #[test]
    fn backoff_doubles_from_thirty_seconds_to_five_minutes() {
        assert_eq!(
            (1..=6).map(backoff_secs).collect::<Vec<_>>(),
            vec![30, 60, 120, 240, 300, 300]
        );
        assert_eq!(backoff_secs(0), 30);
        assert_eq!(backoff_secs(10_000), 300);
    }

    #[test]
    fn reach_and_server_trouble_retry_while_refusals_fail() {
        let is_transient = |error: &AppError| is_transient(error.code(), error.public_details());
        for transient in [
            AppError::coded(StatusCode::BAD_GATEWAY, "MESH_PEER_UNREACHABLE", "x"),
            AppError::coded(
                StatusCode::GATEWAY_TIMEOUT,
                "MESH_PEER_OUTCOME_UNKNOWN",
                "x",
            ),
            AppError::coded(StatusCode::GATEWAY_TIMEOUT, "MESH_PEER_CLONE_TIMEOUT", "x"),
            AppError::coded(
                StatusCode::SERVICE_UNAVAILABLE,
                "MESH_PEER_CLONE_INTERRUPTED",
                "x",
            ),
            refused(503, "MESH_GATE_CLOSED"),
            refused(409, "MESH_SPAWN_IN_PROGRESS"),
            refused(500, "INTERNAL"),
        ] {
            assert!(is_transient(&transient), "{transient}");
        }
        for typed in [
            AppError::coded(StatusCode::BAD_GATEWAY, "MESH_PEER_CLONE_FAILED", "x")
                .with_public_details(json!({ "clone_error": { "code": "auth_failed" } })),
            refused(400, "PROVIDER_NOT_AUTHENTICATED"),
            refused(404, "NOT_FOUND"),
            AppError::coded(StatusCode::NOT_FOUND, "MESH_UNKNOWN_MACHINE", "x"),
            AppError::BadRequest("bad".into()),
        ] {
            assert!(!is_transient(&typed), "{typed}");
        }
    }
}
