//! Stream activity, background agents and terminal events for one reader.

use std::collections::HashSet;

use crate::domain::agents::adapter::{BackgroundAgentSignal, RuntimeEvent};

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
    pub(super) end: TurnEnd,
    pub(super) held: bool,
    pub(super) settles_prompt: bool,
    pub(super) resume_support: Option<bool>,
}

/// One stream reader. The registry supplies the generation under its lock
/// and consumes Stop markers only after validating detached results.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct StreamTurnState {
    /// Opaque handles of background (run-in-background) agents that have
    /// started but not yet finished. Non-empty means the session is still
    /// working even though the launching turn's `Result` has arrived, so the
    /// turn-complete path must keep it `running` instead of going idle (issue
    /// #58). Keyed by [`BackgroundAgentSignal`]'s `agent_id`.
    ///
    /// Entries are released on the agent's terminal `task_notification` (the
    /// "came to rest" signal), matched permissively by `is_terminal_task_status`
    /// so an unforeseen terminal label still drains the set. If that signal is
    /// ever missed entirely, the stale entry keeps the session "working" only
    /// until this reader's stream closes, which drops the whole state — it never
    /// pins across reconnects. We accept that bounded risk rather than add a
    /// timer/TTL: over-holding the spinner for one stream is recoverable, and a
    /// premature eviction (e.g. on a nested-agent `MessageStart`) would wrongly
    /// drop it mid-run.
    live_background_agents: HashSet<String>,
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

fn is_foreground_result(event: &RuntimeEvent, end: TurnEnd) -> bool {
    end != TurnEnd::Superseded && !event.is_detached_reply_end()
}

impl StreamTurnState {
    pub(super) fn new() -> Self {
        Self {
            live_background_agents: HashSet::new(),
            phase: TurnPhase::AwaitingFirstEvent,
            surfaced_error_this_turn: false,
            provider_error_code: None,
            started_at: std::time::Instant::now(),
            last_prompt_result_generation: None,
        }
    }

    pub(super) fn is_between_turns(&self) -> bool {
        matches!(
            self.phase,
            TurnPhase::AwaitingFirstEvent | TurnPhase::BetweenTurnsAfterResult
        )
    }

    pub(super) fn has_completed_turn(&self) -> bool {
        matches!(self.phase, TurnPhase::BetweenTurnsAfterResult)
    }

    pub(super) fn has_error_surfaced_this_turn(&self) -> bool {
        self.surfaced_error_this_turn
    }

    pub(super) fn mark_error_surfaced(&mut self, parent_tool_use_id: Option<&str>) {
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

    /// Remember a provider error the main agent (not a sub-agent) reported.
    pub(super) fn note_provider_error(&mut self, event: &RuntimeEvent) {
        if let Some(error) = event.provider_error() {
            if error.parent_tool_use_id.is_none() {
                self.provider_error_code = error.code.map(ToOwned::to_owned);
            }
        }
    }

    pub(super) fn provider_error_code(&self) -> Option<&str> {
        self.provider_error_code.as_deref()
    }

    pub(super) fn elapsed_seconds(&self) -> u64 {
        self.started_at.elapsed().as_secs()
    }

    pub(super) fn mark_result(&mut self) {
        self.phase = TurnPhase::BetweenTurnsAfterResult;
    }

    pub(super) fn detached_result_generation(&self) -> Option<u64> {
        self.last_prompt_result_generation.flatten()
    }

    pub(super) fn accepts_detached_result(&self, generation: Option<u64>) -> bool {
        self.last_prompt_result_generation == Some(generation)
    }

    pub(super) fn classify_result(
        &mut self,
        event: &RuntimeEvent,
        generation: Option<u64>,
        stopped: Option<u64>,
    ) -> TurnEnd {
        let end = match stopped {
            Some(id) if Some(id) != generation => TurnEnd::Superseded,
            Some(id) => TurnEnd::Interrupted(id),
            None if event.result_error().is_some() => TurnEnd::Failed,
            None => TurnEnd::Completed,
        };
        // Only accepted foreground results can authorize autonomous replies.
        if is_foreground_result(event, end) {
            self.last_prompt_result_generation = Some(generation);
        }
        end
    }

    /// Returns true only when the last live agent finished.
    pub(super) fn track_background_agent(&mut self, signal: &BackgroundAgentSignal) -> bool {
        match signal {
            BackgroundAgentSignal::Started { agent_id } => {
                self.live_background_agents.insert(agent_id.clone());
                false
            }
            BackgroundAgentSignal::Finished { agent_id } => {
                self.live_background_agents.remove(agent_id)
                    && self.live_background_agents.is_empty()
            }
        }
    }

    pub(super) fn has_background_agents(&self) -> bool {
        !self.live_background_agents.is_empty()
    }

    /// Called after the event's background signal has been applied.
    pub(super) fn result(
        &self,
        event: &RuntimeEvent,
        end: TurnEnd,
        resume_support: Option<bool>,
    ) -> TurnResult {
        let held =
            self.has_background_agents() && matches!(end, TurnEnd::Completed | TurnEnd::Failed);
        // A held result only acknowledges the prompt when it explicitly
        // reports background work. Autonomous replies never own receipts.
        let settles_prompt = is_foreground_result(event, end)
            && (!held || event.background_agent_signal().is_some());
        TurnResult {
            end,
            held,
            settles_prompt,
            resume_support,
        }
    }

    /// Whether the reader must check the session status before treating EOF as
    /// expected.
    pub(super) fn close_needs_running_status(&self) -> bool {
        !self.surfaced_error_this_turn
            && (!self.is_between_turns() || !self.has_background_agents())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::agents::adapter::{RuntimeEventKind, RuntimeEventMetadata};

    fn result() -> RuntimeEvent {
        RuntimeEvent::new(RuntimeEventMetadata::default(), RuntimeEventKind::Result)
    }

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
        state.start_activity(None);

        assert!(!state.is_between_turns());
        assert!(!state.has_error_surfaced_this_turn());
    }

    #[test]
    fn result_moves_to_between_turns_and_records_completed_turn() {
        let mut state = StreamTurnState::new();

        state.start_activity(None);
        state.mark_result();

        assert!(state.is_between_turns());
        assert!(state.has_completed_turn());
    }

    #[test]
    fn child_errors_do_not_suppress_root_errors_or_clear_root_deduplication() {
        let mut state = StreamTurnState::new();
        state.start_activity(None);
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
        state.classify_result(&result(), None, None);
        assert!(state.accepts_detached_result(None));
        state.classify_result(&result(), Some(2), None);
        assert!(state.accepts_detached_result(Some(2)));
        assert!(!state.accepts_detached_result(Some(3)));
        state.classify_result(&result(), Some(3), None);
        assert!(state.accepts_detached_result(Some(3)));
    }

    fn started(id: &str) -> BackgroundAgentSignal {
        BackgroundAgentSignal::Started {
            agent_id: id.into(),
        }
    }

    fn finished(id: &str) -> BackgroundAgentSignal {
        BackgroundAgentSignal::Finished {
            agent_id: id.into(),
        }
    }

    #[test]
    fn only_the_last_tracked_agent_releases_the_turn() {
        let mut reader = StreamTurnState::new();
        assert!(!reader.track_background_agent(&finished("unknown")));
        assert!(!reader.track_background_agent(&started("a")));
        assert!(!reader.track_background_agent(&started("b")));
        assert!(!reader.track_background_agent(&finished("unknown")));
        assert!(!reader.track_background_agent(&finished("a")));
        assert!(reader.has_background_agents());
        assert!(reader.track_background_agent(&finished("b")));
        assert!(!reader.has_background_agents());
        assert!(!reader.track_background_agent(&finished("b")));
    }

    #[test]
    fn result_without_a_signal_keeps_the_hold_but_cannot_settle_the_prompt() {
        let mut reader = StreamTurnState::new();
        let launch = result().with_background_agent(Some(started("a")));
        reader.track_background_agent(launch.background_agent_signal().unwrap());
        let held = reader.result(&launch, TurnEnd::Completed, None);
        assert!(held.held && held.settles_prompt);
        let plain = reader.result(&result(), TurnEnd::Completed, None);
        assert!(plain.held && !plain.settles_prompt);
        assert!(reader.track_background_agent(&finished("a")));
        let complete = reader.result(&result(), TurnEnd::Completed, None);
        assert!(!complete.held && complete.settles_prompt);
    }

    #[test]
    fn a_followup_can_close_before_its_first_provider_event() {
        let mut reader = StreamTurnState::new();
        assert!(reader.close_needs_running_status());
        reader.mark_result();
        // An earlier result does not prove a new prompt is idle.
        assert!(reader.close_needs_running_status());
        reader.track_background_agent(&started("a"));
        assert!(!reader.close_needs_running_status());
        reader.start_activity(Some(2));
        assert!(reader.close_needs_running_status());
        reader.mark_error_surfaced(None);
        assert!(!reader.close_needs_running_status());
    }

    #[test]
    fn late_stop_cannot_authorize_a_detached_reply_or_settle_a_new_prompt() {
        let mut reader = StreamTurnState::new();
        reader.start_activity(Some(2));
        let end = reader.classify_result(&result(), Some(2), Some(1));
        assert_eq!(end, TurnEnd::Superseded);
        assert!(!reader.result(&result(), end, None).settles_prompt);
        assert!(!reader.accepts_detached_result(Some(2)));
        assert!(reader.active_in(Some(2)));
    }
}
