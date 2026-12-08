//! The prompts a dead agent process never confirmed receiving (`live`).
//!
//! Cadencr writes a prompt to the process, then waits for the process to
//! echo it. A process that died in between may or may not have taken it in:
//! sending it again blindly could hand the agent the same request twice.
//! So a prompt is sent again only when it is established that the provider
//! does not have it: its hand-over never happened, or the provider's own
//! history of the session (what a resume will remember) does not hold it.
//! A prompt the history holds reached the agent. Without a history to read,
//! the prompt keeps its failed receipt and the user decides whether to resend.

use chrono::{DateTime, NaiveDateTime, Utc};
use sqlx::SqlitePool;
use uuid::Uuid;

use crate::domain::agents::adapter::{HistoryContext, SessionBranching};
use crate::domain::sessions::message_dispatch::mark_withdrawn;
use crate::domain::sessions::user_messages::update_delivery_state;
use crate::error::AppError;

/// How long before a prompt was saved its line may be dated in the provider's
/// history (separate clocks, rounding).
const CLOCK_SKEW_SECONDS: i64 = 5;

/// A prompt the user sent that the dead turn never received.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct UndeliveredPrompt {
    pub(super) message_uuid: Uuid,
    pub(super) text: String,
}

/// Where the dead session's provider keeps its history.
pub(crate) struct ProviderHistory<'a> {
    pub(crate) reader: &'a dyn SessionBranching,
    pub(crate) session: HistoryContext,
}

struct Candidate {
    message_uuid: Uuid,
    text: String,
    created_at: DateTime<Utc>,
    /// Its hand-over to the process never happened (or failed).
    never_handed_over: bool,
}

/// What became of a prompt the process never echoed.
#[derive(Debug, PartialEq, Eq)]
enum Fate {
    /// The provider has it: the resumed conversation holds it.
    Reached,
    /// The provider does not have it: send it again.
    Missing,
    /// No way to tell: the user decides.
    Unknown,
}

/// The user's plain-text prompts the dead process never received, read
/// before the turn's receipts are failed. Their hand-over is marked failed,
/// as a Stop withdraws one: only a failed dispatch can be claimed again. A
/// prompt the provider's history holds is marked received instead; one whose
/// fate is unknown keeps its pending receipt, which the turn's end fails.
/// Prompts with images, and those Cadencr or another agent sent, keep their
/// failed receipt for the user to retry: only the text is sent again.
pub(crate) async fn withdraw_undelivered_prompts(
    pool: &SqlitePool,
    session_id: i64,
    history: Option<ProviderHistory<'_>>,
) -> Result<Vec<UndeliveredPrompt>, AppError> {
    let candidates = candidates(pool, session_id).await?;
    let mut recorded = match (history, candidates.iter().map(|c| c.created_at).min()) {
        (Some(history), Some(oldest)) => {
            let since = oldest - chrono::Duration::seconds(CLOCK_SKEW_SECONDS);
            match history
                .reader
                .recorded_user_prompts(&history.session, since)
                .await
            {
                Ok(prompts) => Some(prompts),
                Err(error) => {
                    tracing::warn!(session_id, %error, "could not read the provider's history; unconfirmed prompts are left to the user");
                    None
                }
            }
        }
        _ => None,
    };
    let mut resend = Vec::new();
    for candidate in candidates {
        let uuid = candidate.message_uuid.to_string();
        match fate(&candidate, recorded.as_mut()) {
            Fate::Reached => {
                update_delivery_state(pool, session_id, &uuid, "received_agent").await?;
            }
            Fate::Missing => {
                let why = "the agent process ended before receiving it";
                mark_withdrawn(pool, session_id, &uuid, why).await?;
                resend.push(UndeliveredPrompt {
                    message_uuid: candidate.message_uuid,
                    text: candidate.text,
                });
            }
            Fate::Unknown => {}
        }
    }
    Ok(resend)
}

/// Each recorded prompt accounts for one sent prompt, in order.
fn fate(candidate: &Candidate, recorded: Option<&mut Vec<String>>) -> Fate {
    if candidate.never_handed_over {
        return Fate::Missing;
    }
    let Some(recorded) = recorded else {
        return Fate::Unknown;
    };
    let sent = normalize(&candidate.text);
    // What the provider got may carry context Cadencr added around the text.
    match recorded
        .iter()
        .position(|prompt| normalize(prompt).contains(&sent))
    {
        Some(index) => {
            recorded.remove(index);
            Fate::Reached
        }
        None => Fate::Missing,
    }
}

fn normalize(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

async fn candidates(pool: &SqlitePool, session_id: i64) -> Result<Vec<Candidate>, AppError> {
    let rows: Vec<(String, String, String, bool)> = sqlx::query_as(
        "SELECT m.message_uuid, m.content, m.created_at,
                COALESCE(d.status IN ('pending', 'error'), FALSE)
         FROM agent_messages m
         LEFT JOIN agent_message_dispatches d ON d.message_id = m.id
         WHERE m.session_id = ? AND m.message_type = 'user_message'
           AND m.delivery_state = 'pending_agent' AND m.message_uuid IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM agent_message_origins o WHERE o.message_id = m.id)
         ORDER BY m.id",
    )
    .bind(session_id)
    .fetch_all(pool)
    .await?;
    rows.into_iter()
        .filter(|(_, content, _, _)| is_plain_text(content))
        .map(|(message_uuid, text, created_at, never_handed_over)| {
            let message_uuid = Uuid::parse_str(&message_uuid).map_err(|error| {
                AppError::internal(format!("invalid prompt identity {message_uuid}: {error}"))
            })?;
            let created_at = parse_time(&created_at)?;
            Ok(Candidate {
                message_uuid,
                text,
                created_at,
                never_handed_over,
            })
        })
        .collect()
}

/// SQLite's `datetime('now')`, or an RFC 3339 time.
fn parse_time(stamp: &str) -> Result<DateTime<Utc>, AppError> {
    DateTime::parse_from_rfc3339(stamp)
        .map(|at| at.with_timezone(&Utc))
        .or_else(|_| {
            NaiveDateTime::parse_from_str(stamp, "%Y-%m-%d %H:%M:%S").map(|at| at.and_utc())
        })
        .map_err(|error| AppError::internal(format!("invalid prompt time {stamp}: {error}")))
}

/// Structured prompt content (images, blocks) is a JSON array or object.
fn is_plain_text(content: &str) -> bool {
    !matches!(
        serde_json::from_str::<serde_json::Value>(content),
        Ok(serde_json::Value::Array(_) | serde_json::Value::Object(_))
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::agents::adapter::{BranchContext, BranchError, BranchResult};
    use crate::domain::restart_continuations::store::tests::session;
    use crate::domain::schedules::repository::test_support::fixture;

    /// A provider whose history holds `recorded`, or none when `None`.
    struct History(Option<Vec<&'static str>>);

    #[async_trait::async_trait]
    impl SessionBranching for History {
        async fn truncate_before(&self, _: &BranchContext) -> Result<BranchResult, BranchError> {
            unreachable!("not a branching test")
        }
        async fn recorded_user_prompts(
            &self,
            _: &HistoryContext,
            _: DateTime<Utc>,
        ) -> Result<Vec<String>, BranchError> {
            self.0
                .as_ref()
                .map(|prompts| prompts.iter().map(|p| p.to_string()).collect())
                .ok_or_else(|| BranchError::Unsupported("no transcript".into()))
        }
    }

    fn history(reader: &History) -> Option<ProviderHistory<'_>> {
        Some(ProviderHistory {
            reader,
            session: HistoryContext {
                cwd: "/repo".into(),
                profile: None,
                runtime_session_id: "runtime-1".into(),
            },
        })
    }

    async fn sent(pool: &SqlitePool, session_id: i64, content: &str, state: &str) -> i64 {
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

    /// Written to the dead process's input before it died.
    async fn handed_over(pool: &SqlitePool, message_id: i64) {
        sqlx::query(
            "INSERT INTO agent_message_dispatches (message_id, status, attempt_count)
             VALUES (?, 'dispatched', 1)",
        )
        .bind(message_id)
        .execute(pool)
        .await
        .unwrap();
    }

    async fn delivery(pool: &SqlitePool, message_id: i64) -> String {
        sqlx::query_scalar("SELECT delivery_state FROM agent_messages WHERE id = ?")
            .bind(message_id)
            .fetch_one(pool)
            .await
            .unwrap()
    }

    fn texts(prompts: &[UndeliveredPrompt]) -> Vec<&str> {
        prompts.iter().map(|prompt| prompt.text.as_str()).collect()
    }

    /// Found in review: the CLI wrote F1 to its transcript, then died before
    /// Cadencr saw its echo. The resume sent F1 a second time.
    #[tokio::test]
    async fn a_prompt_the_provider_recorded_is_not_sent_again() {
        let (pool, _, feature_id) = fixture().await;
        let session_id = session(&pool, feature_id, "running").await;
        sent(&pool, session_id, "already read", "received_agent").await;
        let recorded = sent(&pool, session_id, "F1: fix the build", "pending_agent").await;
        let missing = sent(
            &pool,
            session_id,
            "F2: also check the tests",
            "pending_agent",
        )
        .await;
        for id in [recorded, missing] {
            handed_over(&pool, id).await;
        }
        sent(&pool, session_id, r#"[{"type":"image"}]"#, "pending_agent").await;
        let reader = History(Some(vec!["<context/>\nF1: fix   the build"]));

        let prompts = withdraw_undelivered_prompts(&pool, session_id, history(&reader))
            .await
            .unwrap();

        assert_eq!(texts(&prompts), vec!["F2: also check the tests"]);
        assert_eq!(delivery(&pool, recorded).await, "received_agent");
        // Its hand-over failed, so the resend claims it again.
        let claim = crate::domain::sessions::message_dispatch::claim(&pool, missing)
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

    /// Without a history to read, a prompt written to the process is left to
    /// the user; one never handed over is still sent again.
    #[tokio::test]
    async fn an_unconfirmed_prompt_is_never_sent_again_blindly() {
        let (pool, _, feature_id) = fixture().await;
        let session_id = session(&pool, feature_id, "running").await;
        let written = sent(&pool, session_id, "F1", "pending_agent").await;
        handed_over(&pool, written).await;
        let queued = sent(&pool, session_id, "F2", "pending_agent").await;
        sqlx::query(
            "INSERT INTO agent_message_dispatches (message_id, status) VALUES (?, 'pending')",
        )
        .bind(queued)
        .execute(&pool)
        .await
        .unwrap();

        for reader in [None, Some(History(None))] {
            let prompts =
                withdraw_undelivered_prompts(&pool, session_id, reader.as_ref().and_then(history))
                    .await
                    .unwrap();
            assert_eq!(texts(&prompts), vec!["F2"]);
            assert_eq!(delivery(&pool, written).await, "pending_agent");
        }
    }
}
