//! A barrier a runtime's tools wait on while the host holds it.
//!
//! The host takes a [`RuntimeToolHold`] for work that must finish before the
//! agent touches anything (the pre-turn checkpoint), delivers the prompt at
//! once, and drops the hold when that work is done. Runtimes that can hold
//! their tools (Claude's `PreToolUse` hook) wait in
//! [`RuntimeToolBarrier::wait_open`] before each tool.

use std::sync::Arc;

use tokio::sync::watch;

use crate::shared::discard::IgnoreClosed;

/// Counts the holds in place; tools run only when there are none.
#[derive(Debug)]
pub struct RuntimeToolBarrier {
    holds: watch::Sender<usize>,
}

impl Default for RuntimeToolBarrier {
    fn default() -> Self {
        Self {
            holds: watch::Sender::new(0),
        }
    }
}

impl RuntimeToolBarrier {
    /// Close the barrier until the returned hold is dropped.
    pub fn hold(self: &Arc<Self>) -> RuntimeToolHold {
        self.holds.send_modify(|holds| *holds += 1);
        RuntimeToolHold(Arc::clone(self))
    }

    /// Wait until no hold is in place.
    pub async fn wait_open(&self) {
        let mut holds = self.holds.subscribe();
        // The sender lives as long as `self`, so this only ends with no hold.
        holds.wait_for(|holds| *holds == 0).await.ignore_closed();
    }
}

/// Keeps the barrier closed while alive.
#[derive(Debug)]
pub struct RuntimeToolHold(Arc<RuntimeToolBarrier>);

impl Drop for RuntimeToolHold {
    fn drop(&mut self) {
        self.0
            .holds
            .send_modify(|holds| *holds = holds.saturating_sub(1));
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use std::time::Duration;

    use super::RuntimeToolBarrier;

    #[tokio::test]
    async fn tools_wait_until_every_hold_is_dropped() {
        let barrier = Arc::new(RuntimeToolBarrier::default());
        tokio::time::timeout(Duration::from_millis(50), barrier.wait_open())
            .await
            .expect("an unheld barrier is open");

        let first = barrier.hold();
        let second = barrier.hold();
        let waiter = tokio::spawn({
            let barrier = Arc::clone(&barrier);
            async move { barrier.wait_open().await }
        });
        drop(first);
        tokio::time::sleep(Duration::from_millis(20)).await;
        assert!(!waiter.is_finished(), "one hold still keeps tools waiting");
        drop(second);
        tokio::time::timeout(Duration::from_secs(1), waiter)
            .await
            .expect("tools go on once the last hold is dropped")
            .expect("waiter task");
    }
}
