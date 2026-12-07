//! What the stream reader does while no runtime event arrives: pace its
//! periodic work, probe the owner socket, and retire a runtime whose provider
//! process is no longer needed.
//!
//! A runtime is retired only between turns, after a completed turn, with no
//! background work owed and no prompt being delivered, in two cases:
//!
//! - nobody views the feature any more ([`Retirement::Unobserved`]);
//! - viewers remain, but it has been at rest for [`IDLE_RUNTIME_GRACE`] and
//!   its provider can resume the conversation ([`Retirement::Idle`]).
//!
//! Retiring persists the resume point, closes the provider process (and the
//! MCP servers it started), and leaves the handle `Pending`: the next prompt
//! resumes the same conversation in a fresh process.
//!
//! The retirement itself is atomic against pending prompt deliveries.

use std::time::Duration;

use tokio::time::Instant;

use super::super::helpers::{persist_and_close_runtime, persistable_resume_sid};
use super::super::QueryState;
use super::stream_reader_resume::pending_options;
use super::stream_reader_task::{StreamReaderState, StreamReaderTask};
use crate::domain::session_status::AgentStatus;
use crate::domain::ws_session::persistence::WsSessionPersistence;
use crate::domain::ws_session::protocol::{SessionEndedPayload, WsEnvelope, WsSessionEvent};
use crate::domain::ws_session::runtime::helpers::RuntimeCloseContext;
use axum::extract::ws::Message;

/// Debounce provider completion checks long enough for normal events to arrive.
const PROVIDER_RECONCILE_IDLE: Duration = Duration::from_millis(750);
/// Wake-up period while a turn or background work may still need the reader.
const ACTIVE_TICK: Duration = Duration::from_millis(500);
/// Wake-up period of a runtime at rest, where only retirement checks remain.
const IDLE_TICK: Duration = Duration::from_secs(5);
/// How often the owner socket is probed. A write to a half-open remote socket
/// eventually fails and closes it, which unregisters that viewer.
const LIVENESS_PING_INTERVAL: Duration = Duration::from_secs(30);
/// How long a runtime at rest keeps its provider process while viewers remain.
pub(super) const IDLE_RUNTIME_GRACE: Duration = Duration::from_secs(10 * 60);

/// Why a runtime is retired (see the module docs).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Retirement {
    Unobserved,
    Idle,
}

/// Pacing of the reader's periodic work, owned by its loop.
pub(super) struct ReaderClock {
    last_ping: Instant,
    /// A refused idle retirement (no resume point, a delivery in flight) is
    /// retried once per grace period, not on every tick.
    next_idle_retirement: Instant,
    /// Since when the runtime has been at rest. Operational frames the CLI
    /// sends between turns (command lists, rate-limit notices) do not count as
    /// activity: only a new turn or background work ends the rest.
    rested_since: Option<Instant>,
    /// Next tick while at rest. Kept across events so that frames arriving
    /// more often than [`IDLE_TICK`] cannot postpone the retirement checks.
    rest_tick: Option<Instant>,
}

impl ReaderClock {
    pub(super) fn new() -> Self {
        let now = Instant::now();
        Self {
            last_ping: now,
            next_idle_retirement: now,
            rested_since: None,
            rest_tick: None,
        }
    }

    /// Whether to probe the owner socket on this tick.
    pub(super) fn liveness_ping_due(&mut self) -> bool {
        if self.last_ping.elapsed() < LIVENESS_PING_INTERVAL {
            return false;
        }
        self.last_ping = Instant::now();
        true
    }

    /// When the reader wakes up if no event arrives first. Called before every
    /// wait, so it also tracks when the runtime came to rest.
    pub(super) fn next_tick(&mut self, state: &StreamReaderState) -> Instant {
        let now = Instant::now();
        if !(at_rest(state) && state.live_background_agents.is_empty()) {
            self.rested_since = None;
            self.rest_tick = None;
            return now + ACTIVE_TICK;
        }
        if self.rested_since.is_none() {
            // The first check after a turn stays prompt: a turn that ended
            // with nobody watching is retired at once.
            self.rested_since = Some(now);
            return *self.rest_tick.insert(now + ACTIVE_TICK);
        }
        match self.rest_tick {
            Some(tick) if tick > now => tick,
            _ => *self.rest_tick.insert(now + IDLE_TICK),
        }
    }

    /// How long the runtime has been at rest, zero while it is not.
    fn rested_for(&self) -> Duration {
        self.rested_since
            .map_or(Duration::ZERO, |since| since.elapsed())
    }
}

/// Between turns after a completed one, with no work the runtime owes a resume.
fn at_rest(state: &StreamReaderState) -> bool {
    state.turn_state.is_between_turns()
        && state.turn_state.has_completed_turn()
        && !state.runtime_hold.holds_runtime()
}

/// Which retirement this tick may attempt, from what the reader knows without
/// reading the database. `rested_for` stays zero while background agents run;
/// `retry_allowed` is false while a refused idle retirement waits for its
/// next attempt.
fn retirement_due(
    unobserved: bool,
    rested_for: Duration,
    retry_allowed: bool,
) -> Option<Retirement> {
    if unobserved {
        return Some(Retirement::Unobserved);
    }
    (rested_for >= IDLE_RUNTIME_GRACE && retry_allowed).then_some(Retirement::Idle)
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
pub(super) fn should_close_orphaned(
    between_turns: bool,
    saw_result: bool,
    has_pending_user_input: bool,
    turn_running: bool,
) -> bool {
    between_turns && saw_result && !has_pending_user_input && !turn_running
}

impl StreamReaderTask {
    /// Retire the runtime when nobody views it, or when it has been at rest
    /// past [`IDLE_RUNTIME_GRACE`]. Returns `true` when the runtime was closed
    /// and the reader should stop.
    pub(super) async fn retire_if_unneeded(
        &self,
        state: &StreamReaderState,
        clock: &mut ReaderClock,
        unobserved: bool,
    ) -> bool {
        // Cheap pre-check before any DB read: never tear down mid-turn, before
        // the first turn has completed, or while the runtime owes a resume
        // (closing it would kill that work).
        if !at_rest(state) {
            return false;
        }
        let Some(reason) = retirement_due(
            unobserved,
            clock.rested_for(),
            Instant::now() >= clock.next_idle_retirement,
        ) else {
            return false;
        };
        let retired = match reason {
            Retirement::Unobserved => self.maybe_teardown_orphaned(state).await,
            Retirement::Idle => retire_runtime(self, Retirement::Idle).await,
        };
        if !retired && reason == Retirement::Idle {
            clock.next_idle_retirement = Instant::now() + IDLE_RUNTIME_GRACE;
        }
        if retired {
            tracing::debug!(self.db_session_id, ?reason, "retired the runtime at rest");
        }
        retired
    }

    /// Tear down a runtime whose owner connection has gone, but only when the
    /// turn is safely between turns (see [`should_close_orphaned`]).
    async fn maybe_teardown_orphaned(&self, state: &StreamReaderState) -> bool {
        let row = match WsSessionPersistence::get_session_row(&self.write_pool, self.db_session_id)
            .await
        {
            Ok(row) => row,
            // Closing needs proof the turn is over; keep the runtime and retry
            // on a later tick.
            Err(error) => {
                tracing::warn!(self.db_session_id, %error, "could not read session status; keeping the unobserved runtime");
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
        retire_runtime(self, Retirement::Unobserved).await
    }
}

pub(super) fn should_reconcile_provider(state: &StreamReaderState) -> bool {
    state.last_runtime_activity.elapsed() >= PROVIDER_RECONCILE_IDLE
        && state.last_provider_reconcile.elapsed() >= PROVIDER_RECONCILE_IDLE
}

pub(super) async fn reconcile_provider_completion(
    task: &StreamReaderTask,
    runtime_sid: &str,
    state: &mut StreamReaderState,
) {
    tracing::info!(
        task.db_session_id,
        runtime_session_id = runtime_sid,
        "provider reports finished session; reconciling completion"
    );
    task.record_completed().await;
    task.session_status_tx
        .broadcast(task.db_session_id, task.feature_id, AgentStatus::Idle, None);
    let end_env = WsEnvelope::session_event(&WsSessionEvent::Ended(SessionEndedPayload {
        reason: "provider_complete".into(),
        received_prompt_message_uuids: std::mem::take(&mut state.received_prompt_message_uuids),
    }))
    .expect("session event payload should serialize");
    task.publish(Message::Text(String::from(end_env).into()))
        .await;
}

/// Persist the runtime session id (so the conversation resumes intact), close
/// the subprocess, and announce the session idle.
pub(super) async fn retire_runtime(task: &StreamReaderTask, reason: Retirement) -> bool {
    // Delivery selection acquires its lease under this same per-session lock.
    // It protects preflight work before a runtime read lock or running status.
    let mut sessions = task.sdk_sessions.lock().await;
    let Some(handle) = sessions.get_mut(&task.db_session_id) else {
        return false;
    };
    let QueryState::Active { query, .. } = &handle.state else {
        return false;
    };
    if handle.identity.has_pending_delivery()
        || task
            .runtime_session_handle
            .as_ref()
            .is_some_and(|expected| {
                !std::sync::Weak::ptr_eq(&std::sync::Arc::downgrade(query), expected)
            })
        // A viewer that came back keeps an unobserved runtime.
        || (reason == Retirement::Unobserved
            && !task
                .feature_senders
                .get_senders(task.feature_id)
                .await
                .is_empty())
        || turn_needs_runtime(task).await
    {
        return false;
    }
    let query = query.clone();
    let mut runtime = query.write().await;
    // A provider read can have delayed the writer since the first DB check.
    // Validate again while holding the writer before closing this exact runtime.
    if turn_needs_runtime(task).await {
        return false;
    }
    // Someone still shows this conversation: close it only when the next
    // prompt can resume it where it stopped.
    if reason == Retirement::Idle
        && persistable_resume_sid(runtime.as_ref(), &task.runtime_provider)
            .await
            .is_none()
    {
        return false;
    }
    handle.runtime_control_endpoint = runtime.runtime_control_endpoint();
    let resume_id = persist_and_close_runtime(
        runtime.as_mut(),
        &RuntimeCloseContext::builder()
            .pool(&task.write_pool)
            .feature_senders(&task.feature_senders)
            .idle(true)
            .build(),
        task.db_session_id,
        &task.runtime_provider,
        task.feature_id,
    )
    .await;
    drop(runtime);
    // Do not expose a closed Active handle to a delivery waiting on this cell.
    // A later command takes the Pending path and resumes in a fresh process.
    handle.state = QueryState::Pending(pending_options(handle, resume_id));
    let completed =
        WsSessionPersistence::mark_completed_static(&task.write_pool, task.db_session_id).await;
    drop(sessions);
    task.check_write(completed, "that the agent finished").await;
    task.session_status_tx
        .broadcast(task.db_session_id, task.feature_id, AgentStatus::Idle, None);
    true
}

/// Whether the turn may still need this runtime. A status that cannot be read
/// keeps it: closing needs proof the turn is over, and a later tick retries.
async fn turn_needs_runtime(task: &StreamReaderTask) -> bool {
    match WsSessionPersistence::get_session_row(&task.write_pool, task.db_session_id).await {
        Ok(row) => row.is_some_and(|row| row.status == "running" || row.has_pending_user_input()),
        Err(error) => {
            tracing::warn!(task.db_session_id, %error, "could not read session status; keeping the idle runtime");
            true
        }
    }
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use crate::domain::agents::adapter::{
        AgentRuntimeSession, RuntimeError, RuntimeMessageRx, RuntimePermissionMode,
        RuntimeSessionHandle,
    };
    use crate::domain::runtime_stream::RuntimeUsageSnapshot;
    use crate::domain::ws_session::handler::tests::support::{
        insert_running_session, make_active_handle, make_test_app_state,
    };
    use crate::domain::ws_session::runtime::output::SessionOutput;
    use std::sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    };
    use tokio::sync::{mpsc, RwLock};

    struct IdleRuntime {
        closed: Arc<AtomicBool>,
        resumable: bool,
    }

    #[async_trait::async_trait]
    impl AgentRuntimeSession for IdleRuntime {
        fn take_message_rx(&mut self) -> RuntimeMessageRx {
            mpsc::channel(1).1
        }
        async fn session_id(&self) -> Option<String> {
            Some("11111111-1111-4111-8111-111111111111".into())
        }
        async fn stream_input(&self, _: serde_json::Value) -> Result<(), RuntimeError> {
            Ok(())
        }
        async fn interrupt(&self) -> Result<(), RuntimeError> {
            Ok(())
        }
        async fn close(&mut self) -> Result<(), RuntimeError> {
            self.closed.store(true, Ordering::SeqCst);
            Ok(())
        }
        async fn set_model(&self, _: &str) -> Result<(), RuntimeError> {
            Ok(())
        }
        async fn set_permission_mode(&self, _: RuntimePermissionMode) -> Result<(), RuntimeError> {
            Ok(())
        }
        fn pid(&self) -> Option<u32> {
            None
        }
        fn allows_resume_persistence(&self) -> bool {
            self.resumable
        }
    }

    pub(in crate::domain::ws_session::runtime::prompt) async fn idle_task(
    ) -> (StreamReaderTask, RuntimeSessionHandle, Arc<AtomicBool>) {
        idle_task_with(true).await
    }

    async fn idle_task_with(
        resumable: bool,
    ) -> (StreamReaderTask, RuntimeSessionHandle, Arc<AtomicBool>) {
        let state = make_test_app_state().await;
        let id = 17;
        insert_running_session(&state, id, 1).await;
        WsSessionPersistence::mark_completed_static(&state.write_pool, id)
            .await
            .unwrap();
        let cell = super::super::super::state::new_sdk_sessions();
        let closed = Arc::new(AtomicBool::new(false));
        let query: RuntimeSessionHandle = Arc::new(RwLock::new(Box::new(IdleRuntime {
            closed: closed.clone(),
            resumable,
        })));
        let mut handle = make_active_handle(1, None);
        let QueryState::Active { query: current, .. } = &mut handle.state else {
            unreachable!()
        };
        *current = query.clone();
        cell.lock().await.insert(id, handle);
        let task = StreamReaderTask {
            db_session_id: id,
            feature_id: 1,
            persistence_reader_id: 0,
            message_rx: mpsc::channel(1).1,
            runtime_session_handle: Some(Arc::downgrade(&query)),
            sender: SessionOutput::headless(),
            feature_senders: state.ws_feature_senders.clone(),
            write_pool: state.write_pool.clone(),
            session_status_tx: state.session_status_tx.clone(),
            sdk_sessions: cell,
            runtime_provider: "claude_code".into(),
            provider_context_window: None,
            app_state: state,
            cleanup_session_on_end: false,
            row_read_failed: Default::default(),
            signals: Default::default(),
        };
        (task, query, closed)
    }

    async fn is_pending(task: &StreamReaderTask) -> bool {
        let handles = task.sdk_sessions.lock().await;
        matches!(
            handles.get(&task.db_session_id).unwrap().state,
            QueryState::Pending(_)
        )
    }

    /// A viewer that stays registered for the test's duration.
    async fn add_viewer(task: &StreamReaderTask) -> mpsc::UnboundedReceiver<Message> {
        let (viewer, inbox) = mpsc::unbounded_channel();
        task.feature_senders.register(task.feature_id, viewer).await;
        inbox
    }

    #[tokio::test]
    async fn selected_delivery_keeps_idle_runtime_alive_during_preflight() {
        let (task, _runtime, closed) = idle_task().await;
        // Match Active selection: reserve under the cell before any preflight
        // persistence or runtime read. DB remains completed and no viewer exists.
        let delivery = {
            let handles = task.sdk_sessions.lock().await;
            handles
                .get(&task.db_session_id)
                .unwrap()
                .identity
                .begin_delivery()
        };
        assert!(!retire_runtime(&task, Retirement::Unobserved).await);
        assert!(!closed.load(Ordering::SeqCst));
        drop(delivery);
        assert!(retire_runtime(&task, Retirement::Unobserved).await);
        assert!(closed.load(Ordering::SeqCst));
        assert!(is_pending(&task).await);
    }

    #[tokio::test]
    async fn an_unreadable_status_keeps_the_idle_runtime() {
        let (task, _runtime, closed) = idle_task().await;
        sqlx::query("ALTER TABLE agent_sessions RENAME TO agent_sessions_unreadable")
            .execute(&task.write_pool)
            .await
            .unwrap();

        assert!(!retire_runtime(&task, Retirement::Idle).await);
        assert!(!closed.load(Ordering::SeqCst));
        assert!(!is_pending(&task).await);
    }

    #[tokio::test]
    async fn running_status_is_rechecked_after_waiting_for_runtime_writer() {
        let (task, runtime, closed) = idle_task().await;
        let provider_reader = runtime.clone().read_owned().await;
        let pool = task.write_pool.clone();
        let id = task.db_session_id;
        let retirement =
            tokio::spawn(async move { retire_runtime(&task, Retirement::Unobserved).await });
        // Tokio's fair RwLock rejects new readers once the writer is queued:
        // this proves teardown passed its completed DB check and awaits write.
        tokio::time::timeout(std::time::Duration::from_secs(1), async {
            loop {
                if runtime.try_read().is_err() {
                    break;
                }
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        WsSessionPersistence::mark_running_static(&pool, id)
            .await
            .unwrap();
        drop(provider_reader);
        assert!(!retirement.await.unwrap());
        assert!(!closed.load(Ordering::SeqCst));
        let status: String = sqlx::query_scalar("SELECT status FROM agent_sessions WHERE id = ?")
            .bind(id)
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(status, "running");
    }

    #[tokio::test]
    async fn a_viewer_keeps_an_unobserved_retirement_from_closing_the_runtime() {
        let (task, _runtime, closed) = idle_task().await;
        let _inbox = add_viewer(&task).await;
        assert!(!retire_runtime(&task, Retirement::Unobserved).await);
        assert!(!closed.load(Ordering::SeqCst));
    }

    #[tokio::test]
    async fn an_idle_runtime_is_retired_while_viewed_and_resumes_from_its_session() {
        let (task, _runtime, closed) = idle_task().await;
        let _inbox = add_viewer(&task).await;
        assert!(retire_runtime(&task, Retirement::Idle).await);
        assert!(closed.load(Ordering::SeqCst));
        assert!(is_pending(&task).await);
        let saved: Option<String> =
            sqlx::query_scalar("SELECT runtime_session_id FROM agent_sessions WHERE id = ?")
                .bind(task.db_session_id)
                .fetch_one(&task.write_pool)
                .await
                .unwrap();
        assert_eq!(
            saved.as_deref(),
            Some("11111111-1111-4111-8111-111111111111")
        );
    }

    #[tokio::test]
    async fn a_viewed_runtime_that_cannot_resume_is_kept() {
        let (task, _runtime, closed) = idle_task_with(false).await;
        let _inbox = add_viewer(&task).await;
        assert!(!retire_runtime(&task, Retirement::Idle).await);
        assert!(!closed.load(Ordering::SeqCst));
        assert!(!is_pending(&task).await);
    }

    fn reader_state() -> StreamReaderState {
        StreamReaderState::new(RuntimeUsageSnapshot {
            input_tokens: 0,
            output_tokens: 0,
            context_window: None,
        })
    }

    #[test]
    fn idle_retirement_waits_for_the_grace() {
        let grace = IDLE_RUNTIME_GRACE;
        let just_short = grace - Duration::from_secs(1);
        assert_eq!(retirement_due(false, just_short, true), None);
        assert_eq!(retirement_due(false, grace, true), Some(Retirement::Idle));
        assert_eq!(retirement_due(false, grace, false), None);
        // Nobody watching: no grace, as before.
        assert_eq!(
            retirement_due(true, Duration::ZERO, false),
            Some(Retirement::Unobserved)
        );
    }

    #[tokio::test(start_paused = true)]
    async fn a_reader_at_rest_wakes_up_less_often() {
        let mut clock = ReaderClock::new();
        let mut state = reader_state();
        assert_eq!(clock.next_tick(&state) - Instant::now(), ACTIVE_TICK);
        state.turn_state.mark_result();
        // One prompt check right after the turn, then the slow pace.
        assert_eq!(clock.next_tick(&state) - Instant::now(), ACTIVE_TICK);
        tokio::time::advance(ACTIVE_TICK).await;
        assert_eq!(clock.next_tick(&state) - Instant::now(), IDLE_TICK);
        state.live_background_agents.insert("agent".into());
        assert_eq!(clock.next_tick(&state) - Instant::now(), ACTIVE_TICK);
    }

    #[tokio::test(start_paused = true)]
    async fn frequent_frames_at_rest_neither_postpone_the_tick_nor_reset_the_rest() {
        let mut clock = ReaderClock::new();
        let mut state = reader_state();
        state.turn_state.mark_result();
        clock.next_tick(&state);
        tokio::time::advance(ACTIVE_TICK).await;
        let slow_tick = clock.next_tick(&state);
        // An operational frame wakes the reader before the tick.
        tokio::time::advance(IDLE_TICK / 2).await;
        state.last_runtime_activity = Instant::now();
        assert_eq!(clock.next_tick(&state), slow_tick);
        assert_eq!(clock.rested_for(), ACTIVE_TICK + IDLE_TICK / 2);
        // Once the tick has passed, the next one is a full period later.
        tokio::time::advance(IDLE_TICK).await;
        assert_eq!(clock.next_tick(&state), Instant::now() + IDLE_TICK);
    }

    #[tokio::test(start_paused = true)]
    async fn a_new_turn_or_background_work_ends_the_rest() {
        let mut clock = ReaderClock::new();
        let mut state = reader_state();
        state.turn_state.mark_result();
        clock.next_tick(&state);
        tokio::time::advance(IDLE_RUNTIME_GRACE).await;
        assert_eq!(clock.rested_for(), IDLE_RUNTIME_GRACE);

        state.live_background_agents.insert("agent".into());
        clock.next_tick(&state);
        assert_eq!(clock.rested_for(), Duration::ZERO);
        state.live_background_agents.clear();

        clock.next_tick(&state);
        tokio::time::advance(IDLE_RUNTIME_GRACE).await;
        state.turn_state.mark_fresh_turn_started();
        clock.next_tick(&state);
        assert_eq!(clock.rested_for(), Duration::ZERO);
    }

    #[tokio::test(start_paused = true)]
    async fn the_owner_socket_is_probed_once_per_interval() {
        let mut clock = ReaderClock::new();
        assert!(!clock.liveness_ping_due());
        tokio::time::advance(LIVENESS_PING_INTERVAL - Duration::from_millis(1)).await;
        assert!(!clock.liveness_ping_due());
        tokio::time::advance(Duration::from_millis(1)).await;
        assert!(clock.liveness_ping_due());
        assert!(!clock.liveness_ping_due());
    }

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
