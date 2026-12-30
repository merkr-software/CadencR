//! Bounded one-shot provider subcommands (`models`, `updates`, `update`): the
//! runtime command plus a reserved subcommand, a hard timeout, a 1 MiB output
//! cap, and the managed process policy for managed packages.

use std::ffi::OsString;
use std::path::Path;
use std::process::{ExitStatus, Stdio};
use std::time::Duration;

use serde::Deserialize;

use super::installation::LocalExecutable;
use super::managed::process_policy::{capture_managed_command_with_spawn, ManagedCommandOutput};
use super::provider_command::{prepare_provider_command, PreparedProviderCommand};
use crate::acp::AcpProcessTreePolicy;
use crate::provider_processes::{ProviderProcess, ProviderProcessScope};
use crate::shared::bounded_command::{capture_bounded_with_spawn, BoundedCommandError};
use crate::updates::display_tail;

/// Failure fragment; callers prefix it with the command they ran, e.g.
/// "provider model discovery " + "timed out after 10 seconds".
pub(super) type CommandCaptureError = BoundedCommandError;

/// Rust's exit code for a panic.
const PANIC_EXIT_CODE: i32 = 101;

/// What the non-zero exit of an optional command means. Stderr may hold
/// credentials and is never surfaced.
pub(super) enum CommandFailure {
    /// The package reported it, as stdout `{"message"}`.
    Reported(String),
    /// Killed by a signal, or a Rust panic: not the "unsupported" answer.
    Crashed(ExitStatus),
    /// The package predates the command.
    Unsupported,
}

impl CommandFailure {
    pub(super) fn of(output: &ManagedCommandOutput) -> Self {
        Self::of_exit(output.status, &output.stdout)
    }

    pub(super) fn of_exit(status: ExitStatus, stdout: &[u8]) -> Self {
        match (parse_message(stdout), status.code()) {
            (Some(message), _) => Self::Reported(message),
            (None, None | Some(PANIC_EXIT_CODE)) => Self::Crashed(status),
            (None, Some(_)) => Self::Unsupported,
        }
    }
}

/// Optional `{"message": "..."}` printed by `update`, or by any optional
/// command (`updates`, `update`, `slash-commands`) when it fails.
pub(super) fn parse_message(stdout: &[u8]) -> Option<String> {
    #[derive(Deserialize)]
    struct WireMessage {
        message: Option<String>,
    }
    let message = serde_json::from_slice::<WireMessage>(stdout)
        .ok()?
        .message?;
    let message = display_tail(&message);
    (!message.is_empty()).then_some(message)
}

/// Prepare `executable` with `args` appended and capture its output. stdin is
/// closed: these commands never prompt.
pub(super) async fn run_provider_subcommand(
    executable: &LocalExecutable,
    args: &[OsString],
    cwd: &Path,
    timeout: Duration,
) -> Result<ManagedCommandOutput, CommandCaptureError> {
    run_subcommand(executable, args, cwd, timeout, false).await
}

pub(super) async fn run_subcommand(
    executable: &LocalExecutable,
    args: &[OsString],
    cwd: &Path,
    timeout: Duration,
    passive: bool,
) -> Result<ManagedCommandOutput, CommandCaptureError> {
    let PreparedProviderCommand {
        mut command,
        process_tree_policy,
    } = prepare_provider_command(executable, args, cwd, None, None)
        .await
        .map_err(|error| CommandCaptureError::new(format!("could not be prepared: {error}")))?;
    // Set after managed environment filtering. A descriptor cannot override
    // the host's decision to request a passive catalog.
    if passive {
        command.env("CADENCR_PASSIVE_DISCOVERY", "1");
    } else {
        command.env_remove("CADENCR_PASSIVE_DISCOVERY");
    }
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    let is_managed = matches!(process_tree_policy, AcpProcessTreePolicy::Isolated(_));
    capture_provider_command(command, is_managed, timeout).await
}

pub(super) async fn capture_provider_command(
    command: tokio::process::Command,
    is_managed: bool,
    timeout: Duration,
) -> Result<ManagedCommandOutput, CommandCaptureError> {
    let register = |pid| ProviderProcess::register(pid, ProviderProcessScope::CommandTree);
    if is_managed {
        return capture_managed_command_with_spawn(command, timeout, register)
            .await
            .map_err(|error| CommandCaptureError::new(format!("failed: {error}")));
    }
    let output = capture_bounded_with_spawn(command, timeout, register).await?;
    Ok(ManagedCommandOutput {
        status: output.status,
        stdout: output.stdout,
        stderr: output.stderr,
    })
}

#[cfg(test)]
mod tests {
    use super::parse_message;

    #[test]
    fn update_messages_are_bounded_plain_text() {
        assert_eq!(
            parse_message(br#"{"message":"  Installed pi 2.0\n"}"#).as_deref(),
            Some("Installed pi 2.0")
        );
        assert_eq!(parse_message(b"not json"), None);
        assert_eq!(parse_message(br#"{"message":"   "}"#), None);
    }
}
