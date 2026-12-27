//! ChatGPT plan limits of a Codex account, from the app-server's own
//! `account/rateLimits/read` and `account/rateLimits/updated`.

use std::time::{Duration, Instant};

use async_trait::async_trait;
use cadencr_agent_api::adapter::{
    QuotaCredits, QuotaReading, QuotaSnapshot, QuotaSource, QuotaUnavailable, QuotaWindow,
    ResolvedRuntimeProfile, RuntimeError, RuntimeEvent,
};
use codex_app_server_sdk_rs::{CodexAppServerClient, SdkError};
use serde_json::Value;

use super::runtime_error::map_sdk_error;
use super::spawn_options::app_server_spawn_options;
use super::{app_server_failure, CodexAdapter};

/// A turn refused because the plan's usage is spent (`usageLimitExceeded`).
pub(crate) const CODEX_USAGE_LIMIT: &str = "CODEX_USAGE_LIMIT";
/// For the whole exchange: clients stop waiting after 30 seconds.
const READ_TIMEOUT: Duration = Duration::from_secs(20);
/// The account's own limit; any other id is the limit of some models only.
const MAIN_LIMIT: &str = "codex";

#[async_trait]
impl QuotaSource for CodexAdapter {
    async fn read_quota(&self, profile: Option<&str>) -> Result<QuotaReading, RuntimeError> {
        let profile = self.profiles.resolve(profile)?;
        match read_rate_limits(&profile).await? {
            Some(response) => quota_reading(&response),
            None => Ok(QuotaReading::Unavailable(QuotaUnavailable::NotApplicable)),
        }
    }

    fn may_be_limit_error(&self, code: &str) -> bool {
        code == CODEX_USAGE_LIMIT
    }
}

/// Ask a throwaway app-server; no thread is started. `None`: this account has
/// no plan limits (an API key).
async fn read_rate_limits(profile: &ResolvedRuntimeProfile) -> Result<Option<Value>, RuntimeError> {
    let client = CodexAppServerClient::spawn_with_options(app_server_spawn_options(
        Some(profile.env.clone()),
        profile.env_unset.clone(),
        // The limits are the account's: no project setting applies.
        Some(std::env::temp_dir()),
    ))
    .await
    .map_err(map_sdk_error)?;
    let result = async {
        let started = Instant::now();
        client.initialize_with_timeout(READ_TIMEOUT).await?;
        let left = READ_TIMEOUT.saturating_sub(started.elapsed());
        client.rate_limits_read(left).await
    }
    .await;
    client.shutdown().await;
    match result {
        Ok(response) => Ok(Some(response)),
        Err(error) if has_no_plan(&error) => Ok(None),
        Err(error) => {
            let secrets = app_server_failure::secrets(Some(&profile.env));
            Err(app_server_failure::explain(
                &client,
                map_sdk_error(error),
                &secrets,
            ))
        }
    }
}

/// Signed in with an API key. Signed out altogether is an error: the same
/// refusal, but of any `codex account authentication`.
fn has_no_plan(error: &SdkError) -> bool {
    matches!(error, SdkError::Rpc { message, .. }
        if message.contains("chatgpt authentication required"))
}

fn quota_reading(response: &Value) -> Result<QuotaReading, RuntimeError> {
    let main = &response["rateLimits"];
    let mut quota = snapshot(main).ok_or_else(|| {
        RuntimeError::new("Codex did not return this account's usage limits".to_string())
    })?;
    let main_id = limit_id(main);
    let others = response["rateLimitsByLimitId"].as_object();
    for (_, limit) in others.into_iter().flatten() {
        if limit_id(limit) != main_id {
            quota
                .windows
                .extend(snapshot(limit).into_iter().flat_map(|limit| limit.windows));
        }
    }
    Ok(QuotaReading::Available(quota))
}

/// `account/rateLimits/updated`. Codex sends it for the account, without a
/// thread, and leaves out what did not change.
pub(super) fn quota_updated_event(params: &Value) -> Option<RuntimeEvent> {
    snapshot(&params["rateLimits"]).map(|quota| RuntimeEvent::quota_updated_event(None, quota))
}

fn limit_id(limit: &Value) -> &str {
    limit["limitId"].as_str().unwrap_or(MAIN_LIMIT)
}

/// One `RateLimitSnapshot`, or `None` when the value is not one.
fn snapshot(limit: &Value) -> Option<QuotaSnapshot> {
    let limit_id = limit.as_object().map(|_| limit_id(limit))?;
    let scope = (limit_id != MAIN_LIMIT)
        .then(|| limit["limitName"].as_str().unwrap_or(limit_id).to_owned());
    let models: Vec<String> = scope
        .as_ref()
        .and(limit["normalModelSlug"].as_str())
        .map(ToOwned::to_owned)
        .into_iter()
        .collect();
    let mut windows: Vec<QuotaWindow> = ["primary", "secondary"]
        .into_iter()
        .filter_map(|slot| {
            let mut window = window(&limit[slot], format!("{limit_id}:{slot}"))?;
            window.scope.clone_from(&scope);
            window.model_keys.clone_from(&models);
            Some(window)
        })
        .collect();
    let refusal = limit["rateLimitReachedType"].as_str();
    // Rounding can leave the window Codex refuses work on just under 100 %.
    if refusal == Some("rate_limit_reached") && !windows.iter().any(|window| window.reached) {
        let used = |window: &QuotaWindow| window.used_percent.unwrap_or(0.0);
        if let Some(fullest) = windows
            .iter_mut()
            .max_by(|a, b| used(a).total_cmp(&used(b)))
        {
            fullest.reached = true;
        }
    }
    let credits = &limit["credits"];
    let flag = |key: &str| credits[key].as_bool().unwrap_or(false);
    Some(QuotaSnapshot {
        plan: limit["planType"].as_str().map(ToOwned::to_owned),
        windows,
        credits: credits.is_object().then(|| QuotaCredits {
            // A workspace out of credits, or over its own limit, refuses them.
            available: (flag("hasCredits") || flag("unlimited"))
                && !refusal.is_some_and(|kind| kind.starts_with("workspace_")),
            unlimited: flag("unlimited"),
            balance: credits["balance"].as_str().map(ToOwned::to_owned),
        }),
    })
}

fn window(window: &Value, id: String) -> Option<QuotaWindow> {
    window.as_object()?;
    let used = window["usedPercent"].as_f64();
    Some(
        QuotaWindow::builder(id)
            .maybe_duration_minutes(
                window["windowDurationMins"]
                    .as_u64()
                    .and_then(|minutes| u32::try_from(minutes).ok()),
            )
            .maybe_used_percent(used)
            .maybe_resets_at(window["resetsAt"].as_i64())
            .reached(used.is_some_and(|used| used >= 100.0))
            .build(),
    )
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    /// Captured from Codex 0.180.0 (`account/rateLimits/read`), account data
    /// removed and the balance changed. The plan's only window is weekly.
    fn captured() -> Value {
        let limits = json!({
            "limitId": "codex", "limitName": null, "normalModelSlug": null,
            "primary": { "usedPercent": 80, "windowDurationMins": 10080,
                "resetsAt": 1798324534 },
            "secondary": null,
            "credits": { "hasCredits": true, "unlimited": false, "balance": "120.5000000000" },
            "individualLimit": null, "spendControlReached": false,
            "planType": "prolite", "rateLimitReachedType": null
        });
        json!({
            "ordinaryUsageAllowed": true,
            "rateLimits": limits,
            "rateLimitsByLimitId": { "codex": limits }
        })
    }

    fn read(response: &Value) -> QuotaSnapshot {
        match quota_reading(response).unwrap() {
            QuotaReading::Available(quota) => quota,
            other => panic!("expected a quota, got {other:?}"),
        }
    }

    #[test]
    fn reads_a_captured_response() {
        let quota = read(&captured());
        assert_eq!(quota.plan.as_deref(), Some("prolite"));
        assert_eq!(quota.windows.len(), 1, "the main limit is listed once");
        let window = &quota.windows[0];
        assert_eq!(window.duration_minutes, Some(10_080));
        assert_eq!(window.used_percent, Some(80.0));
        assert_eq!(window.scope, None);
        assert!(quota.credits.unwrap().available);
    }

    #[test]
    fn a_limit_of_some_models_keeps_its_name() {
        let mut response = captured();
        response["rateLimitsByLimitId"]["codex_other"] = json!({
            "limitId": "codex_other", "limitName": "Other model",
            "primary": { "usedPercent": 5, "windowDurationMins": 300, "resetsAt": 1 },
            "secondary": null
        });
        let quota = read(&response);
        assert_eq!(quota.windows[1].id, "codex_other:primary");
        assert_eq!(quota.windows[1].scope.as_deref(), Some("Other model"));
    }

    #[test]
    fn a_sparse_update_merges_into_the_last_reading() {
        let mut quota = read(&captured());
        let event = quota_updated_event(&json!({ "rateLimits": {
            "limitId": "codex",
            "primary": { "usedPercent": 83, "windowDurationMins": null, "resetsAt": null },
            "secondary": null, "credits": null, "planType": null
        }}))
        .unwrap();
        quota.merge(event.quota_update().unwrap());
        assert_eq!(quota.windows[0].used_percent, Some(83.0));
        assert_eq!(quota.windows[0].resets_at, Some(1_798_324_534));
        assert_eq!(quota.plan.as_deref(), Some("prolite"));
        assert!(quota.credits.is_some());
    }

    /// No real refusal was captured: built from the app-server's schema.
    #[test]
    fn a_spent_plan_blocks_until_its_reset_unless_credits_remain() {
        let mut response = captured();
        response["rateLimits"]["rateLimitReachedType"] = json!("rate_limit_reached");
        response["rateLimits"]["primary"]["usedPercent"] = json!(99);
        let quota = read(&response);
        assert!(quota.windows[0].reached);
        assert_eq!(quota.blocked_until(0, None), None, "credits take over");
        assert_eq!(quota.refused_until(0, None), Some(1_798_324_534));

        response["rateLimits"]["rateLimitReachedType"] = json!("workspace_member_credits_depleted");
        assert!(!read(&response).credits.unwrap().available);
    }

    #[test]
    fn an_answer_without_limits_is_an_error() {
        assert!(quota_reading(&json!({ "rateLimits": null })).is_err());
        assert!(quota_updated_event(&json!({})).is_none());
    }

    #[test]
    fn an_api_key_account_has_no_plan_limits() {
        let rpc = |message: &str| SdkError::Rpc {
            code: -32600,
            message: message.to_string(),
        };
        assert!(has_no_plan(&rpc(
            "chatgpt authentication required to read rate limits"
        )));
        // Signed out: the user has something to do about it.
        assert!(!has_no_plan(&rpc(
            "codex account authentication required to read rate limits"
        )));
        assert!(!has_no_plan(&rpc("failed to fetch codex rate limits")));
    }
}
