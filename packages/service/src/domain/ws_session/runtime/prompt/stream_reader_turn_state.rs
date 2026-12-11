use crate::domain::agents::adapter::RuntimeEvent;

/// Stream activity controls the running mark, independently of whether
/// the event itself contributes a transcript block.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Activity {
    BetweenTurns,
    Continuing,
    Started,
    Resumed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum TurnEnd {
    Completed,
    Failed,
    Interrupted(u64),
    Superseded,
}

/// The provider turn can end while the session stays visibly busy. Use the
/// same decision for sub-agents, receipts, the terminal frame and the queue.
#[derive(Debug, Clone, Copy)]
pub(super) struct TurnResult {
    pub end: TurnEnd,
    pub held: bool,
    pub settles_prompt: bool,
    pub resume_support: Option<bool>,
}

impl TurnEnd {
    pub(super) fn classify(
        event: &RuntimeEvent,
        generation: Option<u64>,
        stopped: Option<u64>,
    ) -> Self {
        match stopped {
            Some(id) if Some(id) != generation => Self::Superseded,
            Some(id) => Self::Interrupted(id),
            None if event.result_error().is_some() => Self::Failed,
            None => Self::Completed,
        }
    }
}

impl TurnResult {
    pub(super) fn from_event(
        event: &RuntimeEvent,
        end: TurnEnd,
        resume_support: Option<bool>,
        has_background: bool,
    ) -> Self {
        let held = has_background && matches!(end, TurnEnd::Completed | TurnEnd::Failed);
        // A held result only acknowledges the prompt when it explicitly
        // reports background work. Autonomous replies never own receipts.
        let settles_prompt = end != TurnEnd::Superseded
            && !event.is_detached_reply_end()
            && (!held || event.background_agent_signal().is_some());
        Self {
            end,
            held,
            settles_prompt,
            resume_support,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(in crate::domain::ws_session) struct StreamTurnState {
    phase: TurnPhase,
    surfaced_error_this_turn: bool,
    /// Code of the last provider error the main agent reported this turn.
    provider_error_code: Option<String>,
    started_at: std::time::Instant,
    /// An unregistered reader can have a real result with no generation.
    last_prompt_result_generation: Option<Option<u64>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum TurnPhase {
    AwaitingFirstEvent,
    Active(Option<u64>),
    BetweenTurnsAfterResult,
}

impl StreamTurnState {
    pub(in crate::domain::ws_session) fn new() -> Self {
        Self {
            phase: TurnPhase::AwaitingFirstEvent,
            surfaced_error_this_turn: false,
            provider_error_code: None,
            started_at: std::time::Instant::now(),
            last_prompt_result_generation: None,
        }
    }

    pub(in crate::domain::ws_session) fn is_between_turns(&self) -> bool {
        matches!(
            self.phase,
            TurnPhase::AwaitingFirstEvent | TurnPhase::BetweenTurnsAfterResult
        )
    }

    pub(in crate::domain::ws_session) fn has_completed_turn(&self) -> bool {
        matches!(self.phase, TurnPhase::BetweenTurnsAfterResult)
    }

    pub(in crate::domain::ws_session) fn has_error_surfaced_this_turn(&self) -> bool {
        self.surfaced_error_this_turn
    }

    pub(in crate::domain::ws_session) fn mark_error_surfaced(
        &mut self,
        parent_tool_use_id: Option<&str>,
    ) {
        // A descendant failure must not suppress a distinct root failure.
        self.surfaced_error_this_turn |= parent_tool_use_id.is_none();
    }

    pub(super) fn active_in(&self, generation: Option<u64>) -> bool {
        self.phase == TurnPhase::Active(generation)
    }

    pub(super) fn start_activity(&mut self, generation: Option<u64>) -> Activity {
        let resumed = !self.active_in(generation) && self.phase != TurnPhase::AwaitingFirstEvent;
        if !self.active_in(generation) {
            self.started_at = std::time::Instant::now();
        }
        self.phase = TurnPhase::Active(generation);
        self.surfaced_error_this_turn = false;
        self.provider_error_code = None;
        if resumed {
            Activity::Resumed
        } else {
            Activity::Started
        }
    }

    #[cfg(test)]
    pub(in crate::domain::ws_session) fn mark_fresh_turn_started(&mut self) {
        self.start_activity(None);
    }

    /// Remember a provider error the main agent (not a sub-agent) reported.
    pub(in crate::domain::ws_session) fn note_provider_error(
        &mut self,
        event: &crate::domain::agents::adapter::RuntimeEvent,
    ) {
        if let Some(error) = event.provider_error() {
            if error.parent_tool_use_id.is_none() {
                self.provider_error_code = error.code.map(ToOwned::to_owned);
            }
        }
    }

    pub(in crate::domain::ws_session) fn provider_error_code(&self) -> Option<&str> {
        self.provider_error_code.as_deref()
    }

    pub(in crate::domain::ws_session) fn elapsed_seconds(&self) -> u64 {
        self.started_at.elapsed().as_secs()
    }

    pub(in crate::domain::ws_session) fn mark_result(&mut self) {
        self.phase = TurnPhase::BetweenTurnsAfterResult;
    }

    pub(super) fn detached_result_generation(&self) -> Option<u64> {
        self.last_prompt_result_generation.flatten()
    }

    /// Only accepted foreground results can authorize autonomous replies.
    pub(super) fn record_prompt_result(&mut self, generation: Option<u64>) {
        self.last_prompt_result_generation = Some(generation);
    }

    pub(super) fn accepts_detached_result(&self, generation: Option<u64>) -> bool {
        self.last_prompt_result_generation == Some(generation)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn starts_waiting_for_the_first_runtime_event_without_completed_turn() {
        let state = StreamTurnState::new();

        assert!(state.is_between_turns());
        assert!(!state.has_completed_turn());
    }

    #[test]
    fn explicit_turn_start_enters_active_and_resets_turn_error() {
        let mut state = StreamTurnState::new();

        state.mark_error_surfaced(None);
        state.mark_fresh_turn_started();

        assert!(!state.is_between_turns());
        assert!(!state.has_error_surfaced_this_turn());
    }

    #[test]
    fn result_moves_to_between_turns_and_records_completed_turn() {
        let mut state = StreamTurnState::new();

        state.mark_fresh_turn_started();
        state.mark_result();

        assert!(state.is_between_turns());
        assert!(state.has_completed_turn());
    }

    #[test]
    fn child_errors_do_not_suppress_root_errors_or_clear_root_deduplication() {
        let mut state = StreamTurnState::new();
        state.mark_fresh_turn_started();
        state.mark_error_surfaced(Some("spawn-child"));
        assert!(!state.has_error_surfaced_this_turn());
        state.mark_error_surfaced(None);
        assert!(state.has_error_surfaced_this_turn());
        state.mark_error_surfaced(Some("spawn-other"));
        assert!(state.has_error_surfaced_this_turn());
    }

    #[test]
    fn a_detached_reply_cannot_end_a_newer_preparing_prompt() {
        let mut state = StreamTurnState::new();
        assert!(!state.accepts_detached_result(None));
        state.record_prompt_result(None);
        assert!(state.accepts_detached_result(None));
        state.record_prompt_result(Some(2));
        assert!(state.accepts_detached_result(Some(2)));
        assert!(!state.accepts_detached_result(Some(3)));
        state.record_prompt_result(Some(3));
        assert!(state.accepts_detached_result(Some(3)));
    }
}
