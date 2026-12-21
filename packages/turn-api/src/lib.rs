//! Internal boundary between the service's runtime registry and the turn engine.
//! The host serializes generation and hold changes. A reader owns its state,
//! and the follow-up tracker synchronizes its callers. These decisions do
//! not perform I/O or schedule work.

#![cfg_attr(
    not(test),
    deny(clippy::let_underscore_must_use, clippy::unused_result_ok)
)]

use cadencr_agent_api::adapter::{RuntimeEvent, RuntimeSessionWeakHandle};
use std::sync::LazyLock;

mod followups;
mod reader;

pub use followups::{
    AcceptedFollowup, FollowupStops, HandOff, IdleArrival, RecordedStop, ReservedStart,
};
pub use reader::{Activity, ReaderTurn, TurnEnd, TurnResult};

/// The service links one implementation, including for library callers and
/// the host's test harness. No global session state lives in the factory.
#[linkme::distributed_slice]
pub static ENGINES: [&'static dyn TurnEngine];

pub fn engine() -> &'static dyn TurnEngine {
    static ENGINE: LazyLock<&'static dyn TurnEngine> = LazyLock::new(|| match &ENGINES[..] {
        [engine] => *engine,
        _ => panic!("link exactly one turn engine through cadencr_service"),
    });
    *ENGINE
}

pub trait TurnEngine: Sync {
    fn logical_turn(&self) -> Box<dyn LogicalTurn>;
    fn followups(&self) -> Box<dyn FollowupStops>;
    fn reader(&self) -> Box<dyn ReaderTurn>;
    fn runtime_hold(&self) -> Box<dyn RuntimeHold>;
    fn starts_fresh_turn(&self, event: &RuntimeEvent) -> bool;
}

/// One entry in the host's active-turn registry. Runtime identity is weak:
/// a late terminal event can settle its own Stop without retaining a process.
pub trait LogicalTurn: Send + Sync {
    fn generation(&self) -> u64;
    fn ended(&self) -> bool;
    fn advance(&mut self);
    fn end(&mut self);
    fn resume(&mut self);
    fn request_interruption(&mut self, runtime: RuntimeSessionWeakHandle) -> u64;
    fn take_interruption(&mut self, runtime: &RuntimeSessionWeakHandle) -> Option<u64>;
    fn finish_interruptions(&mut self, runtime: &RuntimeSessionWeakHandle) -> Option<u64>;
    fn clear_interruption(&mut self, generation: u64, runtime: &RuntimeSessionWeakHandle) -> bool;
    fn queue_after_stop(&mut self, generation: u64);
    fn take_queue_after_stop(&mut self, generation: u64) -> bool;
}

/// Work that survives the reader's current result. The deferred reply itself
/// stays in the host under the same lock as this state.
pub trait RuntimeHold: Send + std::fmt::Debug {
    /// Returns true on the first new root start after a user Stop.
    fn observe(&mut self, event: &RuntimeEvent, turn_in_progress: bool) -> bool;
    fn stop_by_user(&mut self);
    fn awaits_reply_turn(&self) -> bool;
    fn resume_turn_overdue(&self) -> bool;
    fn live_task_labels(&self) -> &[String];
    fn owes_resume(&self, deferred_reply: bool) -> bool;
    fn holds_runtime(&self, deferred_reply: bool) -> bool;
}
