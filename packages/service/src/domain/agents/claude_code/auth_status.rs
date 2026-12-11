//! `claude auth status` prints JSON whose `loggedIn` says whether the CLI,
//! under the config directory it runs with, holds a login or an API key.

use std::collections::HashMap;
use std::path::Path;

use async_trait::async_trait;

use crate::domain::agents::auth_probe::{run_status_command, AuthProbeResult, ProviderAuthProbe};

#[derive(Debug)]
pub(crate) struct ClaudeAuthProbe;

#[async_trait]
impl ProviderAuthProbe for ClaudeAuthProbe {
    async fn probe(&self, binary: &Path, env: Option<&HashMap<String, String>>) -> AuthProbeResult {
        match run_status_command(binary, &["auth", "status"], env).await {
            Ok(output) => from_status_output(&output.stdout),
            Err(error) => AuthProbeResult::unknown(error),
        }
    }
}

/// Exits non-zero when signed out, so only the JSON decides. A CLI too old
/// for the subcommand prints no JSON: unknown.
fn from_status_output(stdout: &[u8]) -> AuthProbeResult {
    let logged_in = serde_json::from_slice::<serde_json::Value>(stdout)
        .ok()
        .and_then(|status| status.get("loggedIn").and_then(serde_json::Value::as_bool));
    match logged_in {
        Some(logged_in) => AuthProbeResult::known(logged_in),
        None => AuthProbeResult::unknown(
            "`claude auth status` gave no login state; update Claude Code to see it",
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_login_flag_decides() {
        let signed_in = br#"{"loggedIn": true, "authMethod": "claude.ai"}"#;
        assert_eq!(from_status_output(signed_in), AuthProbeResult::known(true));
        let signed_out = br#"{"loggedIn": false, "authMethod": "none"}"#;
        assert_eq!(
            from_status_output(signed_out),
            AuthProbeResult::known(false)
        );
    }

    #[test]
    fn output_without_the_flag_is_unknown() {
        for stdout in [
            &b"error: unknown command 'auth'"[..],
            br#"{"authMethod":"none"}"#,
        ] {
            let result = from_status_output(stdout);
            assert_eq!(result.authenticated, None);
            assert!(result.detail.is_some());
        }
    }
}
