//! The admission of an automatic "continue" (`restart_continuations::live`).
//!
//! The resume is decided when a turn fails and sent seconds later. A prompt
//! the user sends meanwhile owns the conversation from then on: the resume
//! must neither start a turn after it nor join its turn as a follow-up. So the
//! resume re-checks the conversation at the point where prompts are admitted
//! (under the spawn claim for a runtime to start, before the turn reservation
//! for a live one), and is only ever admitted as the start of its own turn.

use chrono::{DateTime, Utc};

use crate::error::AppError;
use crate::restart_continuations::stop_stamp;

/// Stable code of the error a resume the conversation outran returns.
const SUPERSEDED_CODE: &str = "LIVE_RESUME_SUPERSEDED";
const SUPERSEDED_MESSAGE: &str = "The conversation moved on before Cadencr resumed it";

/// What the conversation looked like when its failed turn was resumed.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct ResumeAdmission {
    /// Newest user message when the turn failed.
    pub(crate) last_user_message_id: i64,
    /// A Stop up to then does not count: a prompt that starts something new,
    /// unlike a "continue", may follow a turn the user stopped before.
    pub(crate) forgives_stops_until: Option<DateTime<Utc>>,
}

impl ResumeAdmission {
    /// Whether the conversation still waits for this resume: no turn runs,
    /// no message but the resume's own (`own_message_uuid`) arrived since the
    /// failure, and no user Stop is recorded since that turn started (or since
    /// `forgives_stops_until`).
    pub(crate) async fn still_owed(
        self,
        pool: &sqlx::SqlitePool,
        session_id: i64,
        own_message_uuid: Option<&str>,
    ) -> Result<bool, sqlx::Error> {
        sqlx::query_scalar(
            "SELECT s.status != 'running'
                AND NOT EXISTS (
                    SELECT 1 FROM agent_messages m
                    WHERE m.session_id = s.id AND m.message_type = 'user_message'
                      AND m.id > ?1 AND m.message_uuid IS NOT ?2
                )
                AND NOT EXISTS (
                    SELECT 1 FROM agent_user_stops u
                    WHERE u.session_id = s.id AND (?3 IS NULL OR u.stopped_at > ?3)
                )
             FROM agent_sessions s WHERE s.id = ?4",
        )
        .bind(self.last_user_message_id)
        .bind(own_message_uuid)
        .bind(self.forgives_stops_until.map(stop_stamp))
        .bind(session_id)
        .fetch_one(pool)
        .await
    }
}

/// The error a resume the conversation outran is dropped with.
pub(crate) fn superseded() -> AppError {
    AppError::Coded {
        status: axum::http::StatusCode::CONFLICT,
        code: SUPERSEDED_CODE,
        message: SUPERSEDED_MESSAGE.to_owned(),
    }
}

/// Whether `error` says the resume was dropped because the conversation
/// moved on, as opposed to a failure the user must see.
pub(crate) fn is_superseded(error: &AppError) -> bool {
    matches!(error, AppError::Coded { code, .. } if *code == SUPERSEDED_CODE)
}

/// The same, for the prompt path's string errors.
pub(in crate::ws_session) fn superseded_reason() -> &'static str {
    SUPERSEDED_MESSAGE
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::fixture;

    async fn session(pool: &sqlx::SqlitePool, feature_id: i64, status: &str) -> i64 {
        sqlx::query_scalar(
            "INSERT INTO agent_sessions (feature_id, agent_type, status)
             VALUES (?, 'session', ?) RETURNING id",
        )
        .bind(feature_id)
        .bind(status)
        .fetch_one(pool)
        .await
        .unwrap()
    }

    async fn user_message(pool: &sqlx::SqlitePool, session_id: i64, uuid: &str) -> i64 {
        sqlx::query_scalar(
            "INSERT INTO agent_messages
             (session_id, role, content, message_type, message_uuid)
             VALUES (?, 'user', 'x', 'user_message', ?) RETURNING id",
        )
        .bind(session_id)
        .bind(uuid)
        .fetch_one(pool)
        .await
        .unwrap()
    }

    #[tokio::test]
    async fn a_newer_prompt_a_running_turn_or_a_stop_supersede_the_resume() {
        let (pool, _, feature_id) = fixture().await;
        let id = session(&pool, feature_id, "completed").await;
        let baseline = user_message(&pool, id, "before").await;
        let admission = ResumeAdmission {
            last_user_message_id: baseline,
            forgives_stops_until: None,
        };
        user_message(&pool, id, "own").await;
        assert!(admission.still_owed(&pool, id, Some("own")).await.unwrap());

        user_message(&pool, id, "typed-meanwhile").await;
        assert!(!admission.still_owed(&pool, id, Some("own")).await.unwrap());

        let fresh = session(&pool, feature_id, "running").await;
        let admission = ResumeAdmission {
            last_user_message_id: 0,
            forgives_stops_until: None,
        };
        assert!(!admission.still_owed(&pool, fresh, None).await.unwrap());

        let stopped = session(&pool, feature_id, "completed").await;
        crate::restart_continuations::record_user_stop(&pool, stopped, chrono::Utc::now())
            .await
            .unwrap();
        assert!(!admission.still_owed(&pool, stopped, None).await.unwrap());

        // A prompt that starts something new follows that Stop, not a later one.
        let now = Utc::now();
        let since = |at| ResumeAdmission {
            forgives_stops_until: Some(at),
            ..admission
        };
        let later = now + chrono::Duration::seconds(5);
        let earlier = now - chrono::Duration::seconds(5);
        assert!(since(later).still_owed(&pool, stopped, None).await.unwrap());
        assert!(!since(earlier)
            .still_owed(&pool, stopped, None)
            .await
            .unwrap());
    }

    #[test]
    fn only_the_superseded_error_is_recognized() {
        assert!(is_superseded(&superseded()));
        assert!(!is_superseded(&AppError::Conflict(
            SUPERSEDED_MESSAGE.into()
        )));
    }
}
