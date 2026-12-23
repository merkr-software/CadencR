//! The optional `quota` provider package command: the limits of the account
//! the native agent signs in with.
//! See `docs/PROVIDER_SPEC/PROVIDER_PACKAGE.md#quota-command`.

use std::ffi::OsString;
use std::time::Duration;

use async_trait::async_trait;
use serde::Deserialize;
use serde_json::Value;

use super::adapter::GenericAcpAdapter;
use super::command_capture::{run_provider_subcommand, CommandFailure};
use super::installation::LocalExecutable;
use crate::domain::agents::adapter::{
    QuotaReading, QuotaSnapshot, QuotaSource, QuotaUnavailable, RuntimeError,
};

pub const QUOTA_FORMAT: &str = "cadencr-quota-v1";
const QUOTA_TIMEOUT: Duration = Duration::from_secs(20);

#[async_trait]
impl QuotaSource for GenericAcpAdapter {
    /// A package has no host-managed profiles: its account is the native CLI's.
    async fn read_quota(&self, _profile: Option<&str>) -> Result<QuotaReading, RuntimeError> {
        let executable = self.launchable().map_err(RuntimeError::new)?;
        read_quota(executable).await
    }
}

async fn read_quota(executable: &LocalExecutable) -> Result<QuotaReading, RuntimeError> {
    let args = ["quota", "--format", QUOTA_FORMAT].map(OsString::from);
    let cwd = dirs::home_dir().unwrap_or_else(std::env::temp_dir);
    let output = run_provider_subcommand(executable, &args, &cwd, QUOTA_TIMEOUT)
        .await
        .map_err(|error| RuntimeError::new(format!("provider `quota` command {error}")))?;
    if output.status.success() {
        return parse_quota(&output.stdout);
    }
    match CommandFailure::of(&output) {
        CommandFailure::Reported(message) => Err(RuntimeError::new(message)),
        CommandFailure::Crashed(status) => Err(RuntimeError::new(format!(
            "provider `quota` command crashed ({status})"
        ))),
        CommandFailure::Unsupported => {
            Ok(QuotaReading::Unavailable(QuotaUnavailable::NotSupported))
        }
    }
}

#[derive(Deserialize)]
struct WireReport {
    supported: bool,
    #[serde(default)]
    quota: Option<Value>,
}

fn parse_quota(stdout: &[u8]) -> Result<QuotaReading, RuntimeError> {
    let rejected = |reason: String| {
        RuntimeError::new(format!("provider `quota` output was rejected: {reason}"))
    };
    let report: WireReport =
        serde_json::from_slice(stdout).map_err(|error| rejected(error.to_string()))?;
    match report {
        WireReport {
            supported: false, ..
        } => Ok(QuotaReading::Unavailable(QuotaUnavailable::NotSupported)),
        WireReport { quota: None, .. } => {
            Ok(QuotaReading::Unavailable(QuotaUnavailable::NotApplicable))
        }
        WireReport {
            quota: Some(quota), ..
        } => QuotaSnapshot::from_wire(&quota)
            .map(QuotaReading::Available)
            .map_err(rejected),
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::domain::agents::providers::installed::test_fixtures::write_script;

    async fn read(body: &str) -> Result<QuotaReading, RuntimeError> {
        let directory = tempfile::tempdir().unwrap();
        let executable = LocalExecutable {
            command: write_script(
                directory.path(),
                "provider",
                &format!("#!/bin/sh\n{body}\n"),
            ),
            args: Vec::new(),
            env: Default::default(),
        };
        read_quota(&executable).await
    }

    #[tokio::test]
    async fn reads_the_quota_a_package_prints() {
        let reading = read(
            r#"[ "$1 $2 $3" = "quota --format cadencr-quota-v1" ] || exit 2
echo '{"supported":true,"quota":{"windows":[{"id":"weekly","used_percent":12}]}}'"#,
        )
        .await
        .unwrap();
        let QuotaReading::Available(quota) = reading else {
            panic!("expected a quota, got {reading:?}");
        };
        assert_eq!(quota.windows[0].used_percent, Some(12.0));
    }

    #[tokio::test]
    async fn a_package_without_the_command_is_unavailable_not_broken() {
        let not_supported = Ok(QuotaReading::Unavailable(QuotaUnavailable::NotSupported));
        // An older SDK rejects the unknown command on stderr.
        let old = "echo 'unknown or invalid provider command `quota`' >&2; exit 1";
        for body in [old, r#"echo '{"supported":false}'"#] {
            assert_eq!(read(body).await.map_err(|e| e.to_string()), not_supported);
        }
        assert_eq!(
            read(r#"echo '{"supported":true,"quota":null}'"#)
                .await
                .unwrap(),
            QuotaReading::Unavailable(QuotaUnavailable::NotApplicable)
        );
    }

    #[tokio::test]
    async fn failures_and_invalid_output_are_errors() {
        for (body, reason) in [
            (
                r#"echo '{"message":"sign in first"}'; exit 1"#,
                "sign in first",
            ),
            ("echo usage: 12%", "rejected"),
            (
                r#"echo '{"supported":true,"quota":{"windows":[{"id":""}]}}'"#,
                "window id",
            ),
            ("exit 101", "crashed"),
        ] {
            let error = read(body).await.unwrap_err().to_string();
            assert!(error.contains(reason), "{error}");
        }
    }
}
