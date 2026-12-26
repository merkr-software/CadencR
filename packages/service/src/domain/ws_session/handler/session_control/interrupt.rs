use std::sync::atomic::Ordering;

use super::super::types::{QueryState, SdkSessions};
use crate::domain::agents::adapter::{AgentRuntimeSession, RuntimeError, RuntimeSessionHandle};
use crate::domain::conversations::state::ConversationsContext;
use crate::domain::ws_session::runtime::output::CommandError;
use crate::domain::ws_session::runtime::prompt::followup_withdrawal::fail_stopped_followups;
use crate::domain::ws_session::runtime::prompt::runtime_hold_registry;

mod owed_resume;
mod watchdog;

/// Nothing is running: the turn already ended. The user asked for a stop, so
/// clients treat it as done.
pub(crate) const NOTHING_TO_STOP: &str = "NOTHING_TO_STOP";
/// A turn is starting but has no runtime to stop yet. Not done: the agent
/// starts anyway, so the user must stop it again once it runs. (A socket's
/// Stop waits for the launch instead: see `lifecycle::stop_once_started`.)
pub(crate) const AGENT_STARTING: &str = "AGENT_STARTING";
/// The turn stopped, but a follow-up sent just before could not be withdrawn.
const FOLLOWUP_NOT_WITHDRAWN: &str = "FOLLOWUP_NOT_WITHDRAWN";

/// Stop `db_session_id`'s running work: its user shell command, the starting
/// manual compaction, or the live runtime's turn. Shared by the socket's
/// `session.interrupt` and the HTTP stop used for conversations no client has
/// open. `Ok` means the runtime took the stop; the status change itself reaches
/// every client through the status book once it reports the stopped turn.
pub(crate) async fn stop_session(
    app_state: &ConversationsContext,
    own: Option<&SdkSessions>,
    db_session_id: i64,
) -> Result<(), CommandError> {
    if app_state.user_shell_runs.cancel(db_session_id).await {
        return Ok(());
    }
    // The live turn may be owned by another connection (e.g. the host stopping a
    // conversation started on a remote device), or by none (a schedule, MCP).
    let Some(sessions) = owner_sessions(app_state, own, db_session_id).await else {
        watchdog::reconcile_orphaned_busy_session(app_state, db_session_id).await;
        return Err(nothing_to_stop());
    };
    // Nothing working (a live runtime between turns included): interrupting
    // anyway would leave a stop marker that the next turn's result consumes.
    if !app_state.session_status_tx.is_busy(db_session_id) {
        return Err(nothing_to_stop());
    }
    // A question the agent asked without blocking keeps the session "busy"
    // after its turn ended; only a running turn has anything to stop.
    if app_state
        .session_status_tx
        .is_waiting_on_gate(db_session_id)
        && !turn_running(app_state, db_session_id).await?
    {
        return Err(nothing_to_stop());
    }
    let (query, feature_id) = match resolve_stop_target(app_state, &sessions, db_session_id).await?
    {
        StopTarget::CompactCancelled => return Ok(()),
        StopTarget::Active { query, feature_id } => (query, feature_id),
    };

    // Stop is an intentional user control, not a responder failure. Mark it
    // before interrupting so the concurrently running stream reader can
    // classify Claude's error-result / EOF (and equivalent provider terminal
    // events) as benign. The reply wait deliberately remains armed: a later
    // instruction may resume this same child and should be the result
    // eventually reported to its parent. Only a parent that asked for it
    // (`follow.stop`) is told, once the turn has ended.
    let q = query.read().await;
    let _barrier = q.turn_control_guard().await;
    // Under the barrier: no follow-up is handed over between these steps.
    let turns = &app_state.active_turns;
    let current_turn = turns.current_generation(db_session_id).await;
    let recorded = owed_resume::record(app_state, db_session_id).await?;
    let _pending_hold = recorded
        .as_ref()
        .and_then(|_| runtime_hold_registry::hold_pending_stop(db_session_id, &query));
    let stop = turns.followups().record_stop(db_session_id, current_turn);
    let withdrawn =
        withdraw_followups(app_state, &**q, db_session_id, feature_id, stop.handed_off).await;
    if stop.cancelled_start {
        // The prompt that reserved this turn has not reached the runtime (it
        // waits for its pre-turn checkpoint): it is withdrawn, and interrupting
        // a runtime that runs nothing would leave a mark on its next turn.
        runtime_hold_registry::stop_by_user(db_session_id, &query);
        watchdog::end_turn_idle_for(app_state, db_session_id, feature_id, current_turn).await;
        if let Some(recorded) = recorded {
            recorded
                .no_turn_started(&app_state.write_pool)
                .await
                .map_err(|error| {
                    CommandError::new(
                        "STOP_MARKER_FAILED",
                        format!("Could not settle the Stop: {error}"),
                    )
                })?;
            app_state.host.user_stopped(db_session_id).await;
        }
        return withdrawn;
    }
    // Subscribe before interrupting so fast transitions to Idle are never missed
    // by the stop-escalation watchdog or the NothingToInterrupt reconciler.
    let status_rx = app_state.session_status_tx.subscribe();
    let interrupted = interrupt_as_intended(
        app_state,
        &query,
        &**q,
        db_session_id,
        true,
        StopReason::User,
    )
    .await;
    if interrupted.is_ok() {
        runtime_hold_registry::stop_by_user(db_session_id, &query);
    } else if let Some(recorded) = recorded {
        owed_resume::restore(app_state, recorded, db_session_id, feature_id).await;
    }
    finish_user_stop()
        .app_state(app_state)
        .sessions(&sessions)
        .query(&query)
        .db_session_id(db_session_id)
        .feature_id(feature_id)
        .maybe_current_turn(current_turn)
        .status_rx(status_rx)
        .interrupted(interrupted)
        .withdrawn(withdrawn)
        .call()
}

enum StopTarget {
    CompactCancelled,
    Active {
        query: RuntimeSessionHandle,
        feature_id: i64,
    },
}

/// Resolve the live runtime for `stop_session`, cancelling a pending compaction
/// spawn or reconciling a ghost-busy `Pending` session without racing a spawn
/// that completes between lock acquisitions.
async fn resolve_stop_target(
    app_state: &ConversationsContext,
    sessions: &SdkSessions,
    db_session_id: i64,
) -> Result<StopTarget, CommandError> {
    let generation_before = app_state
        .active_turns
        .current_generation(db_session_id)
        .await;
    let feature_id = {
        let guard = sessions.lock().await;
        let Some(handle) = guard.get(&db_session_id) else {
            return Err(CommandError::new("SESSION_NOT_FOUND", "Session not found"));
        };
        if handle.manual_compact_spawn_pending.load(Ordering::SeqCst)
            && handle.manual_compact_start.cancel()
        {
            return Ok(StopTarget::CompactCancelled);
        }
        if let QueryState::Active { query, .. } = &handle.state {
            return Ok(StopTarget::Active {
                query: std::sync::Arc::clone(query),
                feature_id: handle.feature_id,
            });
        }
        handle.feature_id
    };
    if app_state.session_runtimes.is_spawning(db_session_id).await {
        return Err(CommandError::new(
            AGENT_STARTING,
            "The agent is still starting. Stop it again once it runs.",
        ));
    }
    // Re-check under the cell lock: a spawn that finished right before
    // `is_spawning()` became `false` installed an `Active` runtime we must stop
    // rather than wipe to `Idle`.
    {
        let guard = sessions.lock().await;
        if let Some(handle) = guard.get(&db_session_id) {
            if let QueryState::Active { query, .. } = &handle.state {
                return Ok(StopTarget::Active {
                    query: std::sync::Arc::clone(query),
                    feature_id: handle.feature_id,
                });
            }
        }
    }
    if !app_state.session_runtimes.is_spawning(db_session_id).await {
        watchdog::end_turn_idle_for(app_state, db_session_id, feature_id, generation_before).await;
    }
    Err(nothing_to_stop())
}

#[bon::builder]
fn finish_user_stop(
    app_state: &ConversationsContext,
    sessions: &SdkSessions,
    query: &RuntimeSessionHandle,
    db_session_id: i64,
    feature_id: i64,
    current_turn: Option<u64>,
    status_rx: tokio::sync::broadcast::Receiver<crate::domain::session_status::SessionStatusEvent>,
    interrupted: Result<(), RuntimeError>,
    withdrawn: Result<(), CommandError>,
) -> Result<(), CommandError> {
    match interrupted {
        Ok(()) => {
            if app_state
                .session_status_tx
                .busy_non_gate_feature_id(db_session_id)
                .is_some()
            {
                watchdog::StopWatch::builder()
                    .app_state(app_state.clone())
                    .sessions(sessions.clone())
                    .query(std::sync::Arc::downgrade(query))
                    .db_session_id(db_session_id)
                    .feature_id(feature_id)
                    .maybe_generation(current_turn)
                    .status_rx(status_rx)
                    .grace(watchdog::WATCHDOG_GRACE)
                    .build()
                    .spawn_escalation();
            }
            withdrawn
        }
        // The status said busy, but the runtime had no turn to stop (it
        // ended a moment ago): its mark is cleared, nothing will end. Reconcile
        // shortly if no Result ever arrives to clear the busy status.
        Err(error) if error.is_nothing_to_interrupt() => {
            if app_state
                .session_status_tx
                .busy_non_gate_feature_id(db_session_id)
                .is_some()
            {
                watchdog::StopWatch::builder()
                    .app_state(app_state.clone())
                    .db_session_id(db_session_id)
                    .feature_id(feature_id)
                    .maybe_generation(current_turn)
                    .status_rx(status_rx)
                    .grace(watchdog::GHOST_BUSY_RECONCILE_GRACE)
                    .build()
                    .spawn_nothing_to_interrupt_reconciler();
            }
            withdrawn?;
            Err(nothing_to_stop())
        }
        Err(error) => {
            tracing::error!(db_session_id, %error, "interrupt failed");
            Err(CommandError::new("SDK_ERROR", error))
        }
    }
}

/// A user Stop cancels the follow-ups the agent has not taken in yet (see
/// `runtime::turns::followup_stops`): those not handed over yet see the Stop,
/// and the runtime withdraws those it holds, before the interrupt lets one
/// start a turn of its own.
async fn withdraw_followups(
    app_state: &ConversationsContext,
    runtime: &dyn AgentRuntimeSession,
    db_session_id: i64,
    feature_id: i64,
    // Drained by the Stop: a later Stop cannot retry one this withdrawal fails
    // on, which the error then reports.
    handed_off: Vec<String>,
) -> Result<(), CommandError> {
    if handed_off.is_empty() {
        return Ok(());
    }
    let outcome = runtime.withdraw_pending_inputs(&handed_off).await;
    // A failed withdrawal leaves them as they are: the runtime may still run
    // one, so none can be called not delivered.
    let held: Vec<String> = if outcome.error.is_some() {
        Vec::new()
    } else {
        handed_off
            .into_iter()
            .filter(|id| !outcome.withdrawn.contains(id))
            .collect()
    };
    // Those it still holds or took in: the stopped turn's end settles them.
    app_state
        .active_turns
        .followups()
        .await_stopped_turn(db_session_id, held);
    fail_stopped_followups(
        &app_state.write_pool,
        &app_state.ws_feature_senders,
        feature_id,
        db_session_id,
        outcome.withdrawn,
    )
    .await;
    match outcome.error {
        None => Ok(()),
        Some(error) => {
            tracing::error!(db_session_id, %error, "follow-up withdrawal failed");
            Err(CommandError::new(
                FOLLOWUP_NOT_WITHDRAWN,
                format!("The agent stopped, but a message sent just before may still run: {error}"),
            ))
        }
    }
}

/// Why a control stops the running turn.
pub(in super::super) enum StopReason {
    /// The user's Stop: the runtime's full stop wait.
    User,
    /// The machine is about to sleep: the runtime's bounded stop.
    Sleep,
}

/// Stop `runtime`'s turn as an intended control. When `mark`, the turn is
/// marked first, so the stream reader ends it as stopped (or
/// `AGENT_STOP_ESCALATED`) rather than as the provider's error or a closed
/// stream; a failed stop then clears that mark unless the reader consumed it.
/// Call it holding `runtime` (read from `query`) and its turn-control barrier,
/// so no prompt is delivered between the mark and the stop.
pub(in super::super) async fn interrupt_as_intended(
    app_state: &ConversationsContext,
    query: &RuntimeSessionHandle,
    runtime: &dyn AgentRuntimeSession,
    db_session_id: i64,
    mark: bool,
    reason: StopReason,
) -> Result<(), RuntimeError> {
    let interrupted_generation = if mark {
        app_state
            .active_turns
            .request_interruption(db_session_id, query)
            .await
    } else {
        None
    };
    let result = match reason {
        StopReason::User => runtime.interrupt().await,
        StopReason::Sleep => runtime.interrupt_before_sleep().await,
    };
    finish_interruption(
        result,
        query,
        app_state,
        db_session_id,
        interrupted_generation,
    )
    .await
}

/// Every turn start marks the session `running` (before its first gate), and
/// its end writes another status, pending gate or not.
async fn turn_running(
    app_state: &ConversationsContext,
    db_session_id: i64,
) -> Result<bool, CommandError> {
    sqlx::query_scalar::<_, String>("SELECT status FROM agent_sessions WHERE id = ?")
        .bind(db_session_id)
        .fetch_optional(&app_state.read_pool)
        .await
        .map(|status| status.as_deref() == Some("running"))
        .map_err(|error| {
            CommandError::new("DB_ERROR", format!("Failed to read the session: {error}"))
        })
}

fn nothing_to_stop() -> CommandError {
    CommandError::new(NOTHING_TO_STOP, "Session not active")
}

/// The cell holding `db_session_id`'s runtime: the caller's own map when it
/// holds the live turn, else the service registry's (no client needs to hold
/// the conversation for it to be found).
pub(crate) async fn owner_sessions(
    app_state: &ConversationsContext,
    own: Option<&SdkSessions>,
    db_session_id: i64,
) -> Option<SdkSessions> {
    match own {
        Some(own) => {
            Some(super::resolve_owner_sessions(own, &app_state.active_turns, db_session_id).await)
        }
        None => match app_state.session_runtimes.get(db_session_id).await {
            Some(sessions) => Some(sessions),
            None => app_state.active_turns.owner_sessions(db_session_id).await,
        },
    }
}

/// Complete a user-requested stop whose generation was marked before any
/// provider action (including a gate denial that may itself end the turn).
pub(in super::super) async fn finish_interruption(
    result: Result<(), RuntimeError>,
    query: &RuntimeSessionHandle,
    app_state: &ConversationsContext,
    session_id: i64,
    generation: Option<u64>,
) -> Result<(), RuntimeError> {
    if let Err(error) = result {
        if let Some(generation) = generation {
            if !app_state
                .active_turns
                .clear_interruption(session_id, generation, query)
                .await
            {
                // Some providers close the control channel while stopping. The
                // reader consumed the marker, so the requested stop succeeded.
                tracing::info!(session_id, %error, "interrupt control ended after the runtime had already stopped");
                return Ok(());
            }
        }
        return Err(error);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::Ordering;

    use super::*;
    use crate::domain::agents::adapter::RuntimeSpawnConfig;
    use crate::domain::ws_session::handler::tests::support::{
        insert_running_session, make_active_handle, make_test_app_state,
    };
    use crate::domain::ws_session::handler::types::new_sdk_sessions;

    /// The status book says the session is working, as `mark_agent_running`
    /// does before any turn or compaction starts.
    fn working(app_state: &ConversationsContext, session_id: i64) {
        app_state.session_status_tx.broadcast_running(session_id, 1);
    }

    async fn pending_session(session_id: i64) -> SdkSessions {
        let sessions = new_sdk_sessions();
        let mut handle = make_active_handle(1, None);
        handle.state = QueryState::Pending(RuntimeSpawnConfig::default());
        sessions.lock().await.insert(session_id, handle);
        sessions
    }

    #[tokio::test]
    async fn a_stop_during_a_compaction_spawn_cancels_the_compaction() {
        let app_state = make_test_app_state().await;
        let sessions = pending_session(41).await;
        working(&app_state, 41);
        sessions.lock().await[&41]
            .manual_compact_spawn_pending
            .store(true, Ordering::SeqCst);

        stop_session(&app_state, Some(&sessions), 41).await.unwrap();

        assert!(
            !sessions.lock().await[&41].manual_compact_start.dispatch(),
            "the compaction never starts"
        );
    }

    #[tokio::test]
    async fn a_stop_with_nothing_running_reports_nothing_to_stop() {
        let app_state = make_test_app_state().await;
        let sessions = pending_session(42).await;

        let error = stop_session(&app_state, Some(&sessions), 42)
            .await
            .unwrap_err();

        assert_eq!(error.code, NOTHING_TO_STOP);
    }

    #[tokio::test]
    async fn a_stop_while_the_agent_spawns_is_not_reported_as_done() {
        let app_state = make_test_app_state().await;
        let sessions = pending_session(43).await;
        working(&app_state, 43);
        let _spawning = app_state.session_runtimes.claim_spawn(43).await.unwrap();

        let error = stop_session(&app_state, Some(&sessions), 43)
            .await
            .unwrap_err();

        assert_eq!(error.code, AGENT_STARTING);
    }

    #[tokio::test]
    async fn a_stop_by_id_without_any_runtime_reports_nothing_to_stop() {
        let app_state = make_test_app_state().await;

        let error = stop_session(&app_state, None, 44).await.unwrap_err();

        assert_eq!(error.code, NOTHING_TO_STOP);
    }

    #[tokio::test]
    async fn a_stop_by_id_reaches_the_registry_runtime() {
        let app_state = make_test_app_state().await;
        insert_running_session(&app_state, 45, 1).await;
        let sessions = new_sdk_sessions();
        sessions
            .lock()
            .await
            .insert(45, make_active_handle(1, Some("cli".into())));
        app_state.session_runtimes.bind(45, &sessions).await;
        working(&app_state, 45);

        // The stub runtime has no CLI behind it: its refusal proves the stop
        // reached the runtime instead of reporting nothing to stop.
        let error = stop_session(&app_state, None, 45).await.unwrap_err();
        assert_eq!(error.code, "SDK_ERROR");
        assert_eq!(error.message, "stdin is closed");
    }

    /// Found live: a runtime kept between turns is not interrupted, so no stop
    /// marker is left for its next turn to consume.
    #[tokio::test]
    async fn a_stop_between_turns_leaves_the_runtime_alone() {
        let app_state = make_test_app_state().await;
        let sessions = new_sdk_sessions();
        sessions
            .lock()
            .await
            .insert(46, make_active_handle(1, Some("cli".into())));
        app_state.session_runtimes.bind(46, &sessions).await;

        let error = stop_session(&app_state, None, 46).await.unwrap_err();

        assert_eq!(error.code, NOTHING_TO_STOP);
    }

    /// A runtime whose turn ended just before the Stop reached it.
    struct NoTurnRunning;

    #[async_trait::async_trait]
    impl AgentRuntimeSession for NoTurnRunning {
        fn take_message_rx(&mut self) -> crate::domain::agents::adapter::RuntimeMessageRx {
            tokio::sync::mpsc::channel(1).1
        }
        async fn session_id(&self) -> Option<String> {
            None
        }
        async fn stream_input(&self, _content: serde_json::Value) -> Result<(), RuntimeError> {
            Ok(())
        }
        async fn interrupt(&self) -> Result<(), RuntimeError> {
            Err(RuntimeError::NothingToInterrupt)
        }
        async fn close(&mut self) -> Result<(), RuntimeError> {
            Ok(())
        }
        async fn set_model(&self, _model: &str) -> Result<(), RuntimeError> {
            Ok(())
        }
        async fn set_permission_mode(
            &self,
            _mode: crate::domain::agents::adapter::RuntimePermissionMode,
        ) -> Result<(), RuntimeError> {
            Ok(())
        }
        async fn set_thinking_effort(&self, _effort: Option<String>) -> Result<(), RuntimeError> {
            Ok(())
        }
        fn pid(&self) -> Option<u32> {
            None
        }
    }

    /// The status said the agent worked, but its turn had just ended: the
    /// Stop reports nothing to stop and leaves no mark, so the next turn's
    /// result is not taken for a stopped turn's and dropped.
    #[tokio::test]
    async fn a_stop_that_finds_no_turn_leaves_no_mark_for_the_next_turn() {
        let app_state = make_test_app_state().await;
        insert_running_session(&app_state, 47, 1).await;
        let sessions = new_sdk_sessions();
        let mut handle = make_active_handle(1, Some("cli".into()));
        let runtime: RuntimeSessionHandle =
            std::sync::Arc::new(tokio::sync::RwLock::new(Box::new(NoTurnRunning)));
        if let QueryState::Active { query, .. } = &mut handle.state {
            *query = runtime.clone();
        }
        sessions.lock().await.insert(47, handle);
        app_state.session_runtimes.bind(47, &sessions).await;
        app_state.active_turns.begin_turn(47, &sessions).await;
        working(&app_state, 47);

        let error = stop_session(&app_state, None, 47).await.unwrap_err();

        assert_eq!(error.code, NOTHING_TO_STOP);
        app_state.active_turns.begin_turn(47, &sessions).await;
        assert_eq!(
            app_state
                .active_turns
                .take_interruption(47, &std::sync::Arc::downgrade(&runtime))
                .await,
            None
        );
    }
}
