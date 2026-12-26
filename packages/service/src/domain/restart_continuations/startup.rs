//! The startup pass: resume what the last exit interrupted, then report it.

use crate::domain::conversations::state::ConversationsContext;
use crate::domain::workspace::repository::setting_enabled_by_default;
use crate::error::AppError;

use super::capture::{app_version, startup_capture_error};
use super::eligibility::{decide, live_skip, Candidate, Decision, SkipReason, LOOP_WINDOW_MINUTES};
use super::report::{
    boot_id, publish, RestartContinuationEntry, RestartContinuationOutcome,
    RestartContinuationReport,
};
use super::store::{self, PendingContinuation, Resolution};
use super::{gates, message, ENABLED_SETTING_KEY};

/// Reason on a resumed entry whose agent was waiting on the user: its
/// question died with the old process and it will ask again.
const LOST_GATE: &str = "lost_gate";

/// Run the pass in the background once the listener is up: resumed agents
/// call back into the service (MCP tools, permission prompts) right away.
pub fn spawn_startup_pass(state: ConversationsContext) {
    tokio::spawn(async move {
        let _pass = super::LIVE_CONTINUATIONS.lock().await;
        let report = run(&state).await;
        publish(report);
    });
}

pub(super) async fn run(state: &ConversationsContext) -> RestartContinuationReport {
    let mut report = RestartContinuationReport {
        boot_id: boot_id(),
        app_version: app_version().to_string(),
        previous_version: None,
        entries: Vec::new(),
        error: startup_capture_error(),
    };
    if report.error.is_some() {
        return report;
    }
    let pending = match store::list_pending(&state.write_pool).await {
        Ok(pending) => pending,
        Err(error) => {
            tracing::error!(%error, "failed to read interrupted agent turns");
            let unread =
                format!("Cadencr could not read which agents the restart interrupted: {error}");
            report.error = Some(unread);
            return report;
        }
    };
    report.previous_version = previous_version(&pending, &report.app_version);
    let enabled = setting_enabled_by_default(ENABLED_SETTING_KEY);
    let resolutions = futures::future::join_all(
        pending
            .iter()
            .map(|continuation| resolve_one(state, continuation, &enabled)),
    )
    .await;
    report.entries = pending
        .iter()
        .zip(resolutions)
        .map(
            |(continuation, (outcome, reason))| RestartContinuationEntry {
                session_id: continuation.session_id,
                feature_id: continuation.feature_id,
                project_id: continuation.project_id,
                feature_title: continuation.feature_title.clone(),
                outcome,
                reason,
            },
        )
        .collect();
    report
}

/// The version the interrupted turns ran under, when it is not this one.
/// Crash captures carry none (the dead process could not say).
fn previous_version(pending: &[PendingContinuation], current: &str) -> Option<String> {
    pending
        .iter()
        .filter_map(|continuation| continuation.app_version.as_deref())
        .find(|version| *version != current)
        .map(str::to_string)
}

/// Mark the transcript, apply the guards, resume if allowed, and record the
/// outcome. Every failure becomes the entry's outcome: the report is how the
/// user learns about it.
async fn resolve_one(
    state: &ConversationsContext,
    continuation: &PendingContinuation,
    enabled: &Result<bool, AppError>,
) -> (RestartContinuationOutcome, Option<String>) {
    let (outcome, reason) = match prepare(state, continuation, enabled).await {
        Ok((Decision::Skip(reason), _)) => {
            record(
                state,
                continuation.id,
                Resolution::Skipped,
                Some(reason.code().to_string()),
            )
            .await
        }
        Ok((Decision::Resume, lost_gate)) => resume(state, continuation, lost_gate).await,
        Err(error) => record(state, continuation.id, Resolution::Failed, Some(error)).await,
    };
    if outcome == RestartContinuationOutcome::Failed {
        tracing::warn!(
            session_id = continuation.session_id,
            reason = reason.as_deref().unwrap_or(""),
            "could not resume an agent turn interrupted by a restart"
        );
    }
    (outcome, reason)
}

/// Recorded as resumed before the prompt goes out: a service that stops while
/// sending it leaves the session `running`, so the next start captures that
/// turn anew (and a crash counts toward the loop guard) instead of re-sending
/// from a row whose transcript it already marked.
async fn resume(
    state: &ConversationsContext,
    continuation: &PendingContinuation,
    lost_gate: bool,
) -> (RestartContinuationOutcome, Option<String>) {
    let reason = lost_gate.then(|| LOST_GATE.to_string());
    match store::resolve(
        &state.write_pool,
        continuation.id,
        Resolution::Resumed,
        reason.as_deref(),
    )
    .await
    {
        Ok(true) => {}
        Ok(false) => {
            return (
                RestartContinuationOutcome::Skipped,
                Some(SkipReason::AlreadyRunning.code().into()),
            )
        }
        Err(error) => {
            return (
                RestartContinuationOutcome::Failed,
                Some(format!("its resume could not be recorded: {error}")),
            )
        }
    }
    let delivered = message::deliver(state, continuation).await;
    let Err(error) = delivered else {
        return (RestartContinuationOutcome::Resumed, reason);
    };
    let reason = error.to_string();
    let reason = match store::fail_resumed(&state.write_pool, continuation.id, &reason).await {
        Ok(()) => reason,
        Err(error) => format!("{reason}; its outcome could not be saved: {error}"),
    };
    (RestartContinuationOutcome::Failed, Some(reason))
}

/// Save a skip or failure, adding to the reason when that write fails too.
async fn record(
    state: &ConversationsContext,
    id: i64,
    resolution: Resolution,
    reason: Option<String>,
) -> (RestartContinuationOutcome, Option<String>) {
    let outcome = match resolution {
        Resolution::Resumed => RestartContinuationOutcome::Resumed,
        Resolution::Skipped => RestartContinuationOutcome::Skipped,
        Resolution::Failed => RestartContinuationOutcome::Failed,
    };
    match store::resolve(&state.write_pool, id, resolution, reason.as_deref()).await {
        Ok(_) => (outcome, reason),
        Err(error) => {
            let detail = format!("its outcome could not be saved: {error}");
            let reason = match reason {
                Some(reason) => format!("{reason}; {detail}"),
                None => detail,
            };
            (outcome, Some(reason))
        }
    }
}

/// Re-check the session, mark the transcript and clear the dead gate, then
/// apply the guards. Returns the decision and whether the agent had been
/// waiting on the user.
async fn prepare(
    state: &ConversationsContext,
    continuation: &PendingContinuation,
    enabled: &Result<bool, AppError>,
) -> Result<(Decision, bool), String> {
    let status = store::session_status(&state.write_pool, continuation.session_id)
        .await
        .map_err(|error| format!("could not read the conversation's status: {error}"))?;
    if let Some(skip) = live_skip(&status, continuation.background_work()) {
        return Ok((Decision::Skip(skip), false));
    }
    store::write_marker(&state.write_pool, continuation)
        .await
        .map_err(|error| format!("could not mark the interrupted turn: {error}"))?;
    let lost_gate = gates::clear_dead_gate(state, continuation.session_id, continuation.feature_id)
        .await
        .map_err(|error| format!("could not clear the question it was waiting on: {error}"))?;
    let recent_crashes = store::recent_crashes(
        &state.write_pool,
        continuation.session_id,
        LOOP_WINDOW_MINUTES,
    )
    .await
    .map_err(|error| format!("could not read earlier crashes: {error}"))?;
    let decision = decide(&Candidate {
        stop_requested: continuation.stop_requested(),
        enabled: !matches!(enabled, Ok(false)),
        feature_archived: continuation.feature_archived,
        has_resume_id: continuation.has_resume_id,
        recent_crashes,
    });
    // Keep the interruption marker and clear dead questions even when we
    // cannot read the preference. Only an eligible turn needs the setting.
    if decision == Decision::Resume {
        enabled.as_ref().map_err(|error| {
            format!("Cadencr could not read whether to resume after restart: {error}")
        })?;
    }
    Ok((decision, lost_gate))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::conversations::test_support::fixture;
    use crate::domain::restart_continuations::gates::tests::seed_pending_question;
    use crate::domain::restart_continuations::store::{
        capture_running, tests::session, Cause, Intent, Intents,
    };

    #[tokio::test]
    async fn a_gated_turn_loses_its_dead_gate_and_is_marked() {
        let (pool, _, feature_id) = fixture().await;
        let session_id = session(&pool, feature_id, "running").await;
        seed_pending_question(&pool, session_id).await;
        capture_running(&pool, Cause::Shutdown, Intent::Resume, Some("0.9.0"))
            .await
            .unwrap();
        sqlx::query("UPDATE agent_sessions SET status = 'paused'")
            .execute(&pool)
            .await
            .unwrap();

        let report = run(&ConversationsContext::quiet(pool.clone())).await;

        assert_eq!(report.previous_version.as_deref(), Some("0.9.0"));
        assert_eq!(report.entries.len(), 1);
        let entry = &report.entries[0];
        assert_eq!(entry.session_id, session_id);
        assert_eq!(entry.feature_title, "Conversation");
        // No provider in tests, so the resume itself fails; the gate is gone.
        assert_eq!(entry.outcome, RestartContinuationOutcome::Failed);
        let pending: Option<String> =
            sqlx::query_scalar("SELECT pending_questions FROM agent_sessions WHERE id = ?")
                .bind(session_id)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert!(pending.is_none());
        assert!(store::list_pending(&pool).await.unwrap().is_empty());
        let markers: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM agent_messages
             WHERE session_id = ? AND message_type = 'turn_interrupted'",
        )
        .bind(session_id)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(markers, 1);
    }

    #[tokio::test]
    async fn a_turn_stopped_on_quit_is_closed_but_not_resumed() {
        let (pool, _, feature_id) = fixture().await;
        let session_id = session(&pool, feature_id, "running").await;
        capture_running(&pool, Cause::Shutdown, Intent::Stop, Some("1.0.0"))
            .await
            .unwrap();
        sqlx::query("UPDATE agent_sessions SET status = 'paused'")
            .execute(&pool)
            .await
            .unwrap();

        let report = run(&ConversationsContext::quiet(pool.clone())).await;

        assert_eq!(report.entries.len(), 1);
        assert_eq!(
            report.entries[0].outcome,
            RestartContinuationOutcome::Skipped
        );
        assert_eq!(report.entries[0].reason.as_deref(), Some("stopped_on_quit"));
        let marker: String = sqlx::query_scalar(
            "SELECT content FROM agent_messages
             WHERE session_id = ? AND message_type = 'turn_interrupted'",
        )
        .bind(session_id)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(
            marker,
            crate::domain::restart_continuations::QUIT_MARKER_CONTENT
        );
        let prompts: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM agent_messages
             WHERE session_id = ? AND message_type = 'user_message'",
        )
        .bind(session_id)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(prompts, 0, "no continue prompt is sent");
    }

    #[tokio::test]
    async fn a_failed_settings_read_marks_the_turn_without_sending_a_resume() {
        use crate::domain::settings_store;

        let (pool, _, feature_id) = fixture().await;
        let session_id = session(&pool, feature_id, "running").await;
        seed_pending_question(&pool, session_id).await;
        capture_running(&pool, Cause::Crash, Intent::Resume, None)
            .await
            .unwrap();
        sqlx::query("UPDATE agent_sessions SET status = 'paused'")
            .execute(&pool)
            .await
            .unwrap();
        let path = settings_store::paths::global_file(&settings_store::global_dir());
        std::fs::create_dir(&path).unwrap();

        let report = run(&ConversationsContext::quiet(pool.clone())).await;
        assert_eq!(report.entries.len(), 1);
        assert_eq!(
            report.entries[0].outcome,
            RestartContinuationOutcome::Failed
        );
        assert!(report.entries[0]
            .reason
            .as_deref()
            .unwrap()
            .contains("could not read the settings file"));
        let messages: Vec<String> = sqlx::query_scalar(
            "SELECT message_type FROM agent_messages WHERE session_id = ? ORDER BY id",
        )
        .bind(session_id)
        .fetch_all(&pool)
        .await
        .unwrap();
        assert_eq!(messages, ["turn_interrupted"]);
        assert!(store::list_pending(&pool).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_turn_that_moved_on_since_its_capture_keeps_its_transcript() {
        let (pool, _, feature_id) = fixture().await;
        let finished = session(&pool, feature_id, "running").await;
        let restarted = session(&pool, feature_id, "running").await;
        capture_running(&pool, Cause::Shutdown, Intent::Resume, Some("1.0.0"))
            .await
            .unwrap();
        // One finished during the shutdown drain; something already started
        // a new turn in the other before the pass reached it.
        sqlx::query("UPDATE agent_sessions SET status = 'completed' WHERE id = ?")
            .bind(finished)
            .execute(&pool)
            .await
            .unwrap();

        let report = run(&ConversationsContext::quiet(pool.clone())).await;

        let reasons: Vec<_> = report
            .entries
            .iter()
            .map(|entry| (entry.session_id, entry.outcome, entry.reason.clone()))
            .collect();
        assert_eq!(
            reasons,
            vec![
                (
                    finished,
                    RestartContinuationOutcome::Skipped,
                    Some("finished".into())
                ),
                (
                    restarted,
                    RestartContinuationOutcome::Skipped,
                    Some("already_running".into())
                ),
            ]
        );
        let markers: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM agent_messages WHERE message_type = 'turn_interrupted'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(markers, 0);
    }

    /// A voluntary quit leaves background work stopped: marked,
    /// with its Resume button, but no prompt and nothing in the report toast.
    #[tokio::test]
    async fn background_work_stopped_by_a_quit_is_marked_but_not_resumed() {
        let (pool, _, feature_id) = fixture().await;
        let session_id = session(&pool, feature_id, "completed").await;
        crate::domain::restart_continuations::record_background_work(
            &pool,
            session_id,
            Some(chrono::Utc::now()),
        )
        .await
        .unwrap();
        let intents = Intents {
            turn: Intent::Resume,
            background: Intent::Stop,
        };
        capture_running(&pool, Cause::Shutdown, intents, Some("1.0.0"))
            .await
            .unwrap();

        let report = run(&ConversationsContext::quiet(pool.clone())).await;

        assert_eq!(
            report.entries[0].outcome,
            RestartContinuationOutcome::Skipped
        );
        assert_eq!(report.entries[0].reason.as_deref(), Some("stopped_on_quit"));
        let transcript: Vec<(String, String)> = sqlx::query_as(
            "SELECT message_type, content FROM agent_messages
             WHERE session_id = ? AND message_type IN ('turn_interrupted', 'user_message')",
        )
        .bind(session_id)
        .fetch_all(&pool)
        .await
        .unwrap();
        assert_eq!(
            transcript,
            vec![(
                "turn_interrupted".into(),
                crate::domain::restart_continuations::QUIT_BACKGROUND_MARKER_CONTENT.into()
            )]
        );
    }

    /// Its turn had completed before the kill, so the session is not
    /// `running`; the background work it left running is what was lost.
    #[tokio::test]
    async fn two_startup_passes_mark_and_try_to_resume_background_work_once() {
        let (pool, _, feature_id) = fixture().await;
        let session_id = session(&pool, feature_id, "completed").await;
        crate::domain::restart_continuations::record_background_work(
            &pool,
            session_id,
            Some(chrono::Utc::now()),
        )
        .await
        .unwrap();
        capture_running(&pool, Cause::Crash, Intent::Resume, None)
            .await
            .unwrap();

        let state = ConversationsContext::quiet(pool.clone());
        // Both passes reached the same pending row, before either could
        // append a marker or claim the resume.
        let snapshot = store::list_pending(&pool).await.unwrap();
        let (first, second) = tokio::join!(
            resolve_one(&state, &snapshot[0], &Ok(true)),
            resolve_one(&state, &snapshot[0], &Ok(true)),
        );
        let outcomes = [first.0, second.0];
        // The provider is unavailable in this fixture: only the winner may
        // write the prompt and attempt its (failed) delivery.
        assert!(outcomes.contains(&RestartContinuationOutcome::Failed));
        assert!(outcomes.contains(&RestartContinuationOutcome::Skipped));
        assert!(
            run(&state).await.entries.is_empty(),
            "a failed delivery is not replayed"
        );
        let transcript: Vec<(String, String)> = sqlx::query_as(
            "SELECT message_type, content FROM agent_messages
             WHERE session_id = ? AND message_type IN ('turn_interrupted', 'user_message')
             ORDER BY id",
        )
        .bind(session_id)
        .fetch_all(&pool)
        .await
        .unwrap();
        assert_eq!(
            transcript,
            vec![
                (
                    "turn_interrupted".into(),
                    crate::domain::restart_continuations::RESTART_BACKGROUND_MARKER_CONTENT.into()
                ),
                (
                    "user_message".into(),
                    message::BACKGROUND_WORK_PROMPT.into()
                ),
            ]
        );
    }

    #[tokio::test]
    async fn nothing_interrupted_means_an_empty_report() {
        let (pool, _, _) = fixture().await;
        let report = run(&ConversationsContext::quiet(pool)).await;
        assert!(report.is_empty());
    }

    #[test]
    fn only_a_different_version_counts_as_the_previous_one() {
        let continuation = |version: Option<&str>| PendingContinuation {
            id: 1,
            session_id: 1,
            app_version: version.map(str::to_string),
            intent: "resume".into(),
            kind: "turn".into(),
            feature_id: 1,
            project_id: 1,
            feature_title: String::new(),
            feature_archived: false,
            has_resume_id: true,
            stopped_tasks: None,
        };
        assert_eq!(
            previous_version(&[continuation(Some("1.0.0"))], "1.0.0"),
            None
        );
        assert_eq!(previous_version(&[continuation(None)], "1.0.0"), None);
        assert_eq!(
            previous_version(&[continuation(None), continuation(Some("0.9.0"))], "1.0.0")
                .as_deref(),
            Some("0.9.0")
        );
    }
}
