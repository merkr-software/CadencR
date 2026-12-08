//! Report when a Claude stream that was retrying is answered again.
//!
//! Claude Code reports each retry (`api_retry`, a degraded stream) but nothing
//! when one succeeds: the next response simply starts. That start is the
//! recovery the UI waits for to clear its "Reconnecting…" line mid-turn.

use crate::domain::agents::adapter::{RuntimeEvent, RuntimeStreamEvent, RuntimeStreamStatus};

#[derive(Debug, Default)]
pub(super) struct StreamRecovery {
    degraded: bool,
}

impl StreamRecovery {
    /// The `Recovered` status to emit before `event`, when it is the first
    /// response to start since the stream degraded.
    pub(super) fn before(&mut self, event: &RuntimeEvent) -> Option<RuntimeEvent> {
        match event.stream_status() {
            Some(RuntimeStreamStatus::Degraded { .. }) => self.degraded = true,
            Some(RuntimeStreamStatus::Recovered) => self.degraded = false,
            None if event.is_result() => self.degraded = false,
            None => {
                let starts_response = matches!(
                    event.stream_event(),
                    Some(RuntimeStreamEvent::MessageStart { .. })
                );
                if self.degraded && starts_response {
                    self.degraded = false;
                    return Some(RuntimeEvent::stream_status_event(
                        RuntimeStreamStatus::Recovered,
                    ));
                }
            }
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::agents::adapter::{RuntimeEventKind, RuntimeEventMetadata};

    fn degraded() -> RuntimeEvent {
        RuntimeEvent::stream_status_event(RuntimeStreamStatus::Degraded {
            reason: "retrying".into(),
        })
    }

    fn message_start() -> RuntimeEvent {
        RuntimeEvent::new(
            RuntimeEventMetadata::default(),
            RuntimeEventKind::StreamEvent {
                event: RuntimeStreamEvent::MessageStart {
                    model: None,
                    input_tokens: None,
                },
                parent_tool_use_id: None,
            },
        )
    }

    fn is_recovered(event: Option<RuntimeEvent>) -> bool {
        matches!(
            event.as_ref().and_then(RuntimeEvent::stream_status),
            Some(RuntimeStreamStatus::Recovered)
        )
    }

    #[test]
    fn the_first_response_after_a_retry_recovers_once() {
        let mut recovery = StreamRecovery::default();
        assert!(recovery.before(&degraded()).is_none());
        assert!(recovery.before(&degraded()).is_none());
        assert!(is_recovered(recovery.before(&message_start())));
        assert!(recovery.before(&message_start()).is_none());
    }

    #[test]
    fn a_healthy_stream_reports_nothing() {
        let mut recovery = StreamRecovery::default();
        assert!(recovery.before(&message_start()).is_none());
    }

    #[test]
    fn a_turn_that_ends_while_retrying_needs_no_recovery() {
        let mut recovery = StreamRecovery::default();
        recovery.before(&degraded());
        let result = RuntimeEvent::new(RuntimeEventMetadata::default(), RuntimeEventKind::Result);
        assert!(recovery.before(&result).is_none());
        assert!(recovery.before(&message_start()).is_none());
    }
}
