//! A bounded provider command whose output is handed over while it runs: a
//! transcript outgrows the 1 MiB the other one-shot commands may print, and
//! need not be held twice.

use std::ffi::OsString;
use std::process::{ExitStatus, Stdio};
use std::time::Duration;

use tokio::io::{AsyncRead, AsyncReadExt};
use tokio::process::{Child, ChildStdout};

use crate::acp::process_tree::ProcessTreeControl;
use crate::provider_processes::{ProviderProcess, ProviderProcessScope};
use crate::providers::installed::installation::LocalExecutable;
use crate::providers::installed::provider_command::prepare_provider_command;
use crate::shared::process_group::KillGroupOnDrop;

const TERMINATION_GRACE: Duration = Duration::from_secs(1);

#[derive(Debug, Clone, Copy)]
pub(super) struct Limits {
    pub(super) timeout: Duration,
    pub(super) max_bytes: usize,
}

/// Run `executable` with `args`, stdin closed, from the user's home directory,
/// and give each part of its stdout to `sink`. Past either limit the whole
/// process tree is stopped and the run fails: nothing is truncated. The
/// message completes "provider `x` command ".
pub(super) async fn run(
    executable: &LocalExecutable,
    args: &[OsString],
    limits: Limits,
    sink: &mut (dyn FnMut(&[u8]) + Send),
) -> Result<ExitStatus, String> {
    let cwd = dirs::home_dir().unwrap_or_else(std::env::temp_dir);
    let prepared = prepare_provider_command(executable, args, &cwd, None, None)
        .await
        .map_err(|error| format!("could not be prepared: {error}"))?;
    let mut command = prepared.command;
    command
        .env_remove("CADENCR_PASSIVE_DISCOVERY")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    let tree = ProcessTreeControl::prepare(&mut command, prepared.process_tree_policy)
        .map_err(|error| format!("could not be contained: {error}"))?;
    let mut child = command
        .spawn()
        .map_err(|error| format!("could not start: {error}"))?;
    let pid = child.id();
    let _registration =
        pid.map(|pid| ProviderProcess::register(pid, ProviderProcessScope::CommandTree));
    // Covers a caller that goes away mid-run.
    let mut group = KillGroupOnDrop::new(pid);

    let outcome = match tree.attach(&child) {
        Ok(()) => collect(&mut child, limits, sink).await,
        Err(error) => Err(format!("could not be contained: {error}")),
    };
    // A command that exited is reaped, even when a child of its own held the
    // output open until the deadline.
    let stopped = if child.id().is_none() {
        group.disarm();
        tree.cleanup_after_exit(pid).await
    } else {
        let stopped = tree.terminate(&mut child, TERMINATION_GRACE).await;
        if stopped.is_ok() {
            group.disarm();
        }
        stopped.map(drop)
    };
    let status = outcome?;
    stopped.map_err(|error| format!("left processes behind: {error}"))?;
    Ok(status)
}

async fn collect(
    child: &mut Child,
    limits: Limits,
    sink: &mut (dyn FnMut(&[u8]) + Send),
) -> Result<ExitStatus, String> {
    let stdout = child.stdout.take().ok_or("stdout was unavailable")?;
    let stderr = child.stderr.take().ok_or("stderr was unavailable")?;
    let run = async {
        let ((), (), status) = tokio::try_join!(
            read_stdout(stdout, limits.max_bytes, sink),
            drain(stderr),
            async {
                let status = child.wait().await;
                status.map_err(|error| format!("could not be waited for: {error}"))
            },
        )?;
        Ok(status)
    };
    tokio::time::timeout(limits.timeout, run)
        .await
        .unwrap_or_else(|_| {
            Err(format!(
                "timed out after {} seconds",
                limits.timeout.as_secs()
            ))
        })
}

async fn read_stdout(
    mut stdout: ChildStdout,
    max_bytes: usize,
    sink: &mut (dyn FnMut(&[u8]) + Send),
) -> Result<(), String> {
    let mut buffer = vec![0_u8; 64 * 1024];
    let mut received = 0_usize;
    loop {
        let count = read(&mut stdout, &mut buffer).await?;
        if count == 0 {
            return Ok(());
        }
        received += count;
        if received > max_bytes {
            return Err(format!(
                "printed more than {} MiB",
                max_bytes / (1024 * 1024)
            ));
        }
        sink(&buffer[..count]);
    }
}

/// Diagnostics may hold credentials: read so the command never blocks on
/// them, and dropped.
async fn drain(mut stderr: impl AsyncRead + Unpin) -> Result<(), String> {
    let mut buffer = vec![0_u8; 8 * 1024];
    while read(&mut stderr, &mut buffer).await? > 0 {}
    Ok(())
}

async fn read(pipe: &mut (impl AsyncRead + Unpin), buffer: &mut [u8]) -> Result<usize, String> {
    pipe.read(buffer)
        .await
        .map_err(|error| format!("output could not be read: {error}"))
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::providers::installed::test_fixtures::write_script;
    use crate::shared::test_processes::{wait_for_published_pid, wait_until_gone, KillOnDrop};

    fn executable(directory: &std::path::Path, body: &str) -> LocalExecutable {
        LocalExecutable {
            command: write_script(directory, "provider", &format!("#!/bin/sh\n{body}\n")),
            args: Vec::new(),
            env: Default::default(),
        }
    }

    fn limits(timeout: Duration, max_bytes: usize) -> Limits {
        Limits { timeout, max_bytes }
    }

    #[tokio::test]
    async fn hands_over_a_large_output_whole_and_refuses_one_past_the_limit() {
        let directory = tempfile::tempdir().unwrap();
        let provider = executable(
            directory.path(),
            "yes diagnostics | head -c 2000000 >&2; yes 1234567 | head -c 3000000",
        );
        let mut received = 0;
        let mut count = |part: &[u8]| received += part.len();
        let status = run(
            &provider,
            &[],
            limits(Duration::from_secs(20), 4 * 1024 * 1024),
            &mut count,
        )
        .await
        .unwrap();
        assert!(status.success());
        assert_eq!(received, 3_000_000);

        let error = run(
            &provider,
            &[],
            limits(Duration::from_secs(20), 2 * 1024 * 1024),
            &mut |_| {},
        )
        .await
        .unwrap_err();
        assert_eq!(error, "printed more than 2 MiB");
    }

    #[tokio::test]
    async fn neither_a_timeout_nor_an_abandoned_run_leaves_a_process() {
        for abandoned in [false, true] {
            let directory = tempfile::tempdir().unwrap();
            let ready = directory.path().join("child");
            let provider = executable(
                directory.path(),
                &format!("sleep 60 & echo $! > '{}'; wait", ready.display()),
            );
            let _cleanup = KillOnDrop::default().group_of_pid_in(&ready);
            let timeout = Duration::from_secs(if abandoned { 60 } else { 2 });
            let running = tokio::spawn(async move {
                run(&provider, &[], limits(timeout, 1024), &mut |_| {}).await
            });
            let child = wait_for_published_pid(&ready, Duration::from_secs(20))
                .await
                .expect("the provider never started its child");
            if abandoned {
                running.abort();
                assert!(running.await.unwrap_err().is_cancelled());
            } else {
                let error = running.await.unwrap().unwrap_err();
                assert_eq!(error, "timed out after 2 seconds");
            }
            assert!(
                wait_until_gone(child, Duration::from_secs(10)).await,
                "the child outlived the run (abandoned: {abandoned})"
            );
        }
    }
}
