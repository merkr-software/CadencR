//! A turn that failed while the service kept running, resumed by Cadencr
//! (`restart_continuations::live`) instead of left on an error: its agent
//! process ended mid-turn, or the provider stayed unreachable after the
//! runtime's own retries. The reader decides and ends the turn; the resume
//! itself starts once the turn's end reached the clients, off the reader.

use std::time::Duration;

use axum::extract::ws::Message;
use tokio::sync::broadcast::error::RecvError;
use tokio::time::Instant;
use tracing::{error, info, warn};

use crate::app_state::AppState;
use crate::domain::agents::adapter::HistoryContext;
use crate::domain::agents::providers::runtime_adapter;
use crate::domain::restart_continuations::{
    self as continuations, LiveFailure, LivePlan, LiveTurn, ProviderHistory, UndeliveredPrompt,
};
use crate::domain::session_status::AgentStatus;
use crate::domain::telemetry::models::TurnOutcome;
use crate::domain::ws_session::persistence::WsSessionPersistence;
use crate::domain::ws_session::protocol::{
    SessionStreamStatusPayload, StreamStatusState, WsEnvelope, WsSessionEvent,
};
use crate::domain::ws_session::runtime::helpers::broadcast_session_error;
use crate::error::AppError;

use super::resume_admission::{is_superseded, ResumeAdmission};
use super::stream_reader_resume::runtime_resume_support;
use super::stream_reader_task::{StreamReaderState, StreamReaderTask};

/// A resume the reader planned, started once the failed turn's end went out.
pub(super) struct LiveResumeLaunch {
    turn: LiveTurn,
    attempt: i64,
    undelivered: Vec<UndeliveredPrompt>,
    /// Newest user message when the turn failed: a later one means the user
    /// (or the prompt queue) already moved the conversation on.
    last_user_message_id: i64,
}

impl StreamReaderTask {
    /// The agent process ended mid-turn (`ended` says how). Ends the turn
    /// without an error and plans its resume. False when the turn had not
    /// started or the guards leave it to the user, who then sees the error.
    pub(super) async fn end_turn_for_live_resume(
        &self,
        state: &mut StreamReaderState,
        ended: &str,
    ) -> bool {
        if state.turn_state.is_between_turns() {
            return false;
        }
        let support = runtime_resume_support(self.runtime_session_handle.as_ref()).await;
        let Some(mut launch) = self
            .plan_live_resume(state, LiveFailure::AgentExited, support)
            .await
        else {
            return false;
        };
        let adapter = runtime_adapter(&self.runtime_provider);
        let history = match (
            adapter.as_ref().and_then(|a| a.session_branching()),
            self.history_session(state).await,
        ) {
            (Some(reader), Some(session)) => Some(ProviderHistory { reader, session }),
            _ => None,
        };
        launch.undelivered = match continuations::withdraw_undelivered_prompts(
            &self.write_pool,
            self.db_session_id,
            history,
        )
        .await
        {
            Ok(prompts) => prompts,
            Err(error) => {
                error!(self.db_session_id, %error, "could not read the prompts the dead agent never received");
                return false;
            }
        };
        warn!(
            self.db_session_id,
            ended,
            attempt = launch.attempt,
            "agent process ended mid-turn; resuming it"
        );
        self.record_turn_outcome(state, TurnOutcome::Failed).await;
        match state
            .diagnostics
            .dump(self.db_session_id, "AGENT_EXITED", Some(ended))
        {
            Ok(path) => {
                info!(self.db_session_id, path = %path.display(), "stream diagnostics saved")
            }
            Err(error) => warn!(self.db_session_id, %error, "failed to save stream diagnostics"),
        }
        let closed = continuations::close_cut_off_tool_calls(&self.write_pool, self.db_session_id)
            .await
            .map(|_| ());
        self.check_write(closed, "that the agent's running tools were interrupted")
            .await;
        self.fail_receipts_and_pause("before resuming a dead agent")
            .await;
        self.send_stream_closed(state).await;
        state.live_resume = Some(launch);
        true
    }

    /// Where the dead runtime's provider keeps the session's history.
    async fn history_session(&self, state: &StreamReaderState) -> Option<HistoryContext> {
        let runtime_session_id = state.runtime_session_id.clone()?;
        let sessions = self.sdk_sessions.lock().await;
        let config = &sessions.get(&self.db_session_id)?.config;
        Some(HistoryContext {
            cwd: config.cwd.clone(),
            profile: config.claude_profile.clone(),
            runtime_session_id,
        })
    }

    /// The turn just failed: plan its resume when the provider error it
    /// reported is one its adapter calls transient (a lost connection, a
    /// server-side failure), as opposed to a refused request.
    pub(super) async fn plan_provider_resume(
        &self,
        state: &mut StreamReaderState,
        support: Option<bool>,
    ) {
        let Some(code) = state.turn_state.provider_error_code() else {
            return;
        };
        let transient = runtime_adapter(&self.runtime_provider)
            .is_some_and(|adapter| adapter.provider_error_is_transient(code));
        if transient {
            state.live_resume = self
                .plan_live_resume(state, LiveFailure::ProviderUnavailable, support)
                .await;
        }
    }

    async fn plan_live_resume(
        &self,
        state: &StreamReaderState,
        failure: LiveFailure,
        support: Option<bool>,
    ) -> Option<LiveResumeLaunch> {
        // A session id the runtime cannot resume would restart the
        // conversation blank: the user gets the error instead.
        let has_resume_id = state.runtime_session_id.is_some()
            // A runtime already gone says nothing against resuming.
            && support != Some(false);
        let turn = LiveTurn {
            feature_id: self.feature_id,
            session_id: self.db_session_id,
            failure,
            has_resume_id,
        };
        let planned = continuations::plan_live_resume(&self.write_pool, &turn).await;
        let last_user_message_id = last_user_message_id(&self.write_pool, self.db_session_id).await;
        match (planned, last_user_message_id) {
            (Ok(LivePlan::Resume { attempt }), Ok(last_user_message_id)) => {
                Some(LiveResumeLaunch {
                    turn,
                    attempt,
                    undelivered: Vec::new(),
                    last_user_message_id,
                })
            }
            (Ok(LivePlan::Skip(reason)), _) => {
                info!(
                    self.db_session_id,
                    ?failure,
                    reason,
                    "failed turn left to the user"
                );
                None
            }
            (Err(error), _) => {
                error!(self.db_session_id, %error, "could not decide whether to resume the failed turn");
                None
            }
            (_, Err(error)) => {
                error!(self.db_session_id, %error, "could not read the conversation's last prompt");
                None
            }
        }
    }

    /// Start the resume this reader planned, if any.
    pub(super) fn launch_live_resume(&self, state: &mut StreamReaderState) {
        if let Some(launch) = state.live_resume.take() {
            launch.start(self.app_state.clone());
        }
    }
}

/// Retire the ended reader's session, then start the resume it planned: the
/// dead runtime's handle is gone by then, so the resume spawns a new one.
pub(super) async fn prune_then_resume(
    app_state: AppState,
    session_id: i64,
    resume: Option<LiveResumeLaunch>,
) {
    app_state
        .session_runtimes
        .prune_session(session_id, &app_state.ws_feature_senders)
        .await;
    if let Some(resume) = resume {
        resume.start(app_state);
    }
}

impl LiveResumeLaunch {
    fn start(self, state: AppState) {
        tokio::spawn(async move { self.run(&state).await });
    }

    async fn run(self, state: &AppState) {
        let delay = self.turn.failure.delay(self.attempt);
        if !delay.is_zero() {
            self.wait(state, delay).await;
        }
        let session_id = self.turn.session_id;
        match self.no_longer_wanted(state, !delay.is_zero()).await {
            Ok(Some(reason)) => info!(session_id, reason, "automatic resume dropped"),
            Ok(None) => {
                let turn = self.turn;
                let admission = ResumeAdmission {
                    last_user_message_id: self.last_user_message_id,
                };
                match continuations::resume_live(state, &turn, self.undelivered, admission).await {
                    Ok(()) => {}
                    // A prompt or a Stop overtook the resume at its admission.
                    Err(error) if is_superseded(&error) => info!(
                        session_id,
                        "conversation moved on; automatic resume withdrawn"
                    ),
                    Err(error) => report_failure(state, &turn, &error.to_string()).await,
                }
            }
            Err(error) => {
                let why = format!("could not read the conversation: {error}");
                report_failure(state, &self.turn, &why).await;
            }
        }
    }

    /// Why the resume must not start after all. The guards passed when the
    /// turn failed; only a wait leaves time to archive the conversation or to
    /// turn the setting off.
    async fn no_longer_wanted(
        &self,
        state: &AppState,
        waited: bool,
    ) -> Result<Option<&'static str>, AppError> {
        if continuations::is_shutting_down() {
            return Ok(Some("service shutting down"));
        }
        if self.superseded(state).await? {
            return Ok(Some("conversation moved on"));
        }
        if waited {
            let plan = continuations::plan_live_resume(&state.write_pool, &self.turn).await?;
            if let LivePlan::Skip(reason) = plan {
                return Ok(Some(reason));
            }
        }
        Ok(None)
    }

    /// Wait out `delay` and say so, until the conversation works again on its
    /// own: a turn started meanwhile shows its own state.
    async fn wait(&self, state: &AppState, delay: Duration) {
        let mut statuses = state.session_status_tx.subscribe();
        let resume_at = Instant::now() + delay;
        let reason = format!("Cadencr retries in {} s", delay.as_secs());
        self.publish_stream_status(state, StreamStatusState::Degraded, Some(reason))
            .await;
        let works_again = async {
            loop {
                match statuses.recv().await {
                    Ok(event)
                        if event.session_id == self.turn.session_id
                            && event.status == AgentStatus::Agent =>
                    {
                        return;
                    }
                    // Missed events: the live book knows whether a turn runs.
                    Err(RecvError::Lagged(_)) => {
                        let running = state
                            .session_status_tx
                            .busy_non_gate_feature_id(self.turn.session_id);
                        if running.is_some() {
                            return;
                        }
                    }
                    Err(RecvError::Closed) => std::future::pending::<()>().await,
                    Ok(_) => {}
                }
            }
        };
        tokio::select! {
            () = tokio::time::sleep_until(resume_at) => {}
            () = works_again => {}
        }
        self.publish_stream_status(state, StreamStatusState::Recovered, None)
            .await;
        tokio::time::sleep_until(resume_at).await;
    }

    async fn superseded(&self, state: &AppState) -> Result<bool, sqlx::Error> {
        let status: String = sqlx::query_scalar("SELECT status FROM agent_sessions WHERE id = ?")
            .bind(self.turn.session_id)
            .fetch_one(&state.write_pool)
            .await?;
        let last = last_user_message_id(&state.write_pool, self.turn.session_id).await?;
        Ok(status == "running" || last > self.last_user_message_id)
    }

    async fn publish_stream_status(
        &self,
        state: &AppState,
        status: StreamStatusState,
        reason: Option<String>,
    ) {
        let payload = SessionStreamStatusPayload {
            state: status,
            reason,
        };
        let envelope = WsEnvelope::session_event(&WsSessionEvent::StreamStatus(payload))
            .expect("stream status payload should serialize");
        state
            .ws_feature_senders
            .broadcast_all(
                self.turn.feature_id,
                &Message::Text(String::from(envelope).into()),
            )
            .await;
    }
}

async fn last_user_message_id(
    pool: &sqlx::SqlitePool,
    session_id: i64,
) -> Result<i64, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT COALESCE(MAX(id), 0) FROM agent_messages
         WHERE session_id = ? AND message_type = 'user_message'",
    )
    .bind(session_id)
    .fetch_one(pool)
    .await
}

/// The resume itself failed: say so where the turn's error would have been.
async fn report_failure(state: &AppState, turn: &LiveTurn, why: &str) {
    let message = match turn.failure {
        LiveFailure::AgentExited => format!(
            "The agent process stopped unexpectedly and Cadencr could not start it again: {why}"
        ),
        LiveFailure::ProviderUnavailable => {
            format!("Cadencr could not resume the conversation after the provider failed: {why}")
        }
    };
    error!(turn.session_id, %message, "automatic resume failed");
    WsSessionPersistence::persist_error_message_static(
        &state.write_pool,
        turn.session_id,
        &message,
        None,
    )
    .await;
    broadcast_session_error(
        &state.ws_feature_senders,
        turn.feature_id,
        "SDK_ERROR",
        message,
    )
    .await;
    if turn.failure == LiveFailure::AgentExited {
        // That turn never reported its end: it was resuming.
        state
            .session_status_tx
            .broadcast_turn_failed(turn.session_id, turn.feature_id);
    }
}
