//! Optional account limits: `quota` prints how full each limit window of the
//! native agent's account is and when it resets, without a prompt.
//!
//! The host runs it before a session exists and again after turns. A connector
//! that learns of a change during a session can also send it right away with
//! [`meta::quota_meta`](crate::meta::quota_meta).

use std::ffi::OsString;
use std::process::ExitCode;

use serde::Serialize;
use serde_json::{json, Value};

use super::{report_failure, CadencrProvider, ProviderError};

pub const QUOTA_FORMAT: &str = "cadencr-quota-v1";

/// What `quota` answers. A failed read is an error, never an empty quota.
#[derive(Debug, Clone, PartialEq)]
pub enum QuotaReport {
    /// The native agent offers no way to read it.
    NotSupported,
    /// The agent can report limits, but this account has none.
    NotApplicable,
    Available(Quota),
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, bon::Builder)]
pub struct Quota {
    /// Plan name, shown as sent.
    #[builder(into)]
    pub plan: Option<String>,
    pub windows: Vec<QuotaWindow>,
    pub credits: Option<QuotaCredits>,
}

/// One limit window. Leave out what the agent did not report: a missing share
/// reads as unknown, `0` as nothing used.
#[derive(Debug, Clone, Default, PartialEq, Serialize, bon::Builder)]
pub struct QuotaWindow {
    /// Stable within the account; a later update names the window it changes.
    #[builder(start_fn, into)]
    pub id: String,
    /// The models the window covers, when not all of them.
    #[builder(into)]
    pub scope: Option<String>,
    /// What the ids of the models behind `scope` contain. The host then shows
    /// the window in the conversations it applies to.
    #[builder(default)]
    pub model_keys: Vec<String>,
    /// `300` reads as the 5-hour limit, `10080` as the weekly one.
    pub duration_minutes: Option<u32>,
    /// 0 to 100.
    pub used_percent: Option<f64>,
    /// Unix seconds.
    pub resets_at: Option<i64>,
    /// The agent refuses work counted in this window until it resets.
    #[builder(default)]
    pub reached: bool,
}

/// Paid usage beyond the windows, in the agent's own unit.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, bon::Builder)]
pub struct QuotaCredits {
    /// Work goes on with these credits once a window is full.
    #[builder(default)]
    pub available: bool,
    #[builder(default)]
    pub unlimited: bool,
    #[builder(into)]
    pub balance: Option<String>,
}

impl QuotaReport {
    fn to_json(&self) -> Value {
        match self {
            Self::NotSupported => json!({ "supported": false }),
            Self::NotApplicable => json!({ "supported": true, "quota": null }),
            Self::Available(quota) => json!({ "supported": true, "quota": quota }),
        }
    }
}

pub(super) fn execute_quota(
    provider: &impl CadencrProvider,
    args: &[OsString],
) -> Result<ExitCode, ProviderError> {
    if args.len() != 2 || args[0] != "--format" || args[1] != QUOTA_FORMAT {
        return Err(ProviderError::new(format!(
            "quota requires `--format {QUOTA_FORMAT}`"
        )));
    }
    match provider.quota() {
        Ok(report) => {
            println!("{}", report.to_json());
            Ok(ExitCode::SUCCESS)
        }
        Err(error) => Ok(report_failure(&error)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reports_serialize_the_versioned_contract() {
        assert_eq!(
            QuotaReport::NotSupported.to_json(),
            json!({ "supported": false })
        );
        assert_eq!(
            QuotaReport::NotApplicable.to_json(),
            json!({ "supported": true, "quota": null })
        );
        let quota = Quota::builder()
            .plan("Pro")
            .windows(vec![QuotaWindow::builder("weekly")
                .duration_minutes(10_080)
                .used_percent(12.5)
                .resets_at(1_798_000_000)
                .build()])
            .build();
        assert_eq!(
            QuotaReport::Available(quota).to_json(),
            json!({ "supported": true, "quota": {
                "plan": "Pro",
                "windows": [{
                    "id": "weekly", "scope": null, "model_keys": [],
                    "duration_minutes": 10080, "used_percent": 12.5,
                    "resets_at": 1798000000, "reached": false
                }],
                "credits": null
            }})
        );
    }
}
