//! A goal is worked on in native turns that follow each other within
//! milliseconds. The host sees them as one turn, which ends with the goal:
//! reported one by one, each would tell the user the agent has finished, and
//! answer the session waiting for its reply.

use std::time::Duration;

use cadencr_agent_api::adapter::{
    RuntimeContentBlock, RuntimeContentDelta, RuntimeEvent, RuntimeStreamEvent,
};
use serde_json::Value;
use tokio::time::Instant;

use crate::event_json::runtime_stream_event;

/// How long the next turn may take to start before this one has really ended.
const NEXT_TURN_WITHIN: Duration = Duration::from_secs(1);

/// The end of a turn, held while the goal may start the next one.
#[derive(Default)]
pub(crate) struct TurnChain {
    held: Option<(RuntimeEvent, Instant)>,
    /// A turn has gone on from the one before, and shown nothing yet.
    joining: bool,
}

impl TurnChain {
    /// Take out of `events` a turn end the goal goes on from, or forget the
    /// one held when they start a turn.
    pub(crate) fn follow(
        &mut self,
        method: &str,
        params: &Value,
        goal_active: bool,
        events: &mut Vec<RuntimeEvent>,
    ) {
        if events.iter().any(RuntimeEvent::is_turn_started_signal) {
            // Codex tells one start twice: by the thread's status, then the turn.
            self.joining |= self.held.take().is_some();
            return;
        }
        let Some(end) = events.iter().position(RuntimeEvent::is_result) else {
            return;
        };
        self.joining = false;
        // An interrupted or failed turn ends here, whatever the goal.
        if goal_active && method == "turn/completed" && params["turn"]["status"] == "completed" {
            self.held = Some((events.remove(end), Instant::now() + NEXT_TURN_WITHIN));
        }
    }

    /// Start a paragraph where a joined turn opens with text. Reading a
    /// conversation back puts neighbouring texts end to end, and no turn end
    /// stands between these two any more.
    pub(crate) fn separate(&mut self, events: &mut Vec<RuntimeEvent>) {
        if !self.joining {
            return;
        }
        let opening = events.iter().enumerate().find_map(|(at, event)| {
            match (event.stream_event(), event.parent_tool_use_id()) {
                (Some(RuntimeStreamEvent::ContentBlockStart { index, block }), None) => Some((
                    at,
                    *index,
                    matches!(block, RuntimeContentBlock::Text { .. }),
                )),
                _ => None,
            }
        });
        let Some((at, index, is_text)) = opening else {
            return;
        };
        self.joining = false;
        if is_text {
            let delta = RuntimeContentDelta::Text {
                text: "\n\n".to_owned(),
            };
            let paragraph = runtime_stream_event(
                events[at].session_id().unwrap_or_default(),
                RuntimeStreamEvent::ContentBlockDelta { index, delta },
            );
            events.insert(at + 1, paragraph);
        }
    }

    pub(crate) fn deadline(&self) -> Option<Instant> {
        self.held.as_ref().map(|(_, deadline)| *deadline)
    }

    /// No turn follows: the end held, if any, is the real one.
    pub(crate) fn end(&mut self) -> Option<RuntimeEvent> {
        self.held.take().map(|(end, _)| end)
    }
}

#[cfg(test)]
mod tests {
    use cadencr_agent_api::adapter::{
        RuntimeEventKind, RuntimeEventMetadata, RuntimeTurnStartedSource,
    };
    use serde_json::json;

    use super::*;

    fn end() -> Vec<RuntimeEvent> {
        vec![RuntimeEvent::new(
            RuntimeEventMetadata::default(),
            RuntimeEventKind::Result,
        )]
    }

    fn completed(status: &str) -> Value {
        json!({ "turn": { "id": "t", "status": status } })
    }

    #[test]
    fn the_turns_of_a_goal_read_as_one() {
        let mut chain = TurnChain::default();
        let mut events = end();
        chain.follow("turn/completed", &completed("completed"), true, &mut events);
        assert!(events.is_empty());
        assert!(chain.deadline().is_some());

        let mut started = vec![RuntimeEvent::turn_started_signal(
            None,
            RuntimeTurnStartedSource::ProviderActivity,
            None,
        )];
        chain.follow("turn/started", &json!({}), true, &mut started);
        assert_eq!(started.len(), 1);
        assert!(chain.deadline().is_none());
        assert!(chain.end().is_none());
    }

    #[test]
    fn a_goal_that_starts_no_other_turn_ends_with_the_one_held() {
        let mut chain = TurnChain::default();
        chain.follow("turn/completed", &completed("completed"), true, &mut end());
        assert!(chain.end().is_some_and(|event| event.is_result()));
        assert!(chain.end().is_none());
    }

    #[test]
    fn a_turn_without_an_active_goal_or_cut_short_ends_at_once() {
        for (status, active) in [
            ("completed", false),
            ("interrupted", true),
            ("failed", true),
        ] {
            let mut chain = TurnChain::default();
            let mut events = end();
            chain.follow("turn/completed", &completed(status), active, &mut events);
            assert_eq!(events.len(), 1, "{status} {active}");
            assert!(chain.deadline().is_none());
        }
    }

    #[test]
    fn only_a_joined_turn_that_opens_with_text_starts_a_paragraph() {
        let text = || RuntimeContentBlock::Text {
            text: String::new(),
        };
        let thinking = || RuntimeContentBlock::Thinking {
            thinking: String::new(),
        };
        let opened = |chain: &mut TurnChain, block, parent: Option<&str>| {
            let start = RuntimeStreamEvent::ContentBlockStart { index: 7, block };
            let mut event = runtime_stream_event("root", start);
            event.set_parent_tool_use_id(parent.map(ToOwned::to_owned));
            let mut events = vec![event];
            chain.separate(&mut events);
            events.len()
        };
        let started = |held: bool| {
            let mut chain = TurnChain::default();
            if held {
                chain.follow("turn/completed", &completed("completed"), true, &mut end());
            }
            let source = RuntimeTurnStartedSource::ProviderActivity;
            let mut events = vec![RuntimeEvent::turn_started_signal(None, source, None)];
            chain.follow("turn/started", &json!({}), true, &mut events);
            chain
        };

        assert_eq!(opened(&mut started(false), text(), None), 1);
        assert_eq!(opened(&mut started(true), thinking(), None), 1);

        let mut chain = started(true);
        assert_eq!(opened(&mut chain, text(), Some("sub-agent")), 1);
        assert_eq!(opened(&mut chain, text(), None), 2);
        assert_eq!(opened(&mut chain, text(), None), 1);
    }
}
