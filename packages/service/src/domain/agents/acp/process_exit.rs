//! How an ACP agent process ended, and what its stderr said last: the
//! reaper records the exit before it reports `ProcessExited`, so whoever
//! sees the transport break (the event loop, a failed `session/prompt`) can
//! tell a dead agent from a broken connection and say why it died.

use std::collections::VecDeque;
use std::sync::Arc;
use std::time::Duration;

use tokio::sync::watch;

use super::client::AcpClient;
use super::client_dispatch::ServerResponders;
use super::event_hub::AcpEventHub;
use super::AcpEvent;
use crate::shared::cli_stderr;

/// Stderr lines kept for the death report, each cut to its last
/// `TAIL_LINE_CHARS` characters.
const TAIL_LINES: usize = 20;
const TAIL_LINE_CHARS: usize = 1024;

/// How long a death report waits for the agent's stderr to close, so its
/// last words (the crash cause) are in. A descendant that inherited the
/// pipe can hold it open: the report then says what arrived meanwhile.
const STDERR_CLOSE_GRACE: Duration = Duration::from_millis(500);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AcpExit {
    pub code: Option<i32>,
    pub signal: Option<i32>,
}

impl AcpExit {
    pub(super) fn from_status(status: &std::process::ExitStatus) -> Self {
        #[cfg(unix)]
        let signal = std::os::unix::process::ExitStatusExt::signal(status);
        #[cfg(not(unix))]
        let signal = None;
        Self {
            code: status.code(),
            signal,
        }
    }
}

/// The agent's last stderr lines, already masked, and whether stderr closed.
#[derive(Debug, Default)]
pub(crate) struct StderrTail {
    lines: VecDeque<String>,
    closed: bool,
}

impl StderrTail {
    pub(crate) fn push(&mut self, line: String) {
        let length = line.chars().count();
        let line = if length > TAIL_LINE_CHARS {
            line.chars().skip(length - TAIL_LINE_CHARS).collect()
        } else {
            line
        };
        if self.lines.len() == TAIL_LINES {
            self.lines.pop_front();
        }
        self.lines.push_back(line);
    }

    pub(crate) fn close(&mut self) {
        self.closed = true;
    }

    pub(crate) fn is_closed(&self) -> bool {
        self.closed
    }

    pub(crate) fn lines(&self) -> Vec<String> {
        self.lines.iter().cloned().collect()
    }
}

/// Where the reaper reports the exit: once, recorded before the event.
pub(super) struct ExitReport {
    pub(super) exited: Arc<watch::Sender<Option<AcpExit>>>,
    pub(super) server_responders: ServerResponders,
}

impl ExitReport {
    pub(super) fn send(&self, events: &AcpEventHub, exit: AcpExit) {
        let first = self.exited.send_if_modified(|slot| {
            let first = slot.is_none();
            if first {
                *slot = Some(exit);
            }
            first
        });
        if !first {
            return;
        }
        match self.server_responders.lock() {
            Ok(mut responders) => responders.clear(),
            Err(poisoned) => poisoned.into_inner().clear(),
        }
        let AcpExit { code, signal } = exit;
        if !events.send(AcpEvent::ProcessExited {
            status: code,
            signal,
        }) {
            tracing::debug!(
                ?code,
                ?signal,
                "ACP process exited with no event subscriber"
            );
        }
    }
}

impl AcpClient {
    /// The agent process's exit, once reaped; waits up to `within` for it.
    /// `None` while it still runs, and for a client without a process.
    pub async fn wait_for_exit(&self, within: Duration) -> Option<AcpExit> {
        self.inner.pid?;
        let mut exited = self.inner.exited.subscribe();
        let reaped = async { exited.wait_for(Option::is_some).await.map(|exit| *exit) };
        match tokio::time::timeout(within, reaped).await {
            Ok(Ok(exit)) => exit,
            Ok(Err(_)) | Err(_) => None,
        }
    }

    /// Whether Cadencr is stopping the agent: its exit is then expected.
    pub fn is_stopping(&self) -> bool {
        self.inner
            .stopping
            .load(std::sync::atomic::Ordering::SeqCst)
    }

    /// "ACP agent was killed by signal 9: <the end of its stderr>", once
    /// stderr closed (or after a short grace).
    pub async fn describe_exit(&self, exit: AcpExit) -> String {
        let mut tail = self.inner.stderr_tail.subscribe();
        let closed = tail.wait_for(StderrTail::is_closed);
        if tokio::time::timeout(STDERR_CLOSE_GRACE, closed)
            .await
            .is_err()
        {
            tracing::debug!("ACP agent stderr still open when its death was reported");
        }
        let lines = tail.borrow().lines();
        cli_stderr::exit_message("ACP agent", exit.code, exit.signal, &lines, &[])
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_tail_keeps_the_last_lines_and_the_end_of_long_ones() {
        let mut tail = StderrTail::default();
        for n in 0..TAIL_LINES + 3 {
            tail.push(format!("line {n}"));
        }
        let lines = tail.lines();
        assert_eq!(lines.len(), TAIL_LINES);
        assert_eq!(lines[0], "line 3");
        tail.push(format!("{}END", "x".repeat(TAIL_LINE_CHARS)));
        let last = tail.lines().pop().unwrap();
        assert_eq!(last.chars().count(), TAIL_LINE_CHARS);
        assert!(last.ends_with("END"));
    }

    #[test]
    fn the_exit_is_reported_once() {
        let hub = AcpEventHub::new();
        let mut events = hub.subscribe();
        let report = ExitReport {
            exited: Arc::new(watch::Sender::new(None)),
            server_responders: Default::default(),
        };
        let first = AcpExit {
            code: None,
            signal: Some(9),
        };
        report.send(&hub, first);
        report.send(
            &hub,
            AcpExit {
                code: Some(0),
                signal: None,
            },
        );
        assert_eq!(*report.exited.borrow(), Some(first));
        assert!(matches!(
            events.try_recv(),
            Ok(AcpEvent::ProcessExited {
                signal: Some(9),
                ..
            })
        ));
        assert!(events.try_recv().is_err(), "reported once");
    }
}
