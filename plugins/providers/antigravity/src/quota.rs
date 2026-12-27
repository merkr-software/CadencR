//! Account limits from `agy usage --json`, which makes no model call.

use std::path::Path;
use std::time::Duration;

use cadencr_provider_sdk::{ProviderError, Quota, QuotaReport, QuotaWindow};
use serde::Deserialize;

use crate::{cli, updates};

/// The first release with `agy usage`. An older CLI is never asked: it could
/// take the word for a prompt and spend the user's quota.
const FIRST_VERSION: semver::Version = semver::Version::new(1, 5, 22);
// The host allows 20 seconds for the whole command.
const TIMEOUT: Duration = Duration::from_secs(12);
const FIVE_HOURS: u32 = 5 * 60;
const WEEK: u32 = 7 * 24 * 60;

pub async fn report() -> Result<QuotaReport, ProviderError> {
    let binary = cli::resolve()?;
    let version = updates::installed_version(&binary).await?;
    if semver::Version::parse(&version).is_ok_and(|version| version < FIRST_VERSION) {
        return Ok(QuotaReport::NotSupported);
    }
    parse(&usage(&binary).await?)
}

async fn usage(binary: &Path) -> Result<Vec<u8>, ProviderError> {
    let output = updates::run(binary, &["usage", "--json"], TIMEOUT).await?;
    if output.status.success() {
        Ok(output.stdout)
    } else {
        Err(ProviderError::new(format!(
            "`agy usage` failed ({}). {}",
            output.status,
            cli::SIGN_IN
        )))
    }
}

#[derive(Deserialize)]
struct Response {
    command: Command,
}

#[derive(Deserialize)]
struct Command {
    data: Data,
}

#[derive(Deserialize)]
struct Data {
    #[serde(default)]
    groups: Vec<Group>,
}

#[derive(Deserialize)]
struct Group {
    name: Option<String>,
    /// Left out on plans that share a pool: the group is informational.
    #[serde(default)]
    buckets: Vec<Bucket>,
}

#[derive(Deserialize)]
struct Bucket {
    id: String,
    window: Option<String>,
    /// Left out when the CLI has no figure, which is not "all used".
    remaining_fraction: Option<f64>,
    reset_time: Option<String>,
}

fn parse(stdout: &[u8]) -> Result<QuotaReport, ProviderError> {
    let response: Response = serde_json::from_slice(stdout).map_err(|error| {
        ProviderError::new(format!("`agy usage` printed an unexpected answer: {error}"))
    })?;
    let windows: Vec<QuotaWindow> = response
        .command
        .data
        .groups
        .into_iter()
        .flat_map(|group| {
            let scope = group.name;
            group
                .buckets
                .into_iter()
                .map(move |bucket| window(bucket, scope.clone()))
        })
        .collect::<Result<_, _>>()?;
    if windows.is_empty() {
        return Ok(QuotaReport::NotApplicable);
    }
    Ok(QuotaReport::Available(
        Quota::builder().windows(windows).build(),
    ))
}

fn window(bucket: Bucket, scope: Option<String>) -> Result<QuotaWindow, ProviderError> {
    let used = bucket
        .remaining_fraction
        .map(|remaining| ((1.0 - remaining) * 100.0).clamp(0.0, 100.0));
    let resets_at = bucket.reset_time.as_deref().map(timestamp).transpose()?;
    // `3p`: the models of other vendors Antigravity serves.
    let model_keys: &[&str] = match bucket.id.split('-').next() {
        Some("gemini") => &["gemini"],
        Some("3p") => &["claude", "gpt"],
        _ => &[],
    };
    Ok(QuotaWindow::builder(bucket.id.clone())
        .maybe_scope(scope)
        .model_keys(model_keys.iter().map(ToString::to_string).collect())
        .maybe_duration_minutes(match bucket.window.as_deref() {
            Some("5h") => Some(FIVE_HOURS),
            Some("weekly") => Some(WEEK),
            _ => None,
        })
        .maybe_used_percent(used)
        .maybe_resets_at(resets_at)
        .reached(bucket.remaining_fraction.is_some_and(|left| left <= 0.0))
        .build())
}

fn timestamp(text: &str) -> Result<i64, ProviderError> {
    chrono::DateTime::parse_from_rfc3339(text)
        .map(|at| at.timestamp())
        .map_err(|error| ProviderError::new(format!("`agy usage` reset time {text:?}: {error}")))
}

#[cfg(test)]
mod tests {
    use serde_json::{json, Value};

    use super::*;

    /// Captured from `agy usage --json` 1.6.1, account data removed.
    fn captured() -> Value {
        json!({
            "status": "success", "num_turns": 0,
            "command": { "name": "usage", "data": { "groups": [
                { "name": "Gemini Models", "description": "Models within this group: …",
                  "buckets": [
                    { "id": "gemini-weekly", "name": "Weekly Limit Remaining",
                      "window": "weekly", "remaining_fraction": 0.965,
                      "reset_time": "2026-12-27T14:57:57Z" },
                    { "id": "gemini-5h", "name": "Five Hour Limit Remaining",
                      "window": "5h", "remaining_fraction": 1,
                      "reset_time": "2026-12-23T21:25:35Z" }
                ]},
                { "name": "Claude and GPT models", "buckets": [
                    { "id": "3p-weekly", "window": "weekly", "remaining_fraction": 1 }
                ]}
            ]}}
        })
    }

    fn read(response: &Value) -> QuotaReport {
        parse(response.to_string().as_bytes()).unwrap()
    }

    fn windows(response: &Value) -> Vec<QuotaWindow> {
        match read(response) {
            QuotaReport::Available(quota) => quota.windows,
            other => panic!("expected a quota, got {other:?}"),
        }
    }

    #[test]
    fn turns_what_remains_into_what_is_used() {
        let windows = windows(&captured());
        assert_eq!(windows.len(), 3);
        assert!((windows[0].used_percent.unwrap() - 3.5).abs() < 1e-9);
        assert_eq!(windows[0].duration_minutes, Some(10_080));
        assert_eq!(windows[0].resets_at, Some(1_798_383_477));
        assert_eq!(windows[0].scope.as_deref(), Some("Gemini Models"));
        assert_eq!(windows[0].model_keys, ["gemini"]);
        assert_eq!(windows[2].model_keys, ["claude", "gpt"]);
        assert_eq!(windows[2].resets_at, None);
        assert!(windows.iter().all(|window| !window.reached));
    }

    #[test]
    fn a_missing_figure_is_unknown_and_an_empty_one_is_reached() {
        let mut response = captured();
        let buckets = &mut response["command"]["data"]["groups"][0]["buckets"];
        buckets[0]
            .as_object_mut()
            .unwrap()
            .remove("remaining_fraction");
        buckets[1]["remaining_fraction"] = json!(0);
        let windows = windows(&response);
        assert_eq!(windows[0].used_percent, None);
        assert!(!windows[0].reached);
        assert_eq!(windows[1].used_percent, Some(100.0));
        assert!(windows[1].reached);
    }

    #[test]
    fn a_plan_with_informational_groups_only_has_no_quota() {
        let response = json!({ "command": { "data": { "groups": [{ "name": "Shared pool" }] } } });
        assert_eq!(read(&response), QuotaReport::NotApplicable);
        assert!(parse(b"Loading quota summary...").is_err());
    }
}
