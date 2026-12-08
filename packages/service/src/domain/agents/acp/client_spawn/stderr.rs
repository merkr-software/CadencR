//! The agent's stderr: read line by line, bounded, logged as the provider's
//! policy allows, and its last lines kept (masked) for the error that
//! reports the process's death.

use std::sync::Arc;

use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncRead, BufReader};
use tokio::sync::watch;
use tokio::task::JoinHandle;

use crate::domain::agents::acp::client::AcpStderrPolicy;
use crate::domain::agents::acp::error::AcpError;
use crate::domain::agents::acp::process_exit::StderrTail;
use crate::shared::cli_stderr;

/// Lines of a redacted provider's stderr logged per process; the rest are
/// only counted, and the count is logged when stderr closes.
const MAX_LOGGED_LINES: usize = 20;

pub(super) fn spawn_stderr_reader<R>(
    stderr: R,
    max_line_bytes: usize,
    policy: AcpStderrPolicy,
    tail: Arc<watch::Sender<StderrTail>>,
) -> JoinHandle<()>
where
    R: AsyncRead + Send + Unpin + 'static,
{
    tokio::spawn(async move {
        let mut reader = BufReader::new(stderr);
        let mut log = StderrLog::new(policy);
        loop {
            match read_bounded_line(&mut reader, max_line_bytes).await {
                Ok(Some(line)) => {
                    if let Some(kept) = log.record(&line) {
                        // Read once, at the agent's death: no one to wake.
                        tail.send_if_modified(|tail| {
                            tail.push(kept);
                            false
                        });
                    }
                }
                Ok(None) => break,
                Err(error) => {
                    tracing::warn!(%error, "ACP stderr read failed");
                    break;
                }
            }
        }
        log.finish();
        tail.send_modify(StderrTail::close);
    })
}

/// What reaches the service log, per policy.
struct StderrLog {
    policy: AcpStderrPolicy,
    /// Masked in what any policy keeps: a redacted provider's own values,
    /// and the credentials this process passes down to every child.
    secrets: Vec<String>,
    logged: usize,
    skipped: usize,
}

impl StderrLog {
    fn new(policy: AcpStderrPolicy) -> Self {
        let secrets = match &policy {
            AcpStderrPolicy::Redacted { secrets, .. } => secrets.clone(),
            AcpStderrPolicy::Log | AcpStderrPolicy::Discard => {
                cli_stderr::secret_values(std::iter::empty())
            }
        };
        Self {
            policy,
            secrets,
            logged: 0,
            skipped: 0,
        }
    }

    /// Log `line` as the policy allows; the masked line the tail keeps, if
    /// any (a discarding policy keeps nothing).
    fn record(&mut self, line: &str) -> Option<String> {
        match &self.policy {
            AcpStderrPolicy::Discard => None,
            AcpStderrPolicy::Log => {
                tracing::warn!(target: "acp", "{line}");
                Some(cli_stderr::mask(line, &self.secrets))
            }
            AcpStderrPolicy::Redacted { provider, .. } => {
                let masked = cli_stderr::mask(line, &self.secrets);
                if self.logged < MAX_LOGGED_LINES {
                    self.logged += 1;
                    tracing::warn!(target: "acp", provider = %provider, "{masked}");
                } else {
                    self.skipped += 1;
                }
                Some(masked)
            }
        }
    }

    fn finish(self) {
        if let AcpStderrPolicy::Redacted { provider, .. } = &self.policy {
            if self.skipped > 0 {
                tracing::warn!(
                    target: "acp",
                    provider = %provider,
                    skipped = self.skipped,
                    "further agent stderr lines were not logged"
                );
            }
        }
    }
}

async fn read_bounded_line<R>(
    reader: &mut R,
    max_line_bytes: usize,
) -> Result<Option<String>, AcpError>
where
    R: AsyncBufRead + Unpin,
{
    let mut line = Vec::new();
    loop {
        let available = reader.fill_buf().await?;
        if available.is_empty() {
            if line.is_empty() {
                return Ok(None);
            }
            break;
        }

        let newline = available.iter().position(|byte| *byte == b'\n');
        let take = newline.map_or(available.len(), |index| index + 1);
        if line.len().saturating_add(take) > max_line_bytes {
            reader.consume(take);
            return Err(AcpError::Protocol(format!(
                "ACP line exceeded {max_line_bytes} bytes"
            )));
        }
        line.extend_from_slice(&available[..take]);
        reader.consume(take);
        if newline.is_some() {
            break;
        }
    }
    while matches!(line.last(), Some(b'\n' | b'\r')) {
        line.pop();
    }
    Ok(Some(String::from_utf8_lossy(&line).to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn redacted() -> AcpStderrPolicy {
        AcpStderrPolicy::Redacted {
            provider: "acme".into(),
            secrets: vec!["sk-SYNTH-SECRET".into()],
        }
    }

    #[test]
    fn a_redacted_provider_keeps_masked_lines_and_logs_a_bounded_number() {
        let mut log = StderrLog::new(redacted());
        let kept = log.record("auth failed for sk-SYNTH-SECRET").unwrap();
        assert!(!kept.contains("SYNTH-SECRET"), "{kept}");
        for _ in 0..MAX_LOGGED_LINES + 5 {
            log.record("noise");
        }
        assert_eq!(log.logged, MAX_LOGGED_LINES);
        assert_eq!(log.skipped, 6);
    }

    #[test]
    fn a_discarding_policy_keeps_nothing() {
        let mut log = StderrLog::new(AcpStderrPolicy::Discard);
        assert!(log.record("anything").is_none());
    }

    #[tokio::test]
    async fn the_tail_holds_the_last_lines_the_agent_wrote() {
        let tail = Arc::new(watch::Sender::new(StderrTail::default()));
        let input: &[u8] = b"first\nsecond sk-SYNTH-SECRET\n";
        spawn_stderr_reader(input, 1024, redacted(), Arc::clone(&tail))
            .await
            .unwrap();
        assert!(tail.borrow().is_closed(), "EOF closes the tail");
        let lines = tail.borrow().lines();
        assert_eq!(lines, ["first", "second •••"]);
    }
}
