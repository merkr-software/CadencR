//! Cancellation state shared by the streaming indexer and prompt lifecycle.
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::Notify;

/// How long a cancelled `session/prompt` may take to settle (ACP: the agent
/// answers with stop reason `cancelled`) before the process is terminated.
/// Generous on purpose: agents unwind tool calls, MCP requests and
/// subprocesses first, and killing the process loses all of that state.
pub const DEFAULT_CANCEL_GRACE: Duration = cadencr_agent_api::adapter::STOP_ESCALATION_GRACE;

#[derive(Clone)]
pub struct PromptCancel {
    epoch: Arc<AtomicU64>,
    notify: Arc<Notify>,
    /// Set by a cancel, cleared when the next prompt is dispatched: tool calls
    /// the agent fails in between were interrupted, not broken.
    interrupted: Arc<AtomicBool>,
    escalated: Arc<AtomicBool>,
    grace: Duration,
}

impl Default for PromptCancel {
    fn default() -> Self {
        Self {
            epoch: Arc::default(),
            notify: Arc::default(),
            interrupted: Arc::default(),
            escalated: Arc::default(),
            grace: DEFAULT_CANCEL_GRACE,
        }
    }
}

impl PromptCancel {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn grace(&self) -> Duration {
        self.grace
    }

    /// Override the cancel grace (see [`DEFAULT_CANCEL_GRACE`]).
    pub fn with_cancel_grace(mut self, grace: Duration) -> Self {
        self.grace = grace;
        self
    }

    pub fn cancel_current_turn(&self) {
        self.interrupted.store(true, Ordering::Relaxed);
        self.epoch.fetch_add(1, Ordering::Relaxed);
        self.notify.notify_waiters();
    }

    pub fn turn_interrupted(&self) -> bool {
        self.interrupted.load(Ordering::Relaxed)
    }

    fn current_epoch(&self) -> u64 {
        self.epoch.load(Ordering::Relaxed)
    }

    pub fn begin_prompt(&self) -> u64 {
        let epoch = self.current_epoch();
        self.interrupted.store(false, Ordering::Relaxed);
        self.escalated.store(false, Ordering::Relaxed);
        epoch
    }

    /// The cancel count now, to tell later whether a cancel came since.
    pub fn cancels(&self) -> u64 {
        self.current_epoch()
    }

    /// Whether a turn was cancelled since `cancels` was read.
    pub fn cancelled_since(&self, cancels: u64) -> bool {
        self.current_epoch() > cancels
    }

    /// Claim the one-shot stop-escalation slot for the current prompt turn.
    pub fn claim_escalation(&self) -> bool {
        !self.escalated.swap(true, Ordering::Relaxed)
    }

    pub async fn wait_for_cancel_after(&self, epoch: u64) {
        loop {
            // Register before re-checking the epoch: `notify_waiters` only
            // wakes registered waiters, so a cancel landing between the check
            // and the await would otherwise be missed.
            let notified = self.notify.notified();
            tokio::pin!(notified);
            notified.as_mut().enable();
            if self.current_epoch() > epoch {
                return;
            }
            notified.await;
        }
    }
}
