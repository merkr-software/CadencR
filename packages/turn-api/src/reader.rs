//! Decisions consumed by the service at the existing stream event boundaries.

use cadencr_agent_api::adapter::{BackgroundAgentSignal, RuntimeEvent};

/// Stream activity controls the running mark, independently of whether
/// the event itself contributes a transcript block.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Activity {
    BetweenTurns,
    Continuing,
    Started,
    Resumed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TurnEnd {
    Completed,
    Failed,
    Interrupted(u64),
    Superseded,
}

/// The provider turn can end while the session stays visibly busy. Use the
/// same decision for sub-agents, receipts, the terminal frame and the queue.
#[derive(Debug, Clone, Copy)]
pub struct TurnResult {
    pub end: TurnEnd,
    pub held: bool,
    pub settles_prompt: bool,
    pub resume_support: Option<bool>,
}

/// One stream reader. The registry supplies the generation under its lock
/// and consumes Stop markers only after validating detached results.
pub trait ReaderTurn: Send + Sync {
    fn is_between_turns(&self) -> bool;
    fn has_completed_turn(&self) -> bool;
    fn active_in(&self, generation: Option<u64>) -> bool;
    fn start_activity(&mut self, generation: Option<u64>) -> Activity;
    fn elapsed_seconds(&self) -> u64;

    fn has_error_surfaced_this_turn(&self) -> bool;
    fn mark_error_surfaced(&mut self, parent_tool_use_id: Option<&str>);
    fn note_provider_error(&mut self, event: &RuntimeEvent);
    fn provider_error_code(&self) -> Option<&str>;

    fn detached_result_generation(&self) -> Option<u64>;
    fn accepts_detached_result(&self, generation: Option<u64>) -> bool;
    fn classify_result(
        &mut self,
        event: &RuntimeEvent,
        generation: Option<u64>,
        stopped: Option<u64>,
    ) -> TurnEnd;
    /// Returns true only when the last live agent finished.
    fn track_background_agent(&mut self, signal: &BackgroundAgentSignal) -> bool;
    fn has_background_agents(&self) -> bool;
    /// Called after the event's background signal has been applied.
    fn result(
        &self,
        event: &RuntimeEvent,
        end: TurnEnd,
        resume_support: Option<bool>,
    ) -> TurnResult;
    fn mark_result(&mut self);
    /// Whether the host must check the session status before treating EOF as expected.
    fn close_needs_running_status(&self) -> bool;
}
