use crate::shared::discard::IgnoreClosed;
use std::collections::HashSet;

use axum::extract::ws::Message;
use tokio::time::Instant;
use tracing::{debug, info, warn};

use crate::app_state::AppState;
use crate::domain::agents::adapter::{
    RuntimeError, RuntimeEvent, RuntimeMessageRx, RuntimeSessionWeakHandle,
};
use crate::domain::agents::{runtime_adapter, runtime_session_finished};
use crate::domain::runtime_stream::RuntimeUsageState;
use crate::domain::session_status::SessionStatusBroadcaster;
use crate::domain::usage_stats::UsageAttribution;
use crate::domain::ws_session::persistence::WsSessionPersistence;
use crate::domain::ws_session::sender_registry::WsFeatureSenderRegistry;
use crate::domain::ws_session::stream_readers::ReaderSignals;

use super::super::output::{OutputTarget, SessionOutput};
use super::super::SdkSessions;
use super::runtime_hold_registry;
use super::stream_reader_idle::{reconcile_provider_completion, should_reconcile_provider};
use super::stream_reader_live_resume::{prune_then_resume, LiveResumeLaunch};
use super::stream_reader_stop;
use super::stream_reader_turn_state::StreamTurnState;

pub(super) struct StreamReaderTask {
    pub db_session_id: i64,
    pub feature_id: i64,
    pub persistence_reader_id: u64,
    pub message_rx: RuntimeMessageRx,
    /// Exact runtime instance whose receiver this task owns. Used during
    /// teardown so an older interrupted reader cannot replace a newly resumed
    /// runtime's `Active` handle with `Pending`.
    pub runtime_session_handle: Option<RuntimeSessionWeakHandle>,
    pub sender: SessionOutput,
    /// Other devices viewing the same feature; every owner-bound stream message
    /// is mirrored to them via [`StreamReaderTask::send_and_mirror`].
    pub feature_senders: WsFeatureSenderRegistry,
    pub write_pool: sqlx::SqlitePool,
    pub session_status_tx: SessionStatusBroadcaster,
    pub sdk_sessions: SdkSessions,
    pub runtime_provider: String,
    pub provider_context_window: Option<u64>,
    pub app_state: AppState,
    pub cleanup_session_on_end: bool,
    /// A session-row read failed and viewers were told; later failures stay
    /// in the log until a read succeeds again.
    pub row_read_failed: std::sync::atomic::AtomicBool,
    /// Viewer catch-up requests in, "transcript written" out (see
    /// [`crate::domain::ws_session::stream_readers`]).
    pub signals: ReaderSignals,
}

pub(super) struct StreamReaderState {
    pub(super) runtime_session_id: Option<String>,
    pub(super) usage_state: RuntimeUsageState,
    /// Provider/model/effort captured when the current turn starts producing
    /// events. The session row is mutable while a turn runs, so reading it only
    /// when the final token report arrives could file usage under the next
    /// model. Cleared at every Result boundary.
    pub(super) usage_attribution: Option<UsageAttribution>,
    /// Distinguishes an attribution lookup that found nothing from one that has
    /// not run yet, avoiding a database read for every event in the turn.
    pub(super) usage_attribution_captured: bool,
    /// First provider assistant-message id observed in this turn. Provider
    /// histories use this same id, closing replay overlap at the import cutoff.
    pub(super) provider_usage_event_id: Option<String>,
    /// Materialized Cadencr-owned view of the stream-event slice migrated to
    /// stable canonical ids. The legacy WS projection consumes its active model
    /// while later slices move persistence and DTOs onto the same operations.
    pub(super) canonical_projection: crate::domain::agents::canonical::CanonicalSessionProjection,
    pub(super) last_runtime_activity: Instant,
    pub(super) last_provider_reconcile: Instant,
    pub(super) turn_state: StreamTurnState,
    /// Opaque handles of background (run-in-background) agents that have
    /// started but not yet finished. Non-empty means the session is still
    /// working even though the launching turn's `Result` has arrived, so the
    /// turn-complete path must keep it `running` instead of going idle (issue
    /// #58). Keyed by [`BackgroundAgentSignal`](crate::domain::agents::adapter::BackgroundAgentSignal)'s `agent_id`.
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
    pub(super) live_background_agents: HashSet<String>,
    /// Work the runtime still owes the agent a resume for (see
    /// [`super::runtime_hold`]). Unlike `live_background_agents` it doesn't
    /// keep the session `running`.
    pub(super) runtime_hold: runtime_hold_registry::SharedRuntimeHold,
    /// The conversation is recorded as owed a resume for background work
    /// (see [`super::stream_reader_background_work`]).
    pub(super) background_work_recorded: bool,
    /// A background-work record failed and viewers were told; retries stay
    /// in the log until one succeeds.
    pub(super) background_work_save_failed: bool,
    /// Monotonic counter stamped onto every `session.message` envelope this
    /// reader emits, so clients can detect a dropped envelope (gap) and
    /// resync. Restarts at 1 with each reader; clients treat a lower-than-
    /// expected value as a stream restart, not a gap.
    pub(super) message_seq: u64,
    /// Prompt receipts emitted during the current logical turn. They are also
    /// repeated on `session.ended` so the terminal envelope repairs a missed
    /// transient acknowledgement on the client.
    pub(super) received_prompt_message_uuids: Vec<String>,
    /// Bounded wire tap of the raw provider events this reader saw, dumped to
    /// a file when the turn ends abnormally so the surfaced error can point at
    /// evidence (issue #78).
    pub(super) diagnostics: super::stream_diagnostics::StreamDiagnostics,
    /// Sub-agents this stream launched; see [`crate::domain::subagents`].
    pub(super) subagents: crate::domain::subagents::tracker::SubagentTracker,
    /// The model the CLI last reported for the session; `None` until read.
    pub(super) reported_model: Option<Option<String>>,
    /// A token-usage write failed and viewers were told; later failures stay
    /// in the log until such a write succeeds again.
    pub(super) token_usage_save_failed: bool,
    /// Same for the context-window write, which fails and recovers apart.
    pub(super) context_window_save_failed: bool,
    /// A failed turn Cadencr resumes, started once its end reached the clients.
    pub(super) live_resume: Option<LiveResumeLaunch>,
}

#[expect(
    clippy::large_enum_variant,
    reason = "Event is the common variant on the stream hot path and is consumed at \
              once; boxing it would allocate once per streamed event"
)]
enum ReaderAction {
    Continue,
    Break,
    Event(RuntimeEvent),
    Error(RuntimeError),
    Closed,
}

/// What woke the reader while it waited for the next runtime event.
#[expect(
    clippy::large_enum_variant,
    reason = "Received is the common variant on the stream hot path and is consumed at once"
)]
enum ReaderWake {
    Received(Option<Result<RuntimeEvent, RuntimeError>>),
    CatchUpRequested,
    Deadline,
}

/// The owner connection has gone. The orphaned runtime is closed only once the
/// turn is genuinely between turns (`between_turns`), at least one turn has
/// completed (`saw_result`, so a just-started turn isn't killed), no
/// permission/question gate is pending (a reconnecting device could still
/// answer it), and the DB does not show a turn `running`. The last guard closes
/// the race where another device (e.g. the host) has just dispatched a
/// cross-device follow-up — `mark_agent_running` has set status `running`, but
/// the provider hasn't emitted the first event yet so `between_turns` is still
/// its post-result `true`. Pure so it is unit-testable without a live runtime.
fn should_close_orphaned(
    between_turns: bool,
    saw_result: bool,
    has_pending_user_input: bool,
    turn_running: bool,
) -> bool {
    between_turns && saw_result && !has_pending_user_input && !turn_running
}

impl StreamReaderTask {
    pub async fn run(mut self) {
        info!(self.db_session_id, "stream reader started");
        let initial_usage = self.initial_usage_snapshot().await;
        let runtime_adapter = runtime_adapter(&self.runtime_provider);
        let mut persistence = WsSessionPersistence::with_session_id(
            self.write_pool.clone(),
            self.feature_id,
            Some(self.db_session_id),
        );
        let mut state = StreamReaderState::new(initial_usage);
        self.stop_orphaned_subagents(&mut state).await;
        let hold_registration = self.runtime_session_handle.as_ref().map(|runtime| {
            runtime_hold_registry::register(self.db_session_id, runtime, &state.runtime_hold)
        });

        loop {
            match self.next_action(&mut state, &mut persistence).await {
                ReaderAction::Continue => continue,
                ReaderAction::Break => break,
                // Settled before the end is announced, so a refetch the
                // announcement triggers already reads them stopped.
                ReaderAction::Closed => {
                    self.flush_all_pending_deltas(&mut persistence, false).await;
                    self.stop_running_subagents(&mut state).await;
                    self.handle_reader_closed(&mut state).await;
                    break;
                }
                ReaderAction::Error(error) => {
                    self.flush_all_pending_deltas(&mut persistence, false).await;
                    self.stop_running_subagents(&mut state).await;
                    self.handle_reader_error(&mut state, error).await;
                    break;
                }
                ReaderAction::Event(runtime_event) => {
                    if self.discard_superseded_event().await {
                        break;
                    }
                    self.handle_runtime_event(
                        &mut state,
                        runtime_adapter.as_deref(),
                        &mut persistence,
                        runtime_event,
                    )
                    .await;
                    // After the event wrote what it writes (`running`, first).
                    self.sync_background_work(&mut state).await;
                }
            }
        }

        self.flush_all_pending_deltas(&mut persistence, true).await;
        // Nothing this reader buffered can reach the transcript any more.
        self.signals.mark_settled();
        self.stop_running_subagents(&mut state).await;
        self.publish_transcript_status(&mut persistence, true).await;
        self.forget_background_work(&mut state).await;
        drop(hold_registration);
        self.transition_active_to_pending_on_stream_end().await;
        let app_state = self.app_state.clone();
        let session_id = self.db_session_id;
        drop(self);
        prune_then_resume(app_state, session_id, state.live_resume.take()).await;
    }

    /// Wait for the next runtime event. Buffered deltas are written when
    /// their flush deadline passes even while the stream is paused mid-block,
    /// and a viewer's catch-up request is served before further events.
    async fn next_action(
        &mut self,
        state: &mut StreamReaderState,
        persistence: &mut WsSessionPersistence,
    ) -> ReaderAction {
        let tick_deadline = Instant::now() + std::time::Duration::from_millis(500);
        let flush_deadline = persistence.next_delta_flush_deadline();
        let wait_until = flush_deadline.map_or(tick_deadline, |d| d.min(tick_deadline));
        let wake = tokio::select! {
            biased;
            () = self.signals.catch_up_requested() => ReaderWake::CatchUpRequested,
            received = self.message_rx.recv() => ReaderWake::Received(received),
            () = tokio::time::sleep_until(wait_until) => ReaderWake::Deadline,
        };

        match wake {
            ReaderWake::Received(Some(Ok(runtime_event))) => ReaderAction::Event(runtime_event),
            ReaderWake::Received(Some(Err(error))) => ReaderAction::Error(error),
            ReaderWake::Received(None) => ReaderAction::Closed,
            ReaderWake::CatchUpRequested => {
                self.send_live_catch_up(state, persistence).await;
                ReaderAction::Continue
            }
            ReaderWake::Deadline => {
                self.flush_due_deltas(persistence).await;
                if flush_deadline.is_some_and(|d| d < tick_deadline) {
                    return ReaderAction::Continue;
                }
                self.handle_timeout_tick(state, persistence).await
            }
        }
    }

    async fn handle_timeout_tick(
        &self,
        state: &mut StreamReaderState,
        persistence: &mut WsSessionPersistence,
    ) -> ReaderAction {
        self.sync_background_work(state).await;
        // Viewer liveness is independent of whichever transport started the
        // runtime. Keep idle processes while any client still observes them.
        self.sender
            .send(Message::Ping(vec![].into()))
            .ignore_closed();
        let unobserved = self
            .feature_senders
            .get_senders(self.feature_id)
            .await
            .is_empty();
        if unobserved && self.maybe_teardown_orphaned(state).await {
            debug!(
                self.db_session_id,
                "no viewers and turn idle; closed unobserved runtime"
            );
            return ReaderAction::Break;
        }
        if !should_reconcile_provider(state) {
            return ReaderAction::Continue;
        }
        state.last_provider_reconcile = Instant::now();
        let Some(runtime_sid) = state.runtime_session_id.clone() else {
            return ReaderAction::Continue;
        };
        if runtime_session_finished(&self.runtime_provider, &runtime_sid).await {
            self.flush_all_pending_deltas(persistence, false).await;
            reconcile_provider_completion(self, &runtime_sid, state).await;
            return ReaderAction::Break;
        }
        ReaderAction::Continue
    }

    /// A clean stream close (no SDK error) is *unexpected* when the DB still
    /// says a turn is running and no live background agent is still expected
    /// to emit follow-up events. That covers both mid-turn EOF and the #78
    /// shape where the CLI exits before emitting even its first runtime event.
    ///
    /// Intentional teardowns (destroy/clear/suspend) move DB status off
    /// `running` first, so stopping a conversation on purpose never raises a
    /// spurious error.
    /// Mirrors the `turn_running` guard in [`should_close_orphaned`].
    pub(super) async fn stream_close_was_unexpected(&self, state: &StreamReaderState) -> bool {
        if !stream_reader_stop::stream_close_needs_running_status(
            state.turn_state.is_between_turns(),
            !state.live_background_agents.is_empty(),
            state.turn_state.has_error_surfaced_this_turn(),
        ) {
            return false;
        }

        let session_running = match WsSessionPersistence::get_session_row(
            &self.write_pool,
            self.db_session_id,
        )
        .await
        {
            Ok(row) => row.is_some_and(|row| row.status == "running"),
            // An unknown status is no proof the close was intentional:
            // report the stop instead of ending the turn as finished.
            Err(error) => {
                warn!(self.db_session_id, %error, "could not read session status at stream close");
                true
            }
        };
        stream_reader_stop::stream_close_was_unexpected(
            state.turn_state.is_between_turns(),
            !state.live_background_agents.is_empty(),
            state.turn_state.has_error_surfaced_this_turn(),
            session_running,
        )
    }

    /// Tear down a runtime whose owner connection has gone, but only when the
    /// turn is safely between turns (see [`should_close_orphaned`]). Returns
    /// `true` when the runtime was closed and the reader should stop.
    async fn maybe_teardown_orphaned(&self, state: &StreamReaderState) -> bool {
        // Cheap pre-check before the DB read: never tear down mid-turn, before
        // the first turn has completed, or while the runtime owes a resume
        // (closing it would kill that work).
        if !(state.turn_state.is_between_turns() && state.turn_state.has_completed_turn())
            || state.runtime_hold.holds_runtime()
        {
            return false;
        }
        let row = match WsSessionPersistence::get_session_row(&self.write_pool, self.db_session_id)
            .await
        {
            Ok(row) => row,
            // Closing needs proof the turn is over; keep the runtime and retry
            // on a later tick.
            Err(error) => {
                warn!(self.db_session_id, %error, "could not read session status; keeping the unobserved runtime");
                return false;
            }
        };
        let has_pending_user_input = row.as_ref().is_some_and(|row| row.has_pending_user_input());
        // A `running` status means another device just dispatched a follow-up
        // into this same turn; don't close it out from under that new turn.
        let turn_running = row.is_some_and(|row| row.status == "running");
        if !should_close_orphaned(
            state.turn_state.is_between_turns(),
            state.turn_state.has_completed_turn(),
            has_pending_user_input,
            turn_running,
        ) {
            return false;
        }
        self.close_orphaned_runtime().await
    }

    /// Persist the runtime session id (so the conversation resumes intact),
    /// close the subprocess, and announce the session idle. Mirrors what the
    /// connection-disconnect path used to do eagerly — now deferred until the
    /// in-flight turn has actually finished.
    async fn close_orphaned_runtime(&self) -> bool {
        super::stream_reader_idle::retire_unobserved_runtime(self).await
    }
}

#[cfg(test)]
mod tests {
    use super::should_close_orphaned;

    #[test]
    fn closes_only_when_between_turns_after_a_result_with_no_pending_gate() {
        assert!(should_close_orphaned(true, true, false, false));
    }

    #[test]
    fn never_closes_mid_turn() {
        assert!(!should_close_orphaned(false, true, false, false));
    }

    #[test]
    fn never_closes_before_first_turn_completes() {
        assert!(!should_close_orphaned(true, false, false, false));
    }

    #[test]
    fn keeps_runtime_alive_while_a_gate_is_pending() {
        assert!(!should_close_orphaned(true, true, true, false));
    }

    #[test]
    fn never_closes_while_a_cross_device_followup_is_starting() {
        assert!(!should_close_orphaned(true, true, false, true));
    }
}
