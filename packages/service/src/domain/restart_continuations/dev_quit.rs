//! Stop active work and verify its processes before Electron confirms quit.
//!
//! Whatever the user chose, every runtime closes and its process tree is
//! confirmed dead before the desktop stops the service: no agent outlives the
//! quit to run beside the turn a resume starts. The quit dialog's answer only
//! decides what the interrupted work becomes ([`quit_intents`]). Resumed (the
//! default), each continuation stays pending with a restart marker, and the
//! next start's pass clears its dead gates and sends the "continue" prompt.
//! Stopped, they are resolved now with a quit marker.

use std::collections::BTreeMap;
use std::time::Duration;

use crate::domain::conversations::state::ConversationsContext;
use axum::extract::ws::Message;

use crate::domain::agents::process_sessions;
use crate::domain::session_status::{transcript_block_message, AgentStatus};
use crate::domain::sessions::models::AgentBlock;
use crate::domain::sessions::user_messages::resolve_pending_delivery_states;
use crate::domain::ws_session::handler::notify_gate_closed_on_quit;
use crate::domain::ws_session::protocol::{SessionEndedPayload, WsSessionEvent};
use crate::domain::ws_session::runtime::desktop_quit::close_runtime;
use crate::domain::ws_session::runtime::prompt;
use crate::error::AppError;

use super::eligibility::SkipReason;
use super::store::{self, CaptureScope, Cause, Intent, Intents, Resolution};
use super::{active_work, capture::app_version, gates};

/// What a voluntary quit does with the work it interrupts: every agent still
/// working resumes on the next launch unless the user chose to stop them,
/// as after an update or a restart. That is a turn in progress, and a turn
/// that had ended while background work it launched (a hook, tests, a
/// monitor, a sub-agent, a scheduled wake-up) still had to report back:
/// whoever waits on that agent's report keeps waiting, since its reply waits
/// stay armed, and gets it once the resumed agent finishes. One continuation
/// per quit, whatever the work costs in tokens (the user's call).
fn quit_intents(resume_agents: bool) -> Intents {
    Intents::from(if resume_agents {
        Intent::Resume
    } else {
        Intent::Stop
    })
}

pub(super) async fn stop_active_work(
    state: &ConversationsContext,
    resume_agents: bool,
) -> Result<(), AppError> {
    let intents = quit_intents(resume_agents);
    // Fail before recording a quit if a startup resume cannot hand over or
    // an admitted launch cannot settle. A timed-out request cannot later
    // start stopping agents after already telling Electron the quit failed.
    let (_quitting, (admission, sessions)) = tokio::time::timeout(Duration::from_secs(6), async {
        let quit = super::LIVE_CONTINUATIONS.lock().await;
        process_sessions::retry_failed_drains();
        let launches = state.session_runtimes.quiesce_launches().await;
        (quit, launches)
    })
    .await
    .map_err(|_| {
        AppError::Conflict(
            "An agent is still starting. Try quitting again when it is ready.".into(),
        )
    })?;
    let mut targets: BTreeMap<_, _> = sessions.into_iter().map(|id| (id, None)).collect();
    for work in active_work::list(state).await? {
        targets.insert(work.session_id, Some(work.feature_id));
    }

    // Make the quit's policy durable before touching any runtime. A crash
    // during the close sees these continuations at the next start.
    let mut tx = state.write_pool.begin().await?;
    store::capture_with_intent(
        &mut tx,
        Cause::Shutdown,
        intents,
        Some(app_version()),
        CaptureScope::All,
    )
    .await?;
    tx.commit().await?;
    let drained = drain_work(state, targets).await;
    let stopped = drained.is_ok();
    let result = match drained {
        Ok(runtimes) => settle_work(state, runtimes, intents).await,
        Err(error) => Err(error),
    };
    state
        .session_runtimes
        .finish_quit_admission(admission, stopped, result.is_ok());
    result
}

async fn drain_work(
    state: &ConversationsContext,
    mut targets: BTreeMap<i64, Option<i64>>,
) -> Result<Vec<(i64, i64)>, AppError> {
    for continuation in store::list_pending(&state.write_pool).await? {
        targets.insert(continuation.session_id, Some(continuation.feature_id));
    }

    // The prewarmed runtime belongs to no conversation yet: close it too, or
    // its process outlives the quit's check below.
    prompt::close_prewarm_for_quit()
        .await
        .map_err(|error| AppError::Conflict(format!("{error}. Try quitting again.")))?;
    // A protocol close (including a provider's rejected unsubscribe) does
    // not prove the launcher and its descendants ceased executing.
    let runtimes = futures::future::join_all(targets.into_iter().map(|(id, feature)| async move {
        let retired = close_runtime(state, id).await?;
        Ok::<_, AppError>(feature.or(retired).map(|feature| (id, feature)))
    }))
    .await
    .into_iter()
    .collect::<Result<Vec<_>, _>>()?;
    process_sessions::confirm_stopped()
        .await
        .map_err(|error| AppError::Conflict(format!("{error}. Try quitting again.")))?;

    Ok(runtimes.into_iter().flatten().collect())
}

async fn settle_work(
    state: &ConversationsContext,
    runtimes: Vec<(i64, i64)>,
    intents: Intents,
) -> Result<(), AppError> {
    futures::future::join_all(runtimes.into_iter().map(|(session_id, feature_id)| {
        settle_session_work(state, session_id, feature_id, intents)
    }))
    .await
    .into_iter()
    .collect()
}

async fn settle_session_work(
    state: &ConversationsContext,
    session_id: i64,
    feature_id: i64,
    intents: Intents,
) -> Result<(), AppError> {
    // A handoff to a live runtime may have been in progress at the first capture.
    let mut tx = state.write_pool.begin().await?;
    store::capture_with_intent(
        &mut tx,
        Cause::Shutdown,
        intents,
        Some(app_version()),
        CaptureScope::Session(session_id),
    )
    .await?;
    tx.commit().await?;

    state.user_shell_runs.cancel(session_id).await;
    resolve_pending_delivery_states(&state.write_pool, session_id, "delivery_failed").await?;
    let continuation = store::pending_for_session(&state.write_pool, session_id).await?;
    let resumes = continuation
        .as_ref()
        .is_some_and(|continuation| !continuation.stop_requested());
    // The marker also closes the tool calls the dead process left running.
    let marker = match &continuation {
        Some(continuation) => store::write_marker(&state.write_pool, continuation).await?,
        None => None,
    };

    // A service crash after resolving a quit must not see a leftover row as
    // fresh work. The launch claim still excludes a successor's reader here.
    let mut tx = state.write_pool.begin().await?;
    sqlx::query("DELETE FROM agent_background_work WHERE session_id = ?")
        .bind(session_id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("UPDATE agent_sessions SET status = 'paused', ended_at = ? WHERE id = ? AND status = 'running'")
        .bind(chrono::Utc::now().to_rfc3339())
        .bind(session_id)
        .execute(&mut *tx).await?;
    // A resumed continuation stays pending for the next start's pass.
    if let Some(continuation) = continuation.as_ref().filter(|_| !resumes) {
        store::resolve(
            &mut *tx,
            continuation.id,
            Resolution::Skipped,
            Some(SkipReason::StoppedOnQuit.code()),
        )
        .await?;
    }
    tx.commit().await?;
    let was_busy = state.session_status_tx.is_busy(session_id);
    // A resumed agent's gate is cleared by the startup pass, which tells the
    // agent to ask again.
    if !resumes && gates::clear_dead_gate(state, session_id, feature_id).await? {
        notify_gate_closed_on_quit(state, session_id, feature_id).await;
    }
    if let Some((id, marker)) = marker {
        let block =
            AgentBlock::system(format!("msg-{id}"), "turn_interrupted", marker.into(), None);
        state
            .ws_feature_senders
            .broadcast_all(feature_id, &transcript_block_message(session_id, block))
            .await;
    }
    state.active_turns.end_turn(session_id).await;
    state
        .session_status_tx
        .broadcast(session_id, feature_id, AgentStatus::Idle, None);
    if was_busy || continuation.is_some() {
        let ended = WsSessionEvent::Ended(SessionEndedPayload {
            reason: "stream_closed".into(),
            received_prompt_message_uuids: Vec::new(),
        })
        .envelope()
        .expect("session ended payload should serialize");
        state
            .ws_feature_senders
            .broadcast_all(feature_id, &Message::Text(String::from(ended).into()))
            .await;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::conversations::test_support::fixture;
    use crate::domain::restart_continuations::store::tests::session;
    use crate::domain::restart_continuations::{
        record_background_work, QUIT_BACKGROUND_MARKER_CONTENT, QUIT_MARKER_CONTENT,
    };

    #[tokio::test]
    async fn only_a_packaged_acknowledgement_keeps_new_launches_fenced_until_shutdown() {
        let _turn = prompt::PREWARM_TEST_TURN.lock().await;
        for packaged in [false, true] {
            let (pool, _, _) = fixture().await;
            let state = ConversationsContext::quiet(pool);
            if packaged {
                state.session_runtimes.set_desktop_owned();
            }
            stop_active_work(&state, false).await.unwrap();
            stop_active_work(&state, false).await.unwrap();
            assert_eq!(
                state.session_runtimes.claim_spawn(91).await.is_none(),
                packaged
            );
        }
    }

    /// The quit dialog's default: every agent still working resumes at the
    /// next start, its gate kept until then (the pass tells it to ask again).
    /// An agent that only waited on background work resumes too, told which
    /// tasks the quit stopped, and the parent waiting on its report is not
    /// woken: its reply wait stays armed for the resumed turn to answer.
    #[tokio::test]
    async fn a_resuming_quit_resumes_turns_and_background_work() {
        let _turn = prompt::PREWARM_TEST_TURN.lock().await;
        use crate::domain::mcp::control::reply_wait;
        use crate::domain::restart_continuations::gates::tests::seed_pending_question;
        use crate::domain::restart_continuations::{
            report, startup, write_background_work, RESTART_BACKGROUND_MARKER_CONTENT,
            RESTART_MARKER_CONTENT,
        };

        let (pool, _, feature_id) = fixture().await;
        let state = ConversationsContext::quiet(pool.clone());
        let running = session(&pool, feature_id, "running").await;
        seed_pending_question(&pool, running).await;
        let parent = session(&pool, feature_id, "completed").await;
        let child = session(&pool, feature_id, "completed").await;
        let request: i64 = sqlx::query_scalar(
            "INSERT INTO agent_messages (session_id, role, content, message_type)
             VALUES (?, 'user', 'commit your work', 'user_message') RETURNING id",
        )
        .bind(child)
        .fetch_one(&pool)
        .await
        .unwrap();
        let mut tx = pool.begin().await.unwrap();
        reply_wait::insert_pending(&mut tx, parent, child, request, "message")
            .await
            .unwrap();
        tx.commit().await.unwrap();
        reply_wait::arm(&pool, child, request).await.unwrap();
        let tasks = ["Commit the staged changes".to_string()];
        write_background_work(&pool, child, "reader", Some((chrono::Utc::now(), &tasks)))
            .await
            .unwrap();

        for _ in 0..2 {
            stop_active_work(&state, true).await.unwrap();
        }

        assert_eq!(
            store::session_status(&pool, running).await.unwrap(),
            "paused"
        );
        let pending = store::list_pending(&pool).await.unwrap();
        let mut resumed: Vec<_> = pending
            .iter()
            .map(|continuation| (continuation.session_id, continuation.stop_requested()))
            .collect();
        resumed.sort_unstable();
        assert_eq!(resumed, [(running, false), (child, false)]);
        let mut markers: Vec<(i64, String)> = sqlx::query_as(
            "SELECT session_id, content FROM agent_messages
             WHERE message_type = 'turn_interrupted'",
        )
        .fetch_all(&pool)
        .await
        .unwrap();
        markers.sort_unstable();
        assert_eq!(
            markers,
            [
                (running, RESTART_MARKER_CONTENT.into()),
                (child, RESTART_BACKGROUND_MARKER_CONTENT.into()),
            ]
        );
        let gate: Option<String> =
            sqlx::query_scalar("SELECT pending_questions FROM agent_sessions WHERE id = ?")
                .bind(running)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert!(gate.is_some(), "the startup pass clears it");

        let next_start = startup::run(&ConversationsContext::quiet(pool.clone())).await;
        assert_eq!(next_start.entries.len(), 2);
        // No provider in tests, so sending the continue prompt itself fails:
        // what matters is that it was attempted, not skipped as a stop.
        for entry in &next_start.entries {
            assert_eq!(entry.outcome, report::RestartContinuationOutcome::Failed);
            assert_ne!(entry.reason.as_deref(), Some("stopped_on_quit"));
        }
        let markers: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM agent_messages WHERE message_type = 'turn_interrupted'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(markers, 2, "the startup pass reuses the quit's markers");
        let prompt: String = sqlx::query_scalar(
            "SELECT content FROM agent_messages
             WHERE session_id = ? AND message_type = 'user_message' AND id > ?",
        )
        .bind(child)
        .bind(request)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert!(
            prompt.ends_with("\n- Commit the staged changes"),
            "{prompt}"
        );
        let wait: String = sqlx::query_scalar(
            "SELECT status FROM agent_session_reply_waits WHERE request_message_id = ?",
        )
        .bind(request)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(
            wait, "armed",
            "the quit leaves it to the resumed child's turns"
        );
    }

    #[tokio::test]
    async fn live_quit_stops_both_kinds_without_leaving_a_global_quit_intent() {
        // A quit closes the process-wide warm slot other tests fill.
        let _turn = prompt::PREWARM_TEST_TURN.lock().await;
        let (pool, _, feature_id) = fixture().await;
        let state = ConversationsContext::quiet(pool.clone());
        let running = session(&pool, feature_id, "running").await;
        let background = session(&pool, feature_id, "completed").await;
        record_background_work(&pool, background, Some(chrono::Utc::now()))
            .await
            .unwrap();
        state
            .session_status_tx
            .broadcast_running(running, feature_id);

        for _ in 0..2 {
            stop_active_work(&state, false).await.unwrap();
        }

        assert_eq!(
            store::session_status(&pool, running).await.unwrap(),
            "paused"
        );
        assert!(!state.session_status_tx.is_busy(running));
        let transcript: Vec<(i64, String, String)> = sqlx::query_as(
            "SELECT session_id, message_type, content FROM agent_messages ORDER BY id",
        )
        .fetch_all(&pool)
        .await
        .unwrap();
        let mut transcript = transcript;
        transcript.sort_unstable();
        assert_eq!(
            transcript,
            [
                (
                    running,
                    "turn_interrupted".into(),
                    QUIT_MARKER_CONTENT.into()
                ),
                (
                    background,
                    "turn_interrupted".into(),
                    QUIT_BACKGROUND_MARKER_CONTENT.into()
                ),
            ]
        );
        let remaining: (i64, i64, i64) = sqlx::query_as(
            "SELECT (SELECT COUNT(*) FROM agent_background_work),
                    (SELECT COUNT(*) FROM restart_quit_intent),
                    (SELECT COUNT(*) FROM restart_continuations WHERE state = 'pending')",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(remaining, (0, 0, 0));

        let later = session(&pool, feature_id, "running").await;
        store::capture_running(&pool, Cause::Crash, Intent::Resume, None)
            .await
            .unwrap();
        let pending = store::list_pending(&pool).await.unwrap();
        assert_eq!(pending.len(), 1);
        assert_eq!(pending[0].session_id, later);
        assert!(!pending[0].stop_requested());
    }
}
