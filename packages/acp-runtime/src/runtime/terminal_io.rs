//! Capture terminal streams and report output and process status over ACP.

pub(super) use cadencr_acp::runtime::terminal_output::{
    TerminalOutput, DEFAULT_TERMINAL_OUTPUT_LIMIT,
};
use std::sync::Arc;

use serde_json::{json, Value};
use tokio::io::AsyncReadExt;
use tokio::sync::Mutex;
use tokio::task::JoinHandle;

#[derive(Clone, Debug)]
pub(super) struct ExitInfo {
    pub exit_code: Option<i32>,
    pub signal: Option<i32>,
}

pub(super) fn spawn_pumps(
    stdout: Option<tokio::process::ChildStdout>,
    stderr: Option<tokio::process::ChildStderr>,
    output: Arc<Mutex<TerminalOutput>>,
) -> Vec<JoinHandle<()>> {
    let mut handles = Vec::new();
    if let Some(stdout) = stdout {
        let output = Arc::clone(&output);
        handles.push(tokio::spawn(
            async move { pump_stream(stdout, output).await },
        ));
    }
    if let Some(stderr) = stderr {
        handles.push(tokio::spawn(
            async move { pump_stream(stderr, output).await },
        ));
    }
    handles
}

async fn pump_stream<R>(mut reader: R, output: Arc<Mutex<TerminalOutput>>)
where
    R: tokio::io::AsyncRead + Unpin,
{
    let mut buf = [0u8; 8192];
    loop {
        match reader.read(&mut buf).await {
            Ok(0) => break,
            Ok(n) => {
                let mut guard = output.lock().await;
                guard.append(&buf[..n]);
            }
            Err(_) => break,
        }
    }
}

pub(super) fn build_output_payload(text: String, truncated: bool, exit: Option<ExitInfo>) -> Value {
    let mut payload = json!({
        "output": text,
        "truncated": truncated,
    });
    if let Some(exit) = exit {
        payload["exitStatus"] = json!({
            "exitCode": exit.exit_code,
            "signal": exit.signal,
        });
    }
    payload
}

#[cfg(unix)]
pub(super) fn exit_signal(status: &std::process::ExitStatus) -> Option<i32> {
    use std::os::unix::process::ExitStatusExt;
    status.signal()
}

#[cfg(not(unix))]
pub(super) fn exit_signal(_status: &std::process::ExitStatus) -> Option<i32> {
    None
}

#[cfg(test)]
mod tests {
    use super::{build_output_payload, ExitInfo};

    #[test]
    fn build_output_payload_omits_exit_when_running() {
        let payload = build_output_payload("hello".into(), false, None);
        assert_eq!(payload["output"], "hello");
        assert_eq!(payload["truncated"], false);
        assert!(payload.get("exitStatus").is_none());
    }

    #[test]
    fn build_output_payload_includes_exit_when_known() {
        let payload = build_output_payload(
            String::new(),
            false,
            Some(ExitInfo {
                exit_code: Some(42),
                signal: None,
            }),
        );
        assert_eq!(payload["exitStatus"]["exitCode"], 42);
    }
}
