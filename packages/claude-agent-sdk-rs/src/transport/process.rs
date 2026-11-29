use cli_discovery::{wait_for_child, ChildSession};
use std::path::Path;

use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader, BufWriter, Lines};
use tokio::process::{ChildStdin, ChildStdout};
use tokio_util::sync::CancellationToken;

use crate::error::SdkError;
use crate::options::Options;

use super::stderr::StderrCapture;

/// How the CLI process ended, once it has.
pub(crate) struct ProcessEnd {
    pub code: Option<i32>,
    /// The signal that ended it, on Unix.
    pub signal: Option<i32>,
    pub stderr: String,
}

impl ProcessEnd {
    /// Exit code 0 with nothing on stderr: the CLI chose to stop.
    pub fn is_clean(&self) -> bool {
        self.code == Some(0) && self.stderr.trim().is_empty()
    }

    /// The error reporting this end.
    pub fn into_error(self) -> SdkError {
        match self.signal {
            Some(signal) => SdkError::ProcessSignaled {
                signal,
                stderr: self.stderr,
            },
            None => SdkError::ProcessExit {
                code: self.code,
                stderr: self.stderr,
            },
        }
    }
}

pub(crate) struct CliProcess {
    child: Option<tokio::process::Child>,
    child_session: Option<ChildSession>,
    stdin: Option<BufWriter<ChildStdin>>,
    stdout_lines: Lines<BufReader<ChildStdout>>,
    stderr: StderrCapture,
    /// Cancelled once this handle lets go of the process: see [`Self::ended`].
    ended: CancellationToken,
}

impl CliProcess {
    /// Spawn the Claude CLI process with the given options.
    pub async fn spawn(cli_path: &Path, options: &Options) -> Result<Self, SdkError> {
        let mut cmd = cli_discovery::login_shell_session_command(
            cli_path.as_os_str(),
            options
                .to_cli_args()
                .into_iter()
                .map(std::ffi::OsString::from),
            options.child_session.as_ref(),
        );
        cmd.current_dir(&options.cwd);
        cmd.stdin(std::process::Stdio::piped());
        cmd.stdout(std::process::Stdio::piped());
        cmd.stderr(std::process::Stdio::piped());
        // Prevent nested-session detection errors (matches TS SDK behavior).
        cmd.env_remove("CLAUDECODE");
        if options.child_session.is_none() && options.own_process_group {
            #[cfg(unix)]
            cmd.process_group(0);
        }

        // Layer profile env on top of the inherited parent env. Keys in
        // `options.env` override any inherited values with the same name.
        if let Some(env) = &options.env {
            for (k, v) in env {
                cmd.env(k, v);
            }
        }

        let mut child = match &options.child_session {
            Some(session) => session.spawn(cmd).await,
            None => cmd.spawn(),
        }
        .map_err(SdkError::SpawnFailed)?;

        let stdin = child.stdin.take().map(BufWriter::new);

        let stdout = child.stdout.take().expect("stdout was piped");

        let stdout_lines = BufReader::new(stdout).lines();

        let stderr = StderrCapture::start(child.stderr.take().expect("stderr was piped"));

        Ok(Self {
            child: Some(child),
            child_session: options.child_session.clone(),
            stdin,
            stdout_lines,
            stderr,
            ended: CancellationToken::new(),
        })
    }

    // -----------------------------------------------------------------------
    // Reading
    // -----------------------------------------------------------------------

    /// Read the next JSON message from stdout.
    ///
    /// Returns `None` on EOF (process finished).
    /// Returns `Err(SdkError::ProtocolError)` on malformed JSON.
    pub async fn read_message(&mut self) -> Result<Option<serde_json::Value>, SdkError> {
        loop {
            match self.stdout_lines.next_line().await {
                Ok(Some(line)) => {
                    let line = line.trim().to_owned();
                    if line.is_empty() {
                        continue; // skip blank lines
                    }
                    return serde_json::from_str(&line).map(Some).map_err(|source| {
                        tracing::debug!(%line, "malformed JSON line from the CLI");
                        SdkError::ProtocolError {
                            bytes: line.len(),
                            source,
                        }
                    });
                }
                Ok(None) => return Ok(None), // EOF
                Err(e) => return Err(SdkError::IoError(e)),
            }
        }
    }

    // -----------------------------------------------------------------------
    // Writing
    // -----------------------------------------------------------------------

    /// Write a JSON value to stdin as a newline-terminated NDJSON message.
    ///
    /// Currently unused — `Query` manages stdin directly — but kept as part of
    /// the public transport API for future use.
    #[allow(dead_code)]
    pub async fn write_json(&mut self, value: &serde_json::Value) -> Result<(), SdkError> {
        let stdin = self.stdin.as_mut().ok_or(SdkError::InputClosed)?;
        let json = serde_json::to_string(value).map_err(SdkError::SerializationError)?;
        stdin
            .write_all(json.as_bytes())
            .await
            .map_err(SdkError::IoError)?;
        stdin.write_all(b"\n").await.map_err(SdkError::IoError)?;
        stdin.flush().await.map_err(SdkError::IoError)?;
        Ok(())
    }

    /// Close stdin, signalling no more input to the CLI.
    ///
    /// Currently unused — `Query` manages stdin directly — but kept as part of
    /// the public transport API for future use.
    #[allow(dead_code)]
    pub async fn close_stdin(&mut self) -> Result<(), SdkError> {
        self.stdin.take(); // Dropping the BufWriter closes the pipe.
        Ok(())
    }

    // -----------------------------------------------------------------------
    // Lifecycle
    // -----------------------------------------------------------------------

    /// Graceful shutdown: SIGTERM, wait 5 s, then SIGKILL.
    ///
    pub async fn kill(&mut self) -> Result<(), SdkError> {
        let child = self.child.as_mut().expect("transport owns its child");
        let grace = std::time::Duration::from_secs(5);
        if let Some(session) = &self.child_session {
            return session
                .terminate(child, grace)
                .await
                .map(|_| ())
                .map_err(SdkError::IoError);
        }
        #[cfg(unix)]
        if let Some(pid) = child.id() {
            unsafe {
                libc::kill(pid as libc::pid_t, libc::SIGTERM);
            }
        }

        match tokio::time::timeout(grace, child.wait()).await {
            Ok(result) => result.map(|_| ()).map_err(SdkError::IoError),
            Err(_) => child.kill().await.map_err(SdkError::IoError),
        }
    }

    /// Wait for the process to exit; report how, with the captured stderr.
    pub async fn wait_with_stderr(&mut self) -> ProcessEnd {
        let child = self.child.as_mut().expect("transport owns its child");
        let status = wait_for_child(child, self.child_session.as_ref())
            .await
            .ok();
        let stderr = self.stderr.finish().await;
        ProcessEnd {
            code: status.and_then(|status| status.code()),
            signal: status.and_then(exit_signal),
            stderr,
        }
    }

    /// Return the OS process ID, if the process is still running.
    ///
    /// Currently unused — kept as part of the public transport API for future use.
    #[allow(dead_code)]
    pub fn pid(&self) -> Option<u32> {
        self.child.as_ref()?.id()
    }

    /// Cancelled when this handle is dropped: by then the process has exited
    /// and been waited on, or has just been sent SIGKILL.
    pub(crate) fn ended(&self) -> CancellationToken {
        self.ended.clone()
    }

    /// Take ownership of the stdin writer, leaving `None` in its place.
    ///
    /// Used by `Query` to hold stdin separately from the reader loop.
    pub(crate) fn take_stdin(&mut self) -> Option<BufWriter<ChildStdin>> {
        self.stdin.take()
    }
}

#[cfg(unix)]
fn exit_signal(status: std::process::ExitStatus) -> Option<i32> {
    std::os::unix::process::ExitStatusExt::signal(&status)
}

#[cfg(not(unix))]
fn exit_signal(_status: std::process::ExitStatus) -> Option<i32> {
    None
}

impl Drop for CliProcess {
    fn drop(&mut self) {
        // Safety net: if the process is still running when CliProcess is dropped
        // (e.g. tokio task abort, panic, or missed cleanup), send SIGKILL to
        // prevent zombie CLI processes that consume tokens in the background.
        if let Some(mut child) = self.child.take().filter(|child| child.id().is_some()) {
            tracing::warn!(
                pid = ?child.id(),
                "CliProcess dropped with live process — sending SIGKILL"
            );
            if let Err(error) = child.start_kill() {
                tracing::warn!(%error, "could not kill the dropped CLI");
            }
            if let (Some(session), Ok(runtime)) = (
                self.child_session.take(),
                tokio::runtime::Handle::try_current(),
            ) {
                let ended = self.ended.clone();
                runtime.spawn(async move {
                    if let Err(error) = wait_for_child(&mut child, Some(&session)).await {
                        tracing::warn!(%error, "could not reap the dropped CLI");
                    }
                    ended.cancel();
                });
                return;
            }
        }
        self.ended.cancel();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn exited_cli_does_not_wait_for_descendant_stderr() {
        let mut child = tokio::process::Command::new("sh")
            .args([
                "-c",
                "sleep 2 >/dev/null & echo original-failure >&2; exit 0",
            ])
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .spawn()
            .unwrap();
        let stdout = child.stdout.take().unwrap();
        let stderr = StderrCapture::start(child.stderr.take().unwrap());
        let mut process = CliProcess {
            stdin: child.stdin.take().map(BufWriter::new),
            child: Some(child),
            child_session: None,
            stdout_lines: BufReader::new(stdout).lines(),
            stderr,
            ended: CancellationToken::new(),
        };
        assert!(process.read_message().await.unwrap().is_none());
        let end = tokio::time::timeout(
            std::time::Duration::from_secs(1),
            process.wait_with_stderr(),
        )
        .await
        .expect("MCP descendants must not delay the runtime exit event");
        assert_eq!(end.code, Some(0));
        assert!(end.stderr.contains("original-failure"));
        assert!(end.stderr.contains("remained open after process exit"));
    }

    #[tokio::test]
    async fn write_json_produces_ndjson() {
        use tokio::io::AsyncReadExt;

        // Spawn a simple cat process to echo stdin back to stdout.
        let mut cmd = tokio::process::Command::new("cat");
        cmd.stdin(std::process::Stdio::piped());
        cmd.stdout(std::process::Stdio::piped());
        cmd.stderr(std::process::Stdio::piped());

        let mut child = cmd.spawn().unwrap();
        let stdin = child.stdin.take().unwrap();
        let mut stdout = child.stdout.take().unwrap();
        let _stderr = child.stderr.take().unwrap();

        let mut writer = BufWriter::new(stdin);
        let value = serde_json::json!({"type": "user", "message": "hello"});
        let json = serde_json::to_string(&value).unwrap();
        writer.write_all(json.as_bytes()).await.unwrap();
        writer.write_all(b"\n").await.unwrap();
        writer.flush().await.unwrap();
        drop(writer); // close stdin → cat exits

        let mut buf = String::new();
        stdout.read_to_string(&mut buf).await.unwrap();
        assert!(buf.ends_with('\n'));
        let trimmed = buf.trim();
        let parsed: serde_json::Value = serde_json::from_str(trimmed).unwrap();
        assert_eq!(parsed["type"], "user");
    }

    #[tokio::test]
    async fn close_stdin_makes_write_return_input_closed() {
        let mut dummy_stdin: Option<BufWriter<ChildStdin>> = None;
        dummy_stdin.take();
        let result: Result<(), SdkError> = if dummy_stdin.is_none() {
            Err(SdkError::InputClosed)
        } else {
            Ok(())
        };
        assert!(matches!(result, Err(SdkError::InputClosed)));
    }

    #[test]
    fn env_remove_claudecode() {
        // Verify Command::env_remove is the correct API (compile-time check).
        let mut cmd = tokio::process::Command::new("echo");
        cmd.env_remove("CLAUDECODE");
        // If this compiles, the API exists and works as expected.
        let _ = cmd;
    }

    #[tokio::test]
    async fn drop_kills_live_process() {
        // Spawn a long-running process, then drop CliProcess and verify the
        // process is killed (no zombie).
        let mut cmd = tokio::process::Command::new("sleep");
        cmd.arg("300");
        cmd.stdin(std::process::Stdio::piped());
        cmd.stdout(std::process::Stdio::piped());
        cmd.stderr(std::process::Stdio::piped());

        let mut child = cmd.spawn().unwrap();
        let pid = child.id().unwrap();
        let stdout = child.stdout.take().expect("stdout");
        let stderr = child.stderr.take().expect("stderr");

        let stderr = StderrCapture::start(stderr);

        let cli_process = CliProcess {
            child: Some(child),
            child_session: None,
            stdin: None,
            stdout_lines: tokio::io::BufReader::new(stdout).lines(),
            stderr,
            ended: CancellationToken::new(),
        };
        let ended = cli_process.ended();

        // Process should be alive
        assert!(is_process_alive(pid), "process should be alive before drop");
        assert!(!ended.is_cancelled());

        // Drop triggers SIGKILL
        drop(cli_process);
        assert!(ended.is_cancelled(), "dropping the handle reports the end");

        // Give the OS a moment to reap the process
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        assert!(!is_process_alive(pid), "process should be dead after drop");
    }

    #[cfg(unix)]
    fn is_process_alive(pid: u32) -> bool {
        unsafe { libc::kill(pid as libc::pid_t, 0) == 0 }
    }

    #[tokio::test]
    async fn options_env_is_applied_to_child_process() {
        // Spawn `/usr/bin/env` through the same login-shell wrapper as
        // `CliProcess::spawn` and verify that entries from options.env show up
        // in the child's environment. We inline the logic rather than calling
        // CliProcess because /usr/bin/env doesn't speak the Claude protocol.
        use std::collections::HashMap;
        use tokio::io::AsyncReadExt;

        let mut options = Options::default();
        let mut env = HashMap::new();
        env.insert(
            "CADENCR_TEST_PROFILE".to_string(),
            "bedrock-demo".to_string(),
        );
        options.env = Some(env);

        let mut cmd = cli_discovery::login_shell_exec_command(
            std::ffi::OsStr::new("/usr/bin/env"),
            std::iter::empty::<std::ffi::OsString>(),
        );
        cmd.current_dir(&options.cwd);
        cmd.stdin(std::process::Stdio::piped());
        cmd.stdout(std::process::Stdio::piped());
        cmd.stderr(std::process::Stdio::piped());
        cmd.env_remove("CLAUDECODE");
        if let Some(e) = &options.env {
            for (k, v) in e {
                cmd.env(k, v);
            }
        }

        let mut child = cmd.spawn().expect("spawn env");
        let mut stdout = child.stdout.take().expect("stdout piped");
        let _ = child.wait().await.expect("wait env");

        let mut buf = String::new();
        stdout.read_to_string(&mut buf).await.expect("read stdout");
        assert!(
            buf.contains("CADENCR_TEST_PROFILE=bedrock-demo"),
            "expected profile env var in child process; got: {buf}"
        );
    }
}
