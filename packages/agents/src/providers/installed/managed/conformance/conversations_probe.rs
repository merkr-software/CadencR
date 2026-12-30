//! The optional `conversations` command, checked only when the package's
//! `host-integration` declares `conversationHistory`.

use std::ffi::OsString;
use std::time::Duration;

use super::{
    error, policy_error, ManagedConformanceError, ManagedConformanceErrorCode,
    ManagedConformanceRequest, ManagedProbeOutcome,
};
use crate::providers::installed::conversations::{conversations_args, parse_list, parse_missing};
use crate::providers::installed::host_integration::{
    parse_host_integration, HOST_INTEGRATION_FORMAT,
};
use crate::providers::installed::managed::process_policy::{
    capture_managed_command, managed_command, ManagedCommandOutput,
};

const COMMAND_TIMEOUT: Duration = Duration::from_secs(10);
const UNKNOWN_SESSION: &str = "cadencr-conformance-unknown-session";

/// List the empty probe workspace, then read a conversation nobody has: no
/// conversation of the user is opened.
pub(super) async fn probe_conversations(
    request: &ManagedConformanceRequest,
) -> Result<ManagedProbeOutcome, ManagedConformanceError> {
    if !declares_conversations(request).await? {
        return Ok(ManagedProbeOutcome::NotAdvertised);
    }
    let directories = [request.cwd.clone()];
    let listed = succeed(request, conversations_args("list", &directories, None)).await?;
    parse_list(&listed.stdout, &directories)
        .map_err(|reason| failed(format!("`conversations list` is invalid: {reason}")))?;

    let args = conversations_args("read", &directories, Some(UNKNOWN_SESSION));
    let read = succeed(request, args).await?;
    let missing = parse_missing(&read.stdout)
        .map_err(|reason| failed(format!("`conversations read` is invalid: {reason}")))?;
    if !missing {
        return Err(failed(
            "`conversations read` must print {\"not_found\":true} for an unknown session",
        ));
    }
    Ok(ManagedProbeOutcome::Passed)
}

/// A package without the command, or whose declaration is refused, runs with
/// the default host conventions: that never blocks its installation.
async fn declares_conversations(
    request: &ManagedConformanceRequest,
) -> Result<bool, ManagedConformanceError> {
    let args = ["host-integration", "--format", HOST_INTEGRATION_FORMAT].map(OsString::from);
    let Ok(output) = run(request, args.into()).await? else {
        return Ok(false);
    };
    Ok(output.status.success()
        && parse_host_integration(&output.stdout).is_ok_and(|it| it.conversation_history))
}

async fn succeed(
    request: &ManagedConformanceRequest,
    args: Vec<OsString>,
) -> Result<ManagedCommandOutput, ManagedConformanceError> {
    let output = run(request, args)
        .await?
        .map_err(|reason| failed(format!("`conversations` failed: {reason}")))?;
    if output.status.success() {
        return Ok(output);
    }
    Err(failed(format!(
        "`conversationHistory` is declared but `conversations` exited with {} ({} diagnostic bytes)",
        output.status,
        output.stderr.len()
    )))
}

/// The outer error refuses the package's command line itself.
async fn run(
    request: &ManagedConformanceRequest,
    args: Vec<OsString>,
) -> Result<Result<ManagedCommandOutput, String>, ManagedConformanceError> {
    let mut command = managed_command(&request.executable, &[], &request.env, &request.cwd)
        .map_err(policy_error)?;
    command.args(args).args(&request.args);
    Ok(capture_managed_command(command, COMMAND_TIMEOUT)
        .await
        .map_err(|error| error.to_string()))
}

fn failed(message: impl Into<String>) -> ManagedConformanceError {
    error(ManagedConformanceErrorCode::ConversationsFailed, message)
}
