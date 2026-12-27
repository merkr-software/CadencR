use tracing::{error, info};

use crate::restart_continuations::{mark_running_after_stop, TurnHandoff};
use crate::ws_session::persistence::WsSessionPersistence;
use crate::ws_session::runtime::helpers::{report_if_unsaved, AGENT_STOP_ESCALATED};
use cadencr_agents::adapter::{BackgroundAgentSignal, RuntimeError, RuntimeEvent};

use super::super::QueryState;
use super::stream_reader_task::{StreamReaderState, StreamReaderTask};

impl StreamReaderTask {
    pub(in crate::ws_session) async fn handle_reader_closed(&self, state: &mut StreamReaderState) {
        if self.discard_if_superseded("closed").await {
            return;
        }
        if let Some(generation) = self.finish_interruptions().await {
            self.handle_interrupted_end(state, generation).await;
        } else if self.terminated_by_quit() {
            info!(self.db_session_id, "agent stopped by the app quitting");
        } else if self.end_turn_cut_off_by_shutdown(state).await {
            // The next start resumes it; departing clients need no error.
        } else if self.stream_close_was_unexpected(state).await {
            let ended = "the agent process exited before finishing its turn";
            if !self.end_turn_for_live_resume(state, ended).await {
                self.handle_unexpected_stop(state).await;
            }
        } else {
            self.finish_deferred_reply_on_close(state).await;
            self.send_stream_closed(state).await;
        }
    }

    pub(in crate::ws_session) async fn handle_reader_error(
        &self,
        state: &mut StreamReaderState,
        error: RuntimeError,
    ) {
        if self.discard_if_superseded("failed").await {
            return;
        }
        // Only the end the quit itself caused: an error the agent hit just
        // before is still shown.
        let ended_by_quit = error.is_stop_escalation() && self.terminated_by_quit();
        if let Some(generation) = self.finish_interruptions().await {
            info!(
                self.db_session_id,
                error = %error,
                "runtime ended while processing an intentional interruption"
            );
            self.handle_interrupted_end(state, generation).await;
            if error.is_stop_escalation() && !ended_by_quit {
                // The stop happened, but by killing the runtime: whatever it
                // held (processes, MCP servers, unsaved state) is gone.
                self.persist_and_emit_error(AGENT_STOP_ESCALATED, error.to_string(), None)
                    .await;
            }
        } else if ended_by_quit {
            // The quit settles the turn and its transcript (`dev_quit`).
            info!(self.db_session_id, "agent stopped by the app quitting");
        } else if self.end_turn_cut_off_by_shutdown(state).await {
            info!(self.db_session_id, error = %error, "runtime failed while the service shut down");
        } else if crate::shared::shutdown_flag::is_shutting_down()
            && !self.stream_close_was_unexpected(state).await
        {
            // No turn ran: the shutdown (or the terminal's Ctrl-C reaching the
            // whole process group) ended an idle runtime, which needs no error.
            info!(self.db_session_id, error = %error, "idle runtime ended while the service shut down");
        } else if error.is_process_end()
            && self.stream_close_was_unexpected(state).await
            && self
                .end_turn_for_live_resume(state, &error.to_string())
                .await
        {
            // Resumed once the reader ends (`live_resume`), without an error.
        } else {
            self.handle_stream_error(state, error).await;
        }
    }

    fn terminated_by_quit(&self) -> bool {
        self.runtime_session_handle.as_ref().is_some_and(|runtime| {
            self.app_state
                .active_turns
                .quit_closes()
                .contains(self.db_session_id, runtime)
        })
    }

    /// A Stop between turns, while only background agents were running: the
    /// CLI stops them and acknowledges, but sends no `result` since no turn
    /// was running. Called when the last of them ended: that ends the stop.
    pub(in crate::ws_session) async fn end_background_only_stop(
        &self,
        state: &mut StreamReaderState,
    ) {
        if !state.turn_state.has_completed_turn() {
            return;
        }
        if let Some(generation) = self.take_background_stop(state).await {
            self.handle_interrupted_end(state, generation).await;
        }
    }

    /// End a turn the service's own shutdown cut off, without the "agent
    /// stopped unexpectedly" error: it is captured (here, when the capture at
    /// the start of shutdown missed it), and the next start marks the
    /// transcript and resumes the conversation (`restart_continuations`).
    /// Returns false when this close is not that.
    async fn end_turn_cut_off_by_shutdown(&self, state: &StreamReaderState) -> bool {
        if !crate::shared::shutdown_flag::is_shutting_down()
            || !self.stream_close_was_unexpected(state).await
        {
            return false;
        }
        info!(
            self.db_session_id,
            "agent turn ended by service shutdown; the next start resumes it"
        );
        let captured = crate::restart_continuations::capture_cut_off_turn(
            &self.write_pool,
            self.db_session_id,
        )
        .await;
        if captured {
            self.fail_receipts_and_pause("at shutdown").await;
        }
        true
    }

    /// End a turn that did not finish: prompts still waiting for a receipt
    /// failed, and the session is paused.
    pub(in crate::ws_session) async fn fail_receipts_and_pause(&self, context: &'static str) {
        if let Err(error) = crate::sessions::user_messages::resolve_pending_delivery_states(
            &self.write_pool,
            self.db_session_id,
            "delivery_failed",
        )
        .await
        {
            error!(self.db_session_id, error = %error, context, "failed to resolve pending prompt receipts");
        }
        self.check_write(
            WsSessionPersistence::mark_paused_static(&self.write_pool, self.db_session_id).await,
            "that the agent paused",
        )
        .await;
        self.app_state
            .active_turns
            .end_turn(self.db_session_id)
            .await;
    }

    pub(in crate::ws_session) async fn record_completed(&self) {
        let written =
            WsSessionPersistence::mark_completed_static(&self.write_pool, self.db_session_id).await;
        self.check_write(written, "that the agent finished").await;
        self.app_state
            .active_turns
            .end_turn(self.db_session_id)
            .await;
    }

    pub(in crate::ws_session) async fn record_running(&self) {
        let written =
            WsSessionPersistence::mark_running_static(&self.write_pool, self.db_session_id).await;
        self.finish_record_running(written).await;
    }

    /// A `Result` ended the turn while background work keeps the session
    /// visibly working: persist the boundary so a quit does not mistake the
    /// background work for a turn in progress.
    pub(super) async fn record_turn_ended_with_background_work(&self) {
        let written = WsSessionPersistence::mark_turn_ended_running_static(
            &self.write_pool,
            self.db_session_id,
        )
        .await;
        self.finish_record_running(written).await;
    }

    pub(super) async fn record_running_after_result(&self) {
        let written =
            mark_running_after_stop(&self.write_pool, self.db_session_id, TurnHandoff::Provider)
                .await;
        self.finish_record_running(written).await;
    }

    async fn finish_record_running(&self, written: Result<(), sqlx::Error>) {
        self.check_write(written, "that the agent is working").await;
        self.app_state
            .active_turns
            .resume_turn(self.db_session_id)
            .await;
    }

    /// Surface a session-state write that failed to every viewer.
    pub(in crate::ws_session) async fn check_write(
        &self,
        written: Result<(), sqlx::Error>,
        what: &str,
    ) {
        let senders = &self.feature_senders;
        report_if_unsaved(senders, self.feature_id, self.db_session_id, what, written).await;
    }

    pub(in crate::ws_session) async fn discard_superseded_event(&self) -> bool {
        self.discard_if_superseded("emitted an event").await
    }

    async fn finish_interruptions(&self) -> Option<u64> {
        let runtime = self.runtime_session_handle.as_ref()?;
        self.app_state
            .active_turns
            .finish_interruptions(self.db_session_id, runtime)
            .await
    }

    pub(in crate::ws_session) async fn take_interruption(&self) -> Option<u64> {
        let runtime = self.runtime_session_handle.as_ref()?;
        self.app_state
            .active_turns
            .take_interruption(self.db_session_id, runtime)
            .await
    }

    pub(super) async fn discard_stale_result(
        &self,
        state: &mut StreamReaderState,
        event: &RuntimeEvent,
    ) {
        // The older work finished even though a newer prompt owns the turn.
        if let Some(signal @ BackgroundAgentSignal::Finished { .. }) =
            event.background_agent_signal()
        {
            state.turn_state.track_background_agent(signal);
        }
        let _ = self.take_background_stop(state).await;
    }

    /// A background notification and a detached result can both release old
    /// work while a new prompt is preparing. Neither can answer its Stop.
    async fn take_background_stop(&self, state: &StreamReaderState) -> Option<u64> {
        let generation = state.turn_state.detached_result_generation()?;
        let runtime = self.runtime_session_handle.as_ref()?.upgrade()?;
        self.app_state
            .active_turns
            .clear_interruption(self.db_session_id, generation, &runtime)
            .await
            .then_some(generation)
    }

    async fn discard_if_superseded(&self, action: &str) -> bool {
        if self.runtime_is_current().await {
            return false;
        }
        let _ = self.finish_interruptions().await;
        info!(
            self.db_session_id,
            action, "superseded runtime stream ended without affecting the current turn"
        );
        true
    }

    pub(super) async fn runtime_is_current(&self) -> bool {
        if self.runtime_session_handle.is_none() {
            return true;
        }
        let sessions = self.sdk_sessions.lock().await;
        self.owns_runtime(sessions.get(&self.db_session_id))
    }

    pub(super) fn owns_runtime(&self, handle: Option<&super::super::SdkHandle>) -> bool {
        let Some(runtime) = self.runtime_session_handle.as_ref() else {
            return true;
        };
        let Some(QueryState::Active { query, .. }) = handle.map(|handle| &handle.state) else {
            return false;
        };
        std::sync::Weak::ptr_eq(&std::sync::Arc::downgrade(query), runtime)
    }
}
