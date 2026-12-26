use crate::domain::telemetry::{
    models::{TurnOutcome, TurnSummary},
    turn_completed,
};
use crate::domain::ws_session::protocol::WsSessionEvent;

use axum::extract::ws::Message;
use tracing::{error, info};

use crate::domain::agents::adapter::{RuntimeError, RuntimeEvent};
use crate::domain::conversations::host::ConversationsHost;
use crate::domain::session_status::AgentStatus;
use crate::domain::ws_session::persistence::{
    raw_event_with_agent_message_id, PersistedEventRef, WsSessionPersistence,
};
use crate::domain::ws_session::protocol::{SessionEndedPayload, SessionErrorPayload, WsEnvelope};

use super::stream_diagnostics::append_diagnostics_note;
use super::stream_reader_task::{StreamReaderState, StreamReaderTask};
use super::stream_reader_turn_state::{TurnEnd, TurnResult};

impl StreamReaderTask {
    pub(super) async fn record_turn_outcome(
        &self,
        state: &StreamReaderState,
        outcome: TurnOutcome,
    ) {
        let stopped = matches!(outcome, TurnOutcome::Interrupted);
        self.settle_followups(stopped, false).await;
        turn_completed(TurnSummary::new(
            outcome,
            &self.runtime_provider,
            state.turn_state.elapsed_seconds(),
        ))
        .await;
    }

    pub(in crate::domain::ws_session) async fn runtime_event_envelope(
        &self,
        state: &mut StreamReaderState,
        runtime_event: &RuntimeEvent,
        persisted_message: Option<PersistedEventRef>,
        current_model: Option<&str>,
        result: Option<TurnResult>,
    ) -> Option<WsEnvelope> {
        if let Some(result) = result {
            return self.result_envelope(state, result).await;
        }
        // Phase 3 migration seam: v1 index-based events are assigned stable
        // canonical ids and materialized before the legacy desktop projection.
        // Keeping this immediately consumed prevents an unwired shadow model.
        state
            .canonical_projection
            .apply_runtime_event(runtime_event);
        // Init and Other are operational signals, not transcript blocks. Their
        // meaningful state has already been consumed by the stream reader
        // (runtime id, MCP servers, usage, permissions, and provider-specific
        // observers), so forwarding their provider-native raw JSON only makes
        // the desktop parser warn about an unknown message type.
        if runtime_event.is_operational_only() {
            return None;
        }
        let projected_model = state
            .canonical_projection
            .model_for_event(runtime_event)
            .or(current_model);
        let mut block =
            raw_event_with_agent_message_id(runtime_event.raw_json(), persisted_message);
        // Stamp the active model onto the live block (`current_model` is set only
        // for stream events). The block created on `content_block_start` would
        // otherwise rely on the client having applied `message_start` first —
        // unreliable for a remote device that joined the turn late, which then
        // renders the model as "unknown".
        if let (Some(model), serde_json::Value::Object(object)) = (projected_model, &mut block) {
            object.insert(
                "model".to_string(),
                serde_json::Value::String(model.to_string()),
            );
        }
        // Likewise the tool a delta continues: a viewer that attached after the
        // block started would not know which one the input belongs to.
        if let (Some((id, name)), serde_json::Value::Object(object)) = (
            state
                .canonical_projection
                .tool_for_input_delta(runtime_event),
            &mut block,
        ) {
            object.insert("tool_use_id".to_string(), id.into());
            object.insert("tool_name".to_string(), name.into());
        }
        Some(state.next_message_envelope(block))
    }

    async fn result_envelope(
        &self,
        state: &mut StreamReaderState,
        result: TurnResult,
    ) -> Option<WsEnvelope> {
        state.canonical_projection.finish_turn();
        state.turn_state.mark_result();

        if result.end == TurnEnd::Superseded {
            return None;
        }

        // Withhold the terminal frame and preserve the clock while a
        // background agent keeps the session working (issue #58).
        if result.held {
            if result.settles_prompt {
                self.settle_prompt_result(state, result.end).await;
            }
            self.record_turn_ended_with_background_work().await;
            return None;
        }
        if let TurnEnd::Interrupted(_) = result.end {
            return Some(
                self.interrupted_result_envelope(state, result.settles_prompt)
                    .await,
            );
        }

        self.record_completed().await;
        if result.settles_prompt {
            self.settle_prompt_result(state, result.end).await;
        }
        if let Some(gate) = self.gate_left_pending().await {
            self.show_gate_left_pending(gate);
        } else {
            // A result reporting failure ends the turn as failed. A surfaced
            // error alone does not: an unrecognized message or a retried
            // provider error still lets the turn complete.
            let status_tx = &self.session_status_tx;
            if result.end == TurnEnd::Failed {
                status_tx.broadcast_turn_failed(self.db_session_id, self.feature_id);
                self.plan_provider_resume(state, result.resume_support)
                    .await;
            } else {
                status_tx.broadcast(self.db_session_id, self.feature_id, AgentStatus::Idle, None);
            }
        }
        Some(Self::ended_envelope(state, "turn_complete"))
    }

    async fn settle_prompt_result(&self, state: &StreamReaderState, end: TurnEnd) {
        let outcome = match end {
            TurnEnd::Failed => TurnOutcome::Failed,
            TurnEnd::Completed => TurnOutcome::Completed,
            TurnEnd::Interrupted(_) | TurnEnd::Superseded => return,
        };
        self.record_turn_outcome(state, outcome).await;
        if let Err(error) = crate::domain::sessions::user_messages::resolve_pending_delivery_states(
            &self.write_pool,
            self.db_session_id,
            "delivery_unknown",
        )
        .await
        {
            error!(self.db_session_id, error = %error, "failed to resolve pending prompt receipts at turn end");
        }
    }

    async fn interrupted_result_envelope(
        &self,
        state: &mut StreamReaderState,
        settles_prompt: bool,
    ) -> WsEnvelope {
        state.runtime_hold.lock().deferred_reply = None;
        self.record_completed().await;
        if settles_prompt {
            self.record_turn_outcome(state, TurnOutcome::Interrupted)
                .await;
        }
        // Both ways a stopped turn ends (its runtime's interrupted result, or
        // the runtime closing mid-interrupt) pass here exactly once.
        self.check_write(
            crate::domain::restart_continuations::write_stop_marker(
                &self.write_pool,
                self.db_session_id,
            )
            .await,
            "the interruption marker",
        )
        .await;
        self.app_state.user_stopped(self.db_session_id).await;
        if let Some(gate) = self.gate_left_pending().await {
            self.show_gate_left_pending(gate);
        } else {
            self.session_status_tx.broadcast(
                self.db_session_id,
                self.feature_id,
                AgentStatus::Idle,
                None,
            );
        }
        Self::ended_envelope(state, "turn_interrupted")
    }

    fn ended_envelope(state: &mut StreamReaderState, reason: &str) -> WsEnvelope {
        WsSessionEvent::Ended(SessionEndedPayload {
            reason: reason.into(),
            received_prompt_message_uuids: std::mem::take(&mut state.received_prompt_message_uuids),
        })
        .envelope()
        .expect("session event payload should serialize")
    }

    pub(in crate::domain::ws_session) async fn handle_stream_error(
        &self,
        state: &mut StreamReaderState,
        error: RuntimeError,
    ) {
        self.record_turn_outcome(state, TurnOutcome::Failed).await;
        let code = error.session_error_code();
        let mut message = error.to_string();
        error!(self.db_session_id, error = %message, "SDK stream error");
        let dump = state
            .diagnostics
            .dump(self.db_session_id, code, Some(&message));
        append_diagnostics_note(&mut message, self.db_session_id, dump);
        let receipts = std::mem::take(&mut state.received_prompt_message_uuids);
        self.surface_session_error(code, message, receipts).await;
        self.check_quota_after_turn(Some(Some(code.to_owned())))
            .await;
    }

    /// Persist an error message, pause the session, announce idle, and emit a
    /// live `session.error` — the one proven path the frontend already renders.
    /// Shared by [`Self::handle_stream_error`] and the mid-turn stream-close
    /// path so a surfaced error always looks the same to the client.
    async fn surface_session_error(
        &self,
        code: &str,
        message: String,
        received_prompt_message_uuids: Vec<String>,
    ) {
        self.fail_receipts_and_pause("after stream error").await;
        // The error row goes before the turn's closing line, which the failed
        // transition queues.
        self.persist_and_emit_error_with_receipts(
            code,
            message.clone(),
            None,
            received_prompt_message_uuids,
        )
        .await;
        self.session_status_tx
            .broadcast_turn_failed(self.db_session_id, self.feature_id);
        let reported = match self.app_state.owed_replies(self.db_session_id).await {
            Ok(replies) => replies.failed(&message).await,
            Err(error) => Err(error),
        };
        if let Err(error) = reported {
            self.report_reply_error(error).await;
        }
    }

    /// Persist an `error` message and emit a live, mirrored `session.error` —
    /// the one path the frontend already renders. Does NOT change session
    /// status; callers that must pause the session (e.g.
    /// [`Self::surface_session_error`]) do so themselves first. Shared with the
    /// keep-the-turn-alive provider-error / unrecognized-message paths in
    /// `stream_reader_task_event`.
    pub(in crate::domain::ws_session) async fn persist_and_emit_error(
        &self,
        code: &str,
        message: String,
        parent_tool_use_id: Option<&str>,
    ) {
        self.persist_and_emit_error_with_receipts(code, message, parent_tool_use_id, Vec::new())
            .await;
    }

    async fn persist_and_emit_error_with_receipts(
        &self,
        code: &str,
        message: String,
        parent_tool_use_id: Option<&str>,
        received_prompt_message_uuids: Vec<String>,
    ) {
        WsSessionPersistence::persist_error_message_static(
            &self.write_pool,
            self.db_session_id,
            &message,
            parent_tool_use_id,
        )
        .await;
        let err_env = WsSessionEvent::Error(SessionErrorPayload {
            code: code.into(),
            message,
            received_prompt_message_uuids,
            ..Default::default()
        })
        .envelope()
        .expect("session event payload should serialize");
        self.publish(Message::Text(String::from(err_env).into()))
            .await;
    }

    /// The SDK stream closed cleanly (no error) while a turn was still in
    /// progress — i.e. the `claude` process went away before emitting its
    /// `Result`. The SDK already surfaces a non-zero/`stderr` exit as an error
    /// (handled via [`Self::handle_stream_error`]); this covers the genuinely
    /// silent case (clean code-0 exit, empty stderr) so the user sees an error
    /// instead of an agent that simply froze.
    pub(in crate::domain::ws_session) async fn handle_unexpected_stop(
        &self,
        state: &mut StreamReaderState,
    ) {
        self.record_turn_outcome(state, TurnOutcome::Failed).await;
        error!(
            self.db_session_id,
            "SDK stream closed mid-turn without a result"
        );
        // The desktop knows this sentence (`agent-error-presentation.ts`).
        let mut message = "The agent stopped unexpectedly before finishing its turn.".to_string();
        let dump = state
            .diagnostics
            .dump(self.db_session_id, "AGENT_STOPPED", None);
        append_diagnostics_note(&mut message, self.db_session_id, dump);
        let receipts = std::mem::take(&mut state.received_prompt_message_uuids);
        self.surface_session_error("AGENT_STOPPED", message, receipts)
            .await;
    }

    /// End an intentionally interrupted turn without an error bubble,
    /// diagnostics dump, or failed parent reply. If a newer prompt has already
    /// started, its generation remains running; otherwise the stopped child
    /// becomes idle and can be resumed by the next message.
    pub(in crate::domain::ws_session) async fn handle_interrupted_end(
        &self,
        state: &mut StreamReaderState,
        interrupted_generation: u64,
    ) {
        info!(
            self.db_session_id,
            interrupted_generation, "agent turn stopped intentionally"
        );
        let turns = &self.app_state.active_turns;
        let guard = turns.lock_turn_generation(self.db_session_id).await;
        if !turns
            .is_current_generation(self.db_session_id, interrupted_generation)
            .await
        {
            self.settle_followups(true, true).await;
            return;
        }
        let end_env = self.interrupted_result_envelope(state, true).await;
        self.publish(Message::Text(String::from(end_env).into()))
            .await;
        drop(guard);
        self.after_stopped_turn(interrupted_generation).await;
    }

    pub(in crate::domain::ws_session) async fn send_stream_closed(
        &self,
        state: &mut StreamReaderState,
    ) {
        info!(self.db_session_id, "SDK stream closed");
        let end_env = Self::ended_envelope(state, "stream_closed");
        self.publish(Message::Text(String::from(end_env).into()))
            .await;
    }
}
