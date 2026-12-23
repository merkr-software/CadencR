//! Subscription limits of a Claude account, from what the CLI itself exposes:
//! its usage control request, and the `rate_limit_event` frame of a turn.

use async_trait::async_trait;
use cadencr_agent_api::adapter::{
    QuotaCredits, QuotaReading, QuotaSnapshot, QuotaSource, QuotaUnavailable, QuotaWindow,
    RuntimeError,
};
use claude_agent_sdk_rs::SdkError;
use serde_json::Value;

use super::runtime_error::map_sdk_error;
use super::ClaudeCodeAdapter;

const SESSION_WINDOW: &str = "five_hour";
const WEEKLY_WINDOW: &str = "seven_day";
const SESSION_MINUTES: u32 = 5 * 60;
const WEEKLY_MINUTES: u32 = 7 * 24 * 60;

#[async_trait]
impl QuotaSource for ClaudeCodeAdapter {
    async fn read_quota(&self, profile: Option<&str>) -> Result<QuotaReading, RuntimeError> {
        let env = (self.host.profile_env)(profile)?;
        // The limits are the account's: no project setting applies.
        let cwd = std::env::temp_dir().to_string_lossy().into_owned();
        match claude_agent_sdk_rs::account_usage(&cwd, None, env).await {
            Ok(usage) => quota_reading(&usage),
            Err(error) if predates_usage(&error) => {
                Ok(QuotaReading::Unavailable(QuotaUnavailable::NotSupported))
            }
            Err(error) => Err(map_sdk_error(error)),
        }
    }

    /// The CLI reports a spent limit and a passing refusal with the same 429.
    fn may_be_limit_error(&self, code: &str) -> bool {
        code == "API_ERROR_429"
    }
}

fn predates_usage(error: &SdkError) -> bool {
    matches!(error, SdkError::ControlRequestFailed { message, .. }
        if message.contains("Unsupported control request"))
}

/// Read the response to the CLI's usage request.
fn quota_reading(usage: &Value) -> Result<QuotaReading, RuntimeError> {
    if usage["rate_limits_available"] != true {
        // Billed per token, or signed in through a cloud provider.
        return Ok(QuotaReading::Unavailable(QuotaUnavailable::NotApplicable));
    }
    let limits = &usage["rate_limits"];
    let mut windows: Vec<QuotaWindow> = limits["limits"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(listed_window)
        .collect();
    if windows.is_empty() {
        // CLIs that do not send the list still name the two main windows.
        windows = [SESSION_WINDOW, WEEKLY_WINDOW]
            .into_iter()
            .filter_map(|id| {
                let window = limits[id].as_object()?;
                let used = number(window.get("utilization_precise"))
                    .or_else(|| number(window.get("utilization")));
                Some(window_named(id, used, iso_seconds(window.get("resets_at"))))
            })
            .collect();
    }
    if windows.is_empty() {
        return Err(RuntimeError::Generic(
            "Claude Code did not return this account's usage limits".into(),
        ));
    }
    let extra = &limits["extra_usage"];
    Ok(QuotaReading::Available(QuotaSnapshot {
        plan: usage["subscription_type"].as_str().map(ToOwned::to_owned),
        windows,
        credits: extra["is_enabled"].as_bool().map(|enabled| QuotaCredits {
            available: enabled && extra["credits_can_pay"] != "no",
            ..Default::default()
        }),
    }))
}

/// One entry of `rate_limits.limits`.
fn listed_window(limit: &Value) -> Option<QuotaWindow> {
    let used = number(limit.get("percent_precise")).or_else(|| number(limit.get("percent")));
    let resets_at = iso_seconds(limit.get("resets_at"));
    match limit["kind"].as_str()? {
        "session" => Some(window_named(SESSION_WINDOW, used, resets_at)),
        "weekly_all" => Some(window_named(WEEKLY_WINDOW, used, resets_at)),
        "weekly_scoped" => {
            let model = limit.pointer("/scope/model/display_name")?.as_str()?;
            let id = format!("{WEEKLY_WINDOW}_{}", model.to_lowercase());
            let mut window = window_named(&id, used, resets_at);
            window.scope = Some(model.to_owned());
            Some(window)
        }
        _ => None,
    }
}

fn window_named(id: &str, used: Option<f64>, resets_at: Option<i64>) -> QuotaWindow {
    let duration = if id.starts_with(WEEKLY_WINDOW) {
        Some(WEEKLY_MINUTES)
    } else {
        (id == SESSION_WINDOW).then_some(SESSION_MINUTES)
    };
    // `seven_day_opus`: the weekly window of one model family.
    let model = id
        .strip_prefix(WEEKLY_WINDOW)
        .and_then(|rest| rest.strip_prefix('_'));
    let scope = model.and_then(|model| {
        let mut letters = model.chars();
        let first = letters.next()?;
        Some(first.to_uppercase().chain(letters).collect::<String>())
    });
    QuotaWindow::builder(id)
        .model_keys(model.map(str::to_owned).into_iter().collect())
        .maybe_scope(scope)
        .maybe_duration_minutes(duration)
        .maybe_used_percent(used)
        .maybe_resets_at(resets_at)
        .reached(used.is_some_and(|used| used >= 100.0))
        .build()
}

/// The windows a `rate_limit_event` reports; it lists only some of them.
/// `None` when it names none (a frame about paid overage alone).
pub(super) fn quota_update(frame: &Value) -> Option<QuotaSnapshot> {
    let info = frame.get("rate_limit_info")?;
    let mut windows: Vec<QuotaWindow> = info["unifiedWindows"]
        .as_object()
        .into_iter()
        .flatten()
        .map(|(id, window)| {
            let mut read = window_named(
                id,
                number(window.get("utilization")).map(|share| share * 100.0),
                window["resetsAt"].as_i64(),
            );
            read.reached |= window["status"] == "rejected";
            read
        })
        .collect();
    // The window this frame is about, all an older CLI (or a refusal) names.
    if let Some(id) = info["rateLimitType"]
        .as_str()
        .filter(|id| id.starts_with(SESSION_WINDOW) || id.starts_with(WEEKLY_WINDOW))
    {
        let rejected = info["status"] == "rejected";
        match windows.iter_mut().find(|window| window.id == id) {
            Some(window) => window.reached |= rejected,
            None => {
                let used = number(info.get("utilization")).map(|share| share * 100.0);
                let mut window = window_named(id, used, info["resetsAt"].as_i64());
                window.reached |= rejected;
                windows.push(window);
            }
        }
    }
    if windows.is_empty() {
        return None;
    }
    let credits = info["overageStatus"].as_str().map(|status| QuotaCredits {
        available: status != "rejected",
        ..Default::default()
    });
    Some(QuotaSnapshot {
        plan: None,
        windows,
        credits,
    })
}

fn number(value: Option<&Value>) -> Option<f64> {
    value?.as_f64()
}

fn iso_seconds(value: Option<&Value>) -> Option<i64> {
    chrono::DateTime::parse_from_rfc3339(value?.as_str()?)
        .ok()
        .map(|at| at.timestamp())
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::events::normalize_event;

    /// Captured from Claude Code 2.1.357 (`get_usage`), account data removed.
    fn captured_usage() -> Value {
        json!({
            "subscription_type": "max",
            "rate_limits_available": true,
            "rate_limits": {
                "five_hour": { "utilization": 4, "utilization_precise": 3.7,
                    "resets_at": "2026-12-23T20:30:00+00:00" },
                "seven_day": { "utilization": 18, "utilization_precise": 17.8,
                    "resets_at": "2026-12-27T09:00:00+00:00" },
                "seven_day_opus": null,
                "extra_usage": { "is_enabled": false, "credits_can_pay": "no" },
                "limits": [
                    { "kind": "session", "group": "session", "percent": 4, "percent_precise": 3.7,
                      "resets_at": "2026-12-23T20:30:00+00:00", "scope": null },
                    { "kind": "weekly_all", "group": "weekly", "percent": 18,
                      "percent_precise": 17.8, "resets_at": "2026-12-27T09:00:00+00:00",
                      "scope": null },
                    { "kind": "weekly_scoped", "group": "weekly", "percent": 0,
                      "percent_precise": 0, "resets_at": "2026-12-27T09:00:00+00:00",
                      "scope": { "model": { "id": null, "display_name": "Fable" } } }
                ]
            }
        })
    }

    fn snapshot(reading: Result<QuotaReading, RuntimeError>) -> QuotaSnapshot {
        match reading.unwrap() {
            QuotaReading::Available(snapshot) => snapshot,
            other => panic!("expected a quota, got {other:?}"),
        }
    }

    #[test]
    fn reads_every_window_of_a_captured_usage_response() {
        let quota = snapshot(quota_reading(&captured_usage()));
        assert_eq!(quota.plan.as_deref(), Some("max"));
        let ids: Vec<_> = quota.windows.iter().map(|w| w.id.as_str()).collect();
        assert_eq!(ids, ["five_hour", "seven_day", "seven_day_fable"]);
        assert_eq!(quota.windows[0].used_percent, Some(3.7));
        assert_eq!(quota.windows[0].duration_minutes, Some(300));
        assert_eq!(quota.windows[0].resets_at, Some(1_798_057_800));
        assert_eq!(quota.windows[2].scope.as_deref(), Some("Fable"));
        assert!(quota.windows.iter().all(|window| !window.reached));
        assert!(!quota.credits.unwrap().available);
    }

    #[test]
    fn falls_back_to_the_named_windows_without_the_list() {
        let mut usage = captured_usage();
        usage["rate_limits"]["limits"] = Value::Null;
        assert_eq!(snapshot(quota_reading(&usage)).windows.len(), 2);
        usage["rate_limits"] = Value::Null;
        assert!(
            quota_reading(&usage).is_err(),
            "a missing answer is not 0 %"
        );
    }

    #[test]
    fn an_account_without_a_subscription_has_no_quota() {
        let reading = quota_reading(&json!({ "rate_limits_available": false })).unwrap();
        assert_eq!(
            reading,
            QuotaReading::Unavailable(QuotaUnavailable::NotApplicable)
        );
    }

    #[test]
    fn a_turn_updates_the_windows_its_event_names() {
        // Captured from the same CLI, on a real turn.
        let message = claude_agent_sdk_rs::SdkMessage::from_raw(json!({
            "type": "rate_limit_event", "uuid": "u", "session_id": "s",
            "rate_limit_info": {
                "status": "allowed", "resetsAt": 1798057800, "rateLimitType": "five_hour",
                "overageStatus": "rejected", "overageDisabledReason": "org_level_disabled",
                "isUsingOverage": false,
                "unifiedWindows": {
                    "five_hour": { "utilization": 0.03, "resetsAt": 1798057800,
                        "status": "allowed" },
                    "seven_day": { "utilization": 0.18, "resetsAt": 1798362000,
                        "status": "allowed" }
                }
            }
        }));
        let event = normalize_event(message);
        let update = event.quota_update().expect("a quota update");
        assert_eq!(event.session_id(), Some("s"));
        assert_eq!(update.windows.len(), 2);
        assert_eq!(update.windows[0].used_percent, Some(3.0));
        // The same ids as a full reading, so the update lands on its windows.
        let mut quota = snapshot(quota_reading(&captured_usage()));
        quota.merge(update);
        assert_eq!(quota.windows.len(), 3);
        assert_eq!(quota.windows[1].used_percent, Some(18.0));
    }

    #[test]
    fn a_refusal_marks_its_window_full() {
        // `rate_limit_info` of a real refusal, as the CLI's transcript keeps it.
        let update = quota_update(&json!({ "rate_limit_info": {
            "status": "rejected", "resetsAt": 1796647800, "rateLimitType": "five_hour",
            "overageStatus": "rejected", "overageDisabledReason": "org_level_disabled",
            "isUsingOverage": false
        }}))
        .unwrap();
        assert!(update.windows[0].reached);
        assert_eq!(update.windows[0].used_percent, None);
        assert_eq!(
            update.refused_until(1_796_640_000, None),
            Some(1_796_647_800)
        );
    }

    #[test]
    fn an_event_about_overage_alone_changes_no_window() {
        assert!(quota_update(&json!({ "rate_limit_info": {
            "status": "allowed", "rateLimitType": "overage"
        }}))
        .is_none());
    }
}
