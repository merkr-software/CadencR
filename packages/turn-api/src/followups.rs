//! User Stop reservations and follow-ups, scoped to one active-turn registry.

/// Where a follow-up handed to the runtime stands.
#[derive(Debug, PartialEq, Eq)]
pub enum HandOff {
    /// No Stop since its acceptance: the next Stop withdraws it.
    Listed,
    /// A Stop came while it was on its way (no turn barrier, as on Codex):
    /// the stopped turn's end settles it.
    AwaitsStoppedTurn,
    /// That stopped turn already ended: settle it now. Its receipt, if any,
    /// came before the turn's result.
    SettleNow,
}

/// The Stop count a follow-up was accepted under.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AcceptedFollowup(pub u64);

/// A prompt sent while idle that reserved its turn before reaching the runtime.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ReservedStart(pub u64);

/// How a prompt that found the session idle when it arrived goes on.
#[derive(Debug, PartialEq, Eq)]
pub enum IdleArrival {
    /// A turn started meanwhile: the prompt follows it, as a follow-up.
    Follows(AcceptedFollowup),
    /// The prompt starts the turn, reserved now.
    Starts(ReservedStart),
}

/// What a user Stop found.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct RecordedStop {
    /// Follow-ups already handed to the runtime, to withdraw.
    pub handed_off: Vec<String>,
    /// A reserved start was cancelled before it reached the runtime: no turn
    /// runs, and the Stop ends the one reserved.
    pub cancelled_start: bool,
}

pub trait FollowupStops: Send + Sync {
    fn accept(&self, session_id: i64) -> AcceptedFollowup;
    fn arrive_idle(&self, session_id: i64, busy: bool) -> IdleArrival;
    fn set_start_generation(&self, session_id: i64, start: ReservedStart, generation: Option<u64>);
    fn start_pending(&self, session_id: i64, start: ReservedStart) -> bool;
    fn take_start(&self, session_id: i64, start: ReservedStart) -> bool;
    fn cancel_pending_start(&self, session_id: i64, current_generation: Option<u64>) -> bool;
    fn stopped_since(&self, session_id: i64, followup: AcceptedFollowup) -> bool;
    fn handed_off(
        &self,
        session_id: i64,
        followup: AcceptedFollowup,
        client_message_id: String,
    ) -> HandOff;
    fn record_stop(&self, session_id: i64, current_generation: Option<u64>) -> RecordedStop;
    fn await_stopped_turn(&self, session_id: i64, client_message_ids: Vec<String>);
    fn stopped_turn_ended(&self, session_id: i64) -> Vec<String>;
    fn turn_ended(&self, session_id: i64) -> Vec<String>;
}
