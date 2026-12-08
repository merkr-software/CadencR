//! Resume a turn that failed while Cadencr kept running.
//!
//! The startup pass resumes the turns a restart cut off. A turn can also fail
//! with the service up: its agent process died (a crash, an out-of-memory
//! kill, a `kill -9`), or the provider stayed unreachable after the runtime's
//! own retries. Both are resumed like a restart, with a system-generated
//! "continue" prompt on the ordinary prompt path, under the same guards
//! (`eligibility`): the user's setting, an archived conversation, a session
//! id to resume, and the loop guard, which counts these resumes in place of
//! crashes.

use std::time::Duration;

use sqlx::SqlitePool;
use uuid::Uuid;

use crate::app_state::AppState;
use crate::domain::sessions::message_dispatch::mark_withdrawn;
use crate::domain::workspace::repository::setting_enabled_by_default;
use crate::domain::ws_session::runtime::application::dispatch_queued_user_prompt;
use crate::domain::ws_session::runtime::prompt::resume_admission::ResumeAdmission;
use crate::error::AppError;

use super::eligibility::{decide, Candidate, Decision, LOOP_WINDOW_MINUTES};
use super::message::{deliver_prompt, Continuation};
use super::transcript::{close_running_tool_calls, ToolInterruption};
use super::ENABLED_SETTING_KEY;

/// Why the turn failed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum LiveFailure {
    /// The agent's process ended mid-turn: it crashed, or was killed.
    AgentExited,
    /// The provider stayed unreachable (a network error, a 5xx, an overload)
    /// after the runtime's own retries.
    ProviderUnavailable,
}

const AGENT_EXIT_PROMPT: &str = "Your previous turn was cut off: the agent process stopped \
unexpectedly (it crashed or was killed) while you were working, and Cadencr started it again. \
Any command, background task, or sub-agent that was still running was stopped. Continue where \
you left off: re-run anything that was interrupted if it is still needed.";

const PROVIDER_PROMPT: &str = "Your previous turn ended early: the model provider could not be \
reached (a network error or a server-side failure), even after retries. Continue where you left \
off.";

/// `agent_message_origins.note` of each prompt; the frontend words the resume from it.
const AGENT_EXIT_NOTE: &str = "agent_exit_continuation";
const PROVIDER_NOTE: &str = "provider_retry_continuation";

/// Wait before the first resume after the provider was unreachable; doubled
/// for each later one. The runtime has already retried for minutes by then.
const PROVIDER_RETRY_DELAY: Duration = Duration::from_secs(15);

impl LiveFailure {
    fn prompt(self) -> &'static str {
        match self {
            Self::AgentExited => AGENT_EXIT_PROMPT,
            Self::ProviderUnavailable => PROVIDER_PROMPT,
        }
    }

    fn origin_note(self) -> &'static str {
        match self {
            Self::AgentExited => AGENT_EXIT_NOTE,
            Self::ProviderUnavailable => PROVIDER_NOTE,
        }
    }

    /// How long to wait before the `attempt`-th resume (1-based) in the window.
    pub(crate) fn delay(self, attempt: i64) -> Duration {
        match self {
            Self::AgentExited => Duration::ZERO,
            Self::ProviderUnavailable => {
                let doublings = u32::try_from(attempt.saturating_sub(1)).unwrap_or(0).min(4);
                PROVIDER_RETRY_DELAY * 2u32.pow(doublings)
            }
        }
    }
}

/// The failed turn's conversation.
#[derive(Debug, Clone, Copy)]
pub(crate) struct LiveTurn {
    pub feature_id: i64,
    pub session_id: i64,
    pub failure: LiveFailure,
    /// The provider reported a session id: a prompt resumes the conversation.
    pub has_resume_id: bool,
}

/// What the guards decided for a failed turn.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum LivePlan {
    /// The `attempt`-th automatic resume of the conversation in the window.
    Resume { attempt: i64 },
    /// Left to the user; carries the stable skip code.
    Skip(&'static str),
}

/// Apply the restart guards to a turn that failed while Cadencr kept running.
pub(crate) async fn plan(pool: &SqlitePool, turn: &LiveTurn) -> Result<LivePlan, AppError> {
    let feature_archived: bool = sqlx::query_scalar(
        "SELECT f.status = 'archived' FROM agent_sessions s
         JOIN features f ON f.id = s.feature_id WHERE s.id = ?",
    )
    .bind(turn.session_id)
    .fetch_one(pool)
    .await?;
    let attempt = recent_resumes(pool, turn.session_id).await? + 1;
    let enabled = setting_enabled_by_default(ENABLED_SETTING_KEY)?;
    let decision = decide(&Candidate {
        stop_requested: false,
        enabled,
        feature_archived,
        has_resume_id: turn.has_resume_id,
        recent_crashes: attempt,
    });
    Ok(match decision {
        Decision::Resume => LivePlan::Resume { attempt },
        Decision::Skip(reason) => LivePlan::Skip(reason.code()),
    })
}

/// Automatic resumes of this conversation inside the loop-guard window.
async fn recent_resumes(pool: &SqlitePool, session_id: i64) -> Result<i64, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT COUNT(*) FROM agent_messages m
         JOIN agent_message_origins o ON o.message_id = m.id
         WHERE m.session_id = ? AND o.origin_kind = 'system_generated' AND o.note IN (?, ?)
           AND m.created_at >= datetime('now', ?)",
    )
    .bind(session_id)
    .bind(AGENT_EXIT_NOTE)
    .bind(PROVIDER_NOTE)
    .bind(format!("-{LOOP_WINDOW_MINUTES} minutes"))
    .fetch_one(pool)
    .await
}

/// A prompt the user sent that the dead turn never confirmed receiving.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct UndeliveredPrompt {
    message_uuid: Uuid,
    text: String,
}

/// The user's plain-text prompts the dead process never confirmed receiving,
/// read before the turn's receipts are failed. Their hand-over is marked
/// failed, as a Stop withdraws one: a process that died cannot receive them,
/// and only a failed dispatch can be claimed again. Prompts with images, and
/// those Cadencr or another agent sent, keep their failed receipt for the
/// user to retry: only the text is sent again.
pub(crate) async fn withdraw_undelivered_prompts(
    pool: &SqlitePool,
    session_id: i64,
) -> Result<Vec<UndeliveredPrompt>, AppError> {
    let prompts = undelivered_prompts(pool, session_id).await?;
    for prompt in &prompts {
        mark_withdrawn(
            pool,
            session_id,
            &prompt.message_uuid.to_string(),
            "the agent process ended before receiving it",
        )
        .await?;
    }
    Ok(prompts)
}

async fn undelivered_prompts(
    pool: &SqlitePool,
    session_id: i64,
) -> Result<Vec<UndeliveredPrompt>, AppError> {
    let rows: Vec<(String, String)> = sqlx::query_as(
        "SELECT m.message_uuid, m.content FROM agent_messages m
         WHERE m.session_id = ? AND m.message_type = 'user_message'
           AND m.delivery_state = 'pending_agent' AND m.message_uuid IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM agent_message_origins o WHERE o.message_id = m.id)
         ORDER BY m.id",
    )
    .bind(session_id)
    .fetch_all(pool)
    .await?;
    rows.into_iter()
        .filter(|(_, content)| is_plain_text(content))
        .map(|(message_uuid, text)| {
            let message_uuid = Uuid::parse_str(&message_uuid).map_err(|error| {
                AppError::internal(format!("invalid prompt identity {message_uuid}: {error}"))
            })?;
            Ok(UndeliveredPrompt { message_uuid, text })
        })
        .collect()
}

/// Structured prompt content (images, blocks) is a JSON array or object.
fn is_plain_text(content: &str) -> bool {
    !matches!(
        serde_json::from_str::<serde_json::Value>(content),
        Ok(serde_json::Value::Array(_) | serde_json::Value::Object(_))
    )
}

/// Give the dead turn's unfinished tool calls an "interrupted" result.
pub(crate) async fn close_cut_off_tool_calls(
    pool: &SqlitePool,
    session_id: i64,
) -> Result<u64, sqlx::Error> {
    let mut connection = pool.acquire().await?;
    close_running_tool_calls(&mut connection, session_id, ToolInterruption::AgentExit).await
}

/// Send the conversation its "continue" prompt, then the prompts the dead
/// process never received, in the order the user sent them.
/// Dropped with [`superseded`](crate::domain::ws_session::runtime::prompt::resume_admission::superseded)
/// when a prompt started a turn, or the user stopped, since `admission`.
pub(crate) async fn resume(
    state: &AppState,
    turn: &LiveTurn,
    undelivered: Vec<UndeliveredPrompt>,
    admission: ResumeAdmission,
) -> Result<(), AppError> {
    deliver_prompt(
        state,
        Continuation {
            feature_id: turn.feature_id,
            session_id: turn.session_id,
            prompt: turn.failure.prompt(),
            message_uuid: Uuid::new_v4(),
            origin_note: turn.failure.origin_note(),
            admission: Some(admission),
        },
    )
    .await?;
    for prompt in undelivered {
        dispatch_queued_user_prompt(
            state,
            turn.feature_id,
            turn.session_id,
            &prompt.text,
            prompt.message_uuid,
        )
        .await?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::restart_continuations::eligibility::MAX_RECENT_CRASHES;
    use crate::domain::restart_continuations::store::tests::session;
    use crate::domain::schedules::repository::test_support::fixture;

    fn turn(session_id: i64, feature_id: i64) -> LiveTurn {
        LiveTurn {
            feature_id,
            session_id,
            failure: LiveFailure::AgentExited,
            has_resume_id: true,
        }
    }

    async fn insert_user_message(
        pool: &SqlitePool,
        session_id: i64,
        content: &str,
        state: &str,
    ) -> i64 {
        sqlx::query_scalar(
            "INSERT INTO agent_messages
             (session_id, role, content, message_type, message_uuid, delivery_state)
             VALUES (?, 'user', ?, 'user_message', ?, ?) RETURNING id",
        )
        .bind(session_id)
        .bind(content)
        .bind(Uuid::new_v4().to_string())
        .bind(state)
        .fetch_one(pool)
        .await
        .unwrap()
    }

    async fn mark_generated(pool: &SqlitePool, message_id: i64, note: &str) {
        sqlx::query(
            "INSERT INTO agent_message_origins (message_id, origin_kind, note)
             VALUES (?, 'system_generated', ?)",
        )
        .bind(message_id)
        .bind(note)
        .execute(pool)
        .await
        .unwrap();
    }

    #[test]
    fn a_dead_agent_resumes_at_once_and_an_unreachable_provider_backs_off() {
        assert_eq!(LiveFailure::AgentExited.delay(3), Duration::ZERO);
        let provider = LiveFailure::ProviderUnavailable;
        assert_eq!(provider.delay(1), Duration::from_secs(15));
        assert_eq!(provider.delay(2), Duration::from_secs(30));
        assert_eq!(provider.delay(3), Duration::from_secs(60));
    }

    #[tokio::test]
    async fn the_loop_guard_counts_earlier_automatic_resumes() {
        let (pool, _, feature_id) = fixture().await;
        let session_id = session(&pool, feature_id, "paused").await;
        let turn = turn(session_id, feature_id);
        assert_eq!(
            plan(&pool, &turn).await.unwrap(),
            LivePlan::Resume { attempt: 1 }
        );
        for _ in 0..MAX_RECENT_CRASHES {
            let id = insert_user_message(&pool, session_id, "continue", "received_agent").await;
            mark_generated(&pool, id, AGENT_EXIT_NOTE).await;
        }
        assert_eq!(
            plan(&pool, &turn).await.unwrap(),
            LivePlan::Skip("loop_guard")
        );
    }

    #[tokio::test]
    async fn a_conversation_without_a_session_id_is_left_to_the_user() {
        let (pool, _, feature_id) = fixture().await;
        let session_id = session(&pool, feature_id, "paused").await;
        let turn = LiveTurn {
            has_resume_id: false,
            ..turn(session_id, feature_id)
        };
        assert_eq!(
            plan(&pool, &turn).await.unwrap(),
            LivePlan::Skip("no_resume_id")
        );
    }

    #[tokio::test]
    async fn only_the_users_pending_text_prompts_are_sent_again() {
        let (pool, _, feature_id) = fixture().await;
        let session_id = session(&pool, feature_id, "running").await;
        insert_user_message(&pool, session_id, "already read", "received_agent").await;
        let follow_up = insert_user_message(
            &pool,
            session_id,
            "F2: also check the tests",
            "pending_agent",
        )
        .await;
        // Written to the dead process's input before it died.
        sqlx::query(
            "INSERT INTO agent_message_dispatches (message_id, status, attempt_count)
             VALUES (?, 'dispatched', 1)",
        )
        .bind(follow_up)
        .execute(&pool)
        .await
        .unwrap();
        insert_user_message(&pool, session_id, r#"[{"type":"image"}]"#, "pending_agent").await;
        let generated = insert_user_message(&pool, session_id, "continue", "pending_agent").await;
        mark_generated(&pool, generated, AGENT_EXIT_NOTE).await;

        let prompts = withdraw_undelivered_prompts(&pool, session_id)
            .await
            .unwrap();

        let texts: Vec<_> = prompts.iter().map(|prompt| prompt.text.as_str()).collect();
        assert_eq!(texts, vec!["F2: also check the tests"]);
        // Its hand-over failed, so the resend claims it again.
        let claim = crate::domain::sessions::message_dispatch::claim(&pool, follow_up)
            .await
            .unwrap();
        assert!(
            matches!(
                claim,
                crate::domain::sessions::message_dispatch::DispatchClaim::Claimed { .. }
            ),
            "{claim:?}"
        );
    }
}
