//! An idle session can still owe its requester a reply. The reader owns the
//! deadline, so neither a stale timer nor a closed runtime can answer a later
//! request. The waits themselves stay armed in SQLite across a restart.
use std::time::Duration;
use tokio::time::Instant;

use super::super::helpers::broadcast_session_error;
use super::stream_reader_task::{StreamReaderState, StreamReaderTask};
use super::stream_reader_turn_state::{TurnEnd, TurnResult};
use crate::domain::agents::adapter::RuntimeEvent;
use crate::domain::mcp::control::reply_wait::{TurnReplies, Waiting};
use crate::domain::restart_continuations::is_shutting_down;
use crate::error::AppError;

/// Longer than a full scheduled wake-up and long hook chains, but finite
/// even for servers and monitors. Further wake turns do not reset it.
const MAX_WAIT: Duration = Duration::from_secs(2 * 60 * 60);

#[derive(Debug)]
pub(super) struct DeferredReply {
    replies: TurnReplies,
    generation: Option<u64>,
    deadline: Instant,
}

impl StreamReaderTask {
    pub(super) async fn capture_replies(&self, result: Option<TurnResult>) -> Option<TurnReplies> {
        let result = result?;
        if result.held || matches!(result.end, TurnEnd::Interrupted(_) | TurnEnd::Superseded) {
            return None;
        }
        match TurnReplies::capture(&self.write_pool, self.db_session_id).await {
            Ok(replies) => Some(replies),
            Err(error) => {
                self.report_reply_error(error).await;
                None
            }
        }
    }

    pub(super) async fn reply_after_result(
        &self,
        state: &StreamReaderState,
        event: &RuntimeEvent,
        replies: TurnReplies,
    ) {
        self.release_on_new_prompt(state).await;
        {
            let mut hold = state.runtime_hold.lock();
            let previous = hold.deferred_reply.take();
            if event.result_error().is_none() && hold.awaits_reply_turn() {
                if replies.boundary().is_some() {
                    hold.deferred_reply = Some(DeferredReply {
                        replies,
                        generation: state.turn_state.detached_result_generation(),
                        deadline: previous
                            .map_or_else(|| Instant::now() + MAX_WAIT, |d| d.deadline),
                    });
                }
                return;
            }
        }
        // The answer reads every text since its request, so the turns this
        // one settled count too (see `TurnReplies`).
        let result = match event.result_error() {
            Some(error) => replies.failed(&self.app_state, &error.message).await,
            None => replies.complete(&self.app_state).await,
        };
        if let Err(error) = result {
            self.report_reply_error(error).await;
        }
    }

    /// A provider wake keeps the generation. A fresh prompt gets its own
    /// answer, and closes the old request as a partial update: the texts
    /// written for it so far.
    pub(super) async fn release_on_new_prompt(&self, state: &StreamReaderState) {
        let changed = state
            .runtime_hold
            .lock()
            .deferred_reply
            .as_ref()
            .is_some_and(|d| {
                if state.turn_state.has_completed_turn() {
                    state.turn_state.detached_result_generation() != d.generation
                } else {
                    !state.turn_state.active_in(d.generation)
                }
            });
        if changed {
            self.release_deferred(state, Some(Waiting::NewPrompt)).await;
        }
    }

    /// A count change or timer expiry cannot prove another result arrived.
    /// Check the ceiling between events too, even on a noisy runtime, and
    /// complete a reply whose resume turn never came (nothing runs any more:
    /// the reply is complete as it stands).
    pub(super) async fn check_deferred_reply(&self, state: &StreamReaderState) {
        if !state.turn_state.has_completed_turn() || !state.live_background_agents.is_empty() {
            return;
        }
        let (expired, settled) = {
            let hold = state.runtime_hold.lock();
            match hold.deferred_reply.as_ref() {
                Some(deferred) if !hold.stop_pending() => (
                    Instant::now() >= deferred.deadline,
                    hold.resume_turn_overdue(),
                ),
                _ => (false, false),
            }
        };
        if !(expired || settled) || !self.runtime_is_current().await {
            return;
        }
        let waiting = (!settled).then_some(Waiting::Timeout);
        self.release_deferred(state, waiting).await;
    }

    pub(super) async fn finish_deferred_reply_on_close(&self, state: &StreamReaderState) {
        self.release_deferred(state, Some(Waiting::Closed)).await;
    }

    /// Answer the deferred reply: complete, or a partial update when
    /// `waiting` says why. A service shutting down leaves its wait armed.
    async fn release_deferred(&self, state: &StreamReaderState, waiting: Option<Waiting>) {
        let Some(pending) = state.runtime_hold.lock().deferred_reply.take() else {
            return;
        };
        if is_shutting_down() {
            return;
        }
        let result = match waiting {
            Some(reason) => pending.replies.waiting(&self.app_state, reason).await,
            None => pending.replies.complete(&self.app_state).await,
        };
        if let Err(error) = result {
            self.report_reply_error(error).await;
        }
    }

    pub(super) async fn report_reply_error(&self, error: AppError) {
        tracing::error!(self.db_session_id, %error, "failed to deliver MCP session reply");
        broadcast_session_error(
            &self.feature_senders,
            self.feature_id,
            "SESSION_REPLY_FAILED",
            format!("Could not deliver the session reply: {error}"),
        )
        .await;
    }
}
