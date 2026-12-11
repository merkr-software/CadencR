//! `codex login status` exits 0 once signed in (ChatGPT or an API key) and
//! prints "Not logged in" with exit 1 otherwise.

use std::collections::HashMap;
use std::path::Path;
use std::process::Output;

use async_trait::async_trait;

use crate::domain::agents::auth_probe::{run_status_command, AuthProbeResult, ProviderAuthProbe};
use crate::domain::agents::updates::display_tail;

#[derive(Debug)]
pub(crate) struct CodexAuthProbe;

#[async_trait]
impl ProviderAuthProbe for CodexAuthProbe {
    async fn probe(&self, binary: &Path, env: Option<&HashMap<String, String>>) -> AuthProbeResult {
        match run_status_command(binary, &["login", "status"], env).await {
            Ok(output) => from_status_output(&output),
            Err(error) => AuthProbeResult::unknown(error),
        }
    }
}

fn from_status_output(output: &Output) -> AuthProbeResult {
    if output.status.success() {
        return AuthProbeResult::known(true);
    }
    let text = format!(
        "{}\n{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    if text.to_ascii_lowercase().contains("not logged in") {
        return AuthProbeResult::known(false);
    }
    AuthProbeResult::unknown(format!(
        "`codex login status` failed ({}): {}",
        output.status,
        display_tail(&text)
    ))
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::process::ExitStatusExt as _;

    fn output(code: i32, stdout: &str, stderr: &str) -> Output {
        Output {
            status: std::process::ExitStatus::from_raw(code << 8),
            stdout: stdout.as_bytes().to_vec(),
            stderr: stderr.as_bytes().to_vec(),
        }
    }

    #[test]
    fn exit_status_and_message_decide() {
        let signed_in = output(0, "Logged in using ChatGPT\n", "");
        assert_eq!(from_status_output(&signed_in), AuthProbeResult::known(true));
        let signed_out = output(1, "", "Not logged in\n");
        assert_eq!(
            from_status_output(&signed_out),
            AuthProbeResult::known(false)
        );
    }

    #[test]
    fn another_failure_is_unknown_with_its_output() {
        let result = from_status_output(&output(2, "", "error: unrecognized subcommand"));
        assert_eq!(result.authenticated, None);
        assert!(result.detail.unwrap().contains("unrecognized subcommand"));
    }
}
