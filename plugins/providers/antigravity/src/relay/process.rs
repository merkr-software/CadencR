//! Process argument validation, `agy acp` spawning, and shutdown signals.

use std::ffi::OsString;
use std::io;
use std::path::Path;
use std::process::{ExitStatus, Stdio};
use std::time::Duration;

use cadencr_provider_sdk::ProviderError;
use tokio::process::{Child, ChildStdin, ChildStdout};

use crate::cli;

/// Enforce the connector's guardrail contract: custom provider arguments must
/// never pass flags that bypass `agy`'s permission system or sandbox.
pub(super) fn reject_incompatible_provider_args(args: &[OsString]) -> Result<(), ProviderError> {
    let mut iter = args.iter().peekable();
    while let Some(raw) = iter.next() {
        let Some(arg) = raw.to_str() else {
            continue;
        };
        let (raw_flag, inline_val) = match arg.split_once('=') {
            Some((flag, val)) => (flag, Some(val)),
            None => (arg, None),
        };
        let flag = raw_flag.to_ascii_lowercase();
        let forbidden = matches!(
            flag.as_str(),
            "-y" | "--yolo" | "--dangerously-skip-permissions"
        ) || (matches!(flag.as_str(), "--approval-mode" | "--permission-mode")
            && match inline_val {
                Some(val) => is_bypass_mode_value(val),
                None => iter
                    .peek()
                    .and_then(|next| next.to_str())
                    .filter(|next| !next.starts_with('-'))
                    .and_then(|_| iter.next()?.to_str())
                    .is_some_and(is_bypass_mode_value),
            });
        if forbidden {
            return Err(ProviderError::new(format!(
                "Antigravity provider argument `{arg}` is incompatible with connector access modes and guardrails. Use the session `Access` option instead."
            )));
        }
    }
    Ok(())
}

fn is_bypass_mode_value(value: &str) -> bool {
    matches!(
        value.to_ascii_lowercase().as_str(),
        "yolo" | "bypasspermissions" | "bypass-permissions" | "bypass_permissions"
    )
}

pub(super) fn spawn_acp_child(
    binary: &Path,
    extra_add_dirs: &[OsString],
    args: &[OsString],
) -> Result<(Child, ChildStdin, ChildStdout), ProviderError> {
    let mut command = cli::command(binary);
    command
        .arg("acp")
        .args(extra_add_dirs)
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit());
    // Inherit the service's managed process group, so host shutdown also
    // reaches agy and its workers if the connector itself cannot respond.
    let mut child = command.spawn().map_err(|error| {
        ProviderError::new(format!(
            "Could not start Antigravity CLI (`agy acp`): {error}"
        ))
    })?;
    let (Some(child_input), Some(child_output)) = (child.stdin.take(), child.stdout.take()) else {
        return Err(ProviderError::new(
            "Antigravity CLI stdio pipes were unavailable.",
        ));
    };
    Ok((child, child_input, child_output))
}

pub(super) async fn stop_child(child: &mut Child, grace: Duration) -> io::Result<ExitStatus> {
    // Closing stdin lets agy save session state and exit normally.
    match tokio::time::timeout(grace, child.wait()).await {
        Ok(result) => result,
        Err(_) => {
            child.kill().await?;
            child.wait().await
        }
    }
}

#[cfg(unix)]
pub(super) async fn stop_signal() -> io::Result<()> {
    use tokio::signal::unix::{signal, SignalKind};
    let mut terminate = signal(SignalKind::terminate())?;
    let mut interrupt = signal(SignalKind::interrupt())?;
    tokio::select! {
        _ = terminate.recv() => (),
        _ = interrupt.recv() => (),
    }
    Ok(())
}

#[cfg(not(unix))]
pub(super) async fn stop_signal() -> io::Result<()> {
    tokio::signal::ctrl_c().await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_permission_bypass_provider_arguments() {
        for forbidden in [
            vec!["--dangerously-skip-permissions"],
            vec!["--dangerously-skip-permissions=true"],
            vec!["-y"],
            vec!["--yolo"],
            vec!["--yolo=1"],
            vec!["--approval-mode=yolo"],
            vec!["--approval-mode", "yolo"],
            vec!["--approval-mode", "bypassPermissions"],
            vec!["--approval-mode=bypass_permissions"],
            vec!["--permission-mode", "bypassPermissions"],
            vec!["--permission-mode=bypassPermissions"],
            vec!["--permission-mode=bypass-permissions"],
            vec!["--permission-mode", "--yolo"],
            vec!["--approval-mode", "-y"],
        ] {
            let os_args: Vec<OsString> = forbidden.iter().map(OsString::from).collect();
            assert!(
                reject_incompatible_provider_args(&os_args).is_err(),
                "{forbidden:?}"
            );
        }
        for allowed in [
            vec!["--add-dir", "/tmp/work"],
            vec!["--gemini_dir=.gemini"],
            vec!["--permission-mode", "default"],
            vec!["--approval-mode", "auto"],
        ] {
            let os_args: Vec<OsString> = allowed.iter().map(OsString::from).collect();
            assert!(
                reject_incompatible_provider_args(&os_args).is_ok(),
                "{allowed:?}"
            );
        }
    }
}
