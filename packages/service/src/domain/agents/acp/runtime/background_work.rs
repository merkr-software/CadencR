//! Session-scoped opt-in for work that outlives an ACP prompt or detached reply.

use serde_json::Value;

use crate::domain::agents::adapter::{BackgroundAgentSignal, RuntimeEvent};

/// Attach a lifecycle edge of the work to `event`: as a background agent, the
/// session keeps working; as a task count, the runtime hold keeps the runtime
/// (closing it would end the work) until the work is released.
pub(super) fn with_background_work(
    event: RuntimeEvent,
    signal: Option<BackgroundAgentSignal>,
) -> RuntimeEvent {
    let live = signal
        .as_ref()
        .map(|signal| usize::from(matches!(signal, BackgroundAgentSignal::Started { .. })));
    event
        .with_background_agent(signal)
        .with_background_task_count(live)
}

#[derive(Default)]
pub(super) struct BackgroundWork {
    pending: bool,
    held_at_result: bool,
}

pub(super) fn pending(body: &Value) -> Option<bool> {
    body.pointer("/_meta/cadencr/backgroundWorkPending")?
        .as_bool()
}

impl BackgroundWork {
    pub(super) fn is_pending(&self) -> bool {
        self.pending
    }

    pub(super) fn held_at_result(&self) -> bool {
        self.held_at_result
    }

    /// An overlapping prompt can report work while the logical turn is open.
    pub(super) fn observe_progress(&mut self, pending: bool) -> Option<BackgroundAgentSignal> {
        if self.pending == pending {
            return None;
        }
        self.held_at_result &= pending;
        self.update(pending)
    }

    /// Restate a hold on each result while the connector still owes work.
    /// An omitted snapshot carries no news about an existing hold.
    pub(super) fn observe(&mut self, pending: Option<bool>) -> Option<BackgroundAgentSignal> {
        let pending = pending.unwrap_or(self.pending);
        self.held_at_result = pending;
        self.update(pending)
    }

    fn update(&mut self, pending: bool) -> Option<BackgroundAgentSignal> {
        if !pending && !self.pending {
            return None;
        }
        self.pending = pending;
        // The reader is already scoped to a single provider session.
        let agent_id = "acp-background-work".to_owned();
        Some(if pending {
            BackgroundAgentSignal::Started { agent_id }
        } else {
            BackgroundAgentSignal::Finished { agent_id }
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::agents::adapter::{RuntimeEventKind, RuntimeEventMetadata};

    fn carried(signal: Option<BackgroundAgentSignal>) -> Option<usize> {
        let event = RuntimeEvent::new(RuntimeEventMetadata::default(), RuntimeEventKind::Other);
        with_background_work(event, signal).background_task_count()
    }

    #[test]
    fn pending_work_holds_the_runtime_until_released() {
        let mut work = BackgroundWork::default();
        assert_eq!(carried(work.observe(Some(true))), Some(1));
        assert_eq!(carried(work.observe(None)), Some(1), "restated at a result");
        assert_eq!(carried(work.observe_progress(false)), Some(0));
        assert_eq!(carried(work.observe(Some(false))), None, "no news");
    }
}
