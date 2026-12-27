//! Whether a provider's CLI is signed in, asked without starting a turn.
//!
//! A provider that can tell cheaply carries a [`ProviderAuthProbe`] in its
//! registration metadata (`claude auth status`, `codex login status`, a
//! credentials file). Shared code, such as the machine capabilities, only sees
//! this trait and never branches on a provider id. A probe must answer within
//! [`AUTH_PROBE_TIMEOUT`] and never spend tokens.

use std::collections::HashMap;
use std::path::Path;
use std::process::{Output, Stdio};
use std::time::Duration;

use async_trait::async_trait;

use crate::shared::bounded_command::capture_bounded;

/// Upper bound for one probe: a status subcommand answers in well under a
/// second; a slower one is reported as unknown.
pub const AUTH_PROBE_TIMEOUT: Duration = Duration::from_secs(8);

/// What a probe learned. `authenticated` is `None` when the provider cannot
/// say without a turn; `detail` then tells why, for the user.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AuthProbeResult {
    pub authenticated: Option<bool>,
    pub detail: Option<String>,
}

impl AuthProbeResult {
    pub fn known(authenticated: bool) -> Self {
        Self {
            authenticated: Some(authenticated),
            detail: None,
        }
    }

    pub fn unknown(detail: impl Into<String>) -> Self {
        Self {
            authenticated: None,
            detail: Some(detail.into()),
        }
    }
}

#[async_trait]
pub trait ProviderAuthProbe: Send + Sync + std::fmt::Debug {
    /// `binary` is the CLI discovery selected; `env` the environment a new
    /// session would get (the active profile's config directory, for one).
    async fn probe(&self, binary: &Path, env: Option<&HashMap<String, String>>) -> AuthProbeResult;
}

/// Run `binary args…` the way a probe should: no stdin, from the home
/// directory, bounded in time and output. `Err` is the reason for the user.
pub(crate) async fn run_status_command(
    binary: &Path,
    args: &[&str],
    env: Option<&HashMap<String, String>>,
) -> Result<Output, String> {
    let mut command = tokio::process::Command::new(binary);
    command
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    if let Some(env) = env {
        command.envs(env);
    }
    if let Some(home) = dirs::home_dir() {
        command.current_dir(home);
    }
    capture_bounded(command, AUTH_PROBE_TIMEOUT)
        .await
        .map_err(|error| format!("`{}` {error}", status_command_label(binary, args)))
}

fn status_command_label(binary: &Path, args: &[&str]) -> String {
    let program = binary
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    format!("{program} {}", args.join(" "))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_status_command_reports_its_output() {
        let output = run_status_command(Path::new("/bin/echo"), &["signed", "in"], None)
            .await
            .unwrap();
        assert!(output.status.success());
        assert_eq!(String::from_utf8_lossy(&output.stdout).trim(), "signed in");
    }

    #[tokio::test]
    async fn a_missing_binary_names_the_command() {
        let error = run_status_command(Path::new("/nonexistent/claude"), &["auth", "status"], None)
            .await
            .unwrap_err();
        assert!(error.starts_with("`claude auth status`"), "{error}");
    }
}
