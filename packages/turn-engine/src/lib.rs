//! State transitions for a logical turn, its runtime reader and user Stops.
//! All state is returned to the caller. There is no second runtime registry.

#![cfg_attr(
    not(test),
    deny(clippy::let_underscore_must_use, clippy::unused_result_ok)
)]

use cadencr_agent_api::adapter::{RuntimeEvent, RuntimeStreamEvent};
use cadencr_turn_api::{FollowupStops, LogicalTurn, ReaderTurn, RuntimeHold, TurnEngine};

mod followup_stops;
mod logical_turn;
mod reader;
mod runtime_hold;

pub struct Engine;

impl TurnEngine for Engine {
    fn logical_turn(&self) -> Box<dyn LogicalTurn> {
        Box::new(logical_turn::Turn::first())
    }

    fn followups(&self) -> Box<dyn FollowupStops> {
        Box::<followup_stops::FollowupStops>::default()
    }

    fn reader(&self) -> Box<dyn ReaderTurn> {
        Box::new(reader::StreamTurnState::new())
    }

    fn runtime_hold(&self) -> Box<dyn RuntimeHold> {
        Box::<runtime_hold::RuntimeHold>::default()
    }

    fn starts_fresh_turn(&self, event: &RuntimeEvent) -> bool {
        event_starts_fresh_turn(event)
    }
}

/// Only a root start can revive a completed turn or release a user Stop.
/// Trailing deltas and child messages may still arrive between root turns.
fn event_starts_fresh_turn(event: &RuntimeEvent) -> bool {
    event.is_turn_started_signal()
        || matches!(
            event.stream_event(),
            Some(RuntimeStreamEvent::MessageStart { .. })
        ) && event.parent_tool_use_id().is_none()
}
