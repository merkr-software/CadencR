//! The rows of `pr_autopilots` and `pr_autopilot_attempts`. Every step names
//! what it was decided from: the user may have turned the follow-up off, or on
//! again, since, and a launch may have ended meanwhile.

use sqlx::{FromRow, SqliteConnection, SqlitePool};

use super::models::{PrAutopilot, PrAutopilotReason, PrAutopilotState, Status, MAX_ATTEMPTS};
use crate::error::AppError;

#[derive(Debug, Clone, PartialEq, Eq, FromRow)]
pub struct Follow {
    pub feature_id: i64,
    pub activation: String,
    pub pr_number: i64,
    pub branch: String,
    pub state: PrAutopilotState,
    pub reason: Option<PrAutopilotReason>,
    pub detail: Option<String>,
    pub attempts: i64,
    pub head_sha: String,
    pub announced: bool,
}

impl Follow {
    pub fn number(&self) -> u64 {
        self.pr_number.unsigned_abs()
    }

    pub fn status(&self) -> Status {
        Status {
            state: self.state,
            reason: self.reason,
            detail: self.detail.clone(),
        }
    }
}

impl From<Follow> for PrAutopilot {
    fn from(follow: Follow) -> Self {
        Self {
            feature_id: follow.feature_id,
            pr_number: follow.pr_number,
            branch: follow.branch,
            state: follow.state,
            reason: follow.reason,
            detail: follow.detail,
            attempts: follow.attempts,
            max_attempts: MAX_ATTEMPTS,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, sqlx::Type)]
#[sqlx(rename_all = "snake_case")]
pub enum AttemptStatus {
    /// Its message is on the way: found so after a restart, it may never have
    /// left.
    Sending,
    /// It was handed to the agent: from there on the attempt counts, whatever
    /// comes of it.
    Working,
    Ended,
}

#[derive(Debug, Clone, PartialEq, Eq, FromRow)]
pub struct Attempt {
    pub cause: String,
    pub session_id: i64,
    pub message_uuid: String,
    pub status: AttemptStatus,
}

pub async fn list(pool: &SqlitePool) -> Result<Vec<Follow>, AppError> {
    select(pool, None).await
}

pub async fn get(pool: &SqlitePool, feature_id: i64) -> Result<Option<Follow>, AppError> {
    Ok(select(pool, Some(feature_id)).await?.pop())
}

async fn select(pool: &SqlitePool, feature_id: Option<i64>) -> Result<Vec<Follow>, AppError> {
    Ok(sqlx::query_as(
        "SELECT feature_id, activation, pr_number, branch, state, reason, detail, attempts,
                head_sha, announced
         FROM pr_autopilots WHERE ?1 IS NULL OR feature_id = ?1 ORDER BY feature_id",
    )
    .bind(feature_id)
    .fetch_all(pool)
    .await?)
}

/// Turn the follow-up on. One already on for this pull request stays as it is.
pub async fn enable(
    pool: &SqlitePool,
    feature_id: i64,
    pr_number: i64,
    branch: &str,
) -> Result<(), AppError> {
    sqlx::query(
        "INSERT INTO pr_autopilots (feature_id, activation, pr_number, branch, state, reason)
         VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(feature_id) DO NOTHING",
    )
    .bind(feature_id)
    .bind(uuid::Uuid::new_v4().to_string())
    .bind(pr_number)
    .bind(branch)
    .bind(PrAutopilotState::Watching)
    .bind(PrAutopilotReason::ChecksRunning)
    .execute(pool)
    .await?;
    Ok(())
}

/// Turn it off, with its attempts. False when it was off, or on again since.
pub async fn remove(
    pool: &SqlitePool,
    feature_id: i64,
    activation: Option<&str>,
) -> Result<bool, AppError> {
    let removed = sqlx::query(
        "DELETE FROM pr_autopilots WHERE feature_id = ?1 AND (?2 IS NULL OR activation = ?2)",
    )
    .bind(feature_id)
    .bind(activation)
    .execute(pool)
    .await?
    .rows_affected();
    Ok(removed > 0)
}

/// Start over after it handed back: the same failure may be tried again.
pub async fn resume(pool: &SqlitePool, feature_id: i64) -> Result<bool, AppError> {
    let mut tx = pool.begin().await?;
    let resumed = sqlx::query(
        "UPDATE pr_autopilots
         SET activation = ?, state = ?, reason = ?, detail = NULL, attempts = 0,
             updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
         WHERE feature_id = ? AND state = ?",
    )
    .bind(uuid::Uuid::new_v4().to_string())
    .bind(PrAutopilotState::Watching)
    .bind(PrAutopilotReason::ChecksRunning)
    .bind(feature_id)
    .bind(PrAutopilotState::HandedOver)
    .execute(&mut *tx)
    .await?
    .rows_affected();
    if resumed > 0 {
        sqlx::query("DELETE FROM pr_autopilot_attempts WHERE feature_id = ?")
            .bind(feature_id)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    Ok(resumed > 0)
}

/// The attempt still under way, if any.
pub async fn open_attempt(pool: &SqlitePool, feature_id: i64) -> Result<Option<Attempt>, AppError> {
    Ok(sqlx::query_as(
        "SELECT cause, session_id, message_uuid, status FROM pr_autopilot_attempts
         WHERE feature_id = ? AND status <> ? ORDER BY id DESC LIMIT 1",
    )
    .bind(feature_id)
    .bind(AttemptStatus::Ended)
    .fetch_optional(pool)
    .await?)
}

pub async fn was_tried(pool: &SqlitePool, feature_id: i64, cause: &str) -> Result<bool, AppError> {
    Ok(sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM pr_autopilot_attempts WHERE feature_id = ? AND cause = ?)",
    )
    .bind(feature_id)
    .bind(cause)
    .fetch_one(pool)
    .await?)
}

/// What a step decided, written in one go.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Change {
    pub status: Status,
    pub attempts: i64,
    pub head_sha: String,
    pub announced: bool,
    /// The attempt this step settled.
    pub settled: Option<(String, Settled)>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Settled {
    /// It ran: its cause is not tried again.
    Ended,
    /// Its message never left, or a usage limit cut it: as if it never was.
    Withdrawn,
}

/// False when the follow-up changed meanwhile: nothing is written, and the
/// next look starts from what it became.
pub async fn apply(pool: &SqlitePool, follow: &Follow, change: &Change) -> Result<bool, AppError> {
    let mut tx = pool.begin().await?;
    let applied = write_status(&mut tx, follow, change).await?;
    if applied {
        if let Some((message_uuid, settled)) = &change.settled {
            settle(&mut tx, message_uuid, *settled).await?;
        }
        tx.commit().await?;
    }
    Ok(applied)
}

async fn write_status(
    conn: &mut SqliteConnection,
    follow: &Follow,
    change: &Change,
) -> Result<bool, AppError> {
    let written = sqlx::query(
        "UPDATE pr_autopilots
         SET state = ?, reason = ?, detail = ?, attempts = ?, head_sha = ?, announced = ?,
             updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
         WHERE feature_id = ? AND activation = ? AND state = ? AND attempts = ?",
    )
    .bind(change.status.state)
    .bind(change.status.reason)
    .bind(&change.status.detail)
    .bind(change.attempts)
    .bind(&change.head_sha)
    .bind(change.announced)
    .bind(follow.feature_id)
    .bind(&follow.activation)
    .bind(follow.state)
    .bind(follow.attempts)
    .execute(conn)
    .await?
    .rows_affected();
    Ok(written > 0)
}

async fn settle(
    conn: &mut SqliteConnection,
    message_uuid: &str,
    settled: Settled,
) -> Result<(), AppError> {
    match settled {
        Settled::Ended => {
            sqlx::query("UPDATE pr_autopilot_attempts SET status = ? WHERE message_uuid = ?")
                .bind(AttemptStatus::Ended)
                .bind(message_uuid)
                .execute(conn)
                .await?;
        }
        Settled::Withdrawn => {
            sqlx::query("DELETE FROM pr_autopilot_attempts WHERE message_uuid = ?")
                .bind(message_uuid)
                .execute(conn)
                .await?;
        }
    }
    Ok(())
}

/// Record an attempt before its message goes out. False when this cause was
/// already tried, or the follow-up changed: nothing must be sent.
pub async fn claim(
    pool: &SqlitePool,
    follow: &Follow,
    change: &Change,
    attempt: &Attempt,
) -> Result<bool, AppError> {
    let mut tx = pool.begin().await?;
    if !write_status(&mut tx, follow, change).await? {
        return Ok(false);
    }
    let claimed = sqlx::query(
        "INSERT INTO pr_autopilot_attempts (feature_id, cause, session_id, message_uuid, status)
         VALUES (?, ?, ?, ?, ?) ON CONFLICT(feature_id, cause) DO NOTHING",
    )
    .bind(follow.feature_id)
    .bind(&attempt.cause)
    .bind(attempt.session_id)
    .bind(&attempt.message_uuid)
    .bind(attempt.status)
    .execute(&mut *tx)
    .await?
    .rows_affected()
        > 0;
    if claimed {
        tx.commit().await?;
    }
    Ok(claimed)
}

/// The message was handed to the agent.
pub async fn mark_working(pool: &SqlitePool, message_uuid: &str) -> Result<(), AppError> {
    sqlx::query(
        "UPDATE pr_autopilot_attempts SET status = ? WHERE message_uuid = ? AND status = ?",
    )
    .bind(AttemptStatus::Working)
    .bind(message_uuid)
    .bind(AttemptStatus::Sending)
    .execute(pool)
    .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use cadencr_conversations::test_support::fixture;

    async fn followed() -> (SqlitePool, Follow, i64) {
        let (pool, _, feature_id) = fixture().await;
        let session_id = sqlx::query_scalar(
            "INSERT INTO agent_sessions (feature_id, agent_type, status)
             VALUES (?, 'session', 'completed') RETURNING id",
        )
        .bind(feature_id)
        .fetch_one(&pool)
        .await
        .unwrap();
        enable(&pool, feature_id, 7, "feature/x").await.unwrap();
        let follow = get(&pool, feature_id).await.unwrap().unwrap();
        (pool, follow, session_id)
    }

    fn sending(session_id: i64, message_uuid: &str) -> Attempt {
        Attempt {
            cause: "ci:sha-1".into(),
            session_id,
            message_uuid: message_uuid.into(),
            status: AttemptStatus::Sending,
        }
    }

    fn fixing(attempts: i64) -> Change {
        Change {
            status: Status::plain(PrAutopilotState::Fixing),
            attempts,
            head_sha: "sha-1".into(),
            announced: false,
            settled: None,
        }
    }

    #[tokio::test]
    async fn a_cause_already_tried_is_refused_and_changes_nothing() {
        let (pool, follow, session_id) = followed().await;
        let first = sending(session_id, "first");
        assert!(claim(&pool, &follow, &fixing(1), &first).await.unwrap());

        let now = get(&pool, follow.feature_id).await.unwrap().unwrap();
        let second = sending(session_id, "second");
        assert!(!claim(&pool, &now, &fixing(2), &second).await.unwrap());
        assert_eq!(get(&pool, follow.feature_id).await.unwrap(), Some(now));
    }

    #[tokio::test]
    async fn a_step_decided_from_what_is_no_longer_true_is_dropped() {
        let (pool, stale, session_id) = followed().await;
        let attempt = sending(session_id, "first");
        assert!(claim(&pool, &stale, &fixing(1), &attempt).await.unwrap());
        let late = Change {
            status: Status::watching(PrAutopilotReason::NoChecks),
            attempts: 0,
            ..fixing(0)
        };
        assert!(!apply(&pool, &stale, &late).await.unwrap());

        // Turned off, and on again: the one before sends nothing.
        remove(&pool, stale.feature_id, None).await.unwrap();
        enable(&pool, stale.feature_id, 7, "feature/x")
            .await
            .unwrap();
        assert!(!claim(&pool, &stale, &fixing(1), &attempt).await.unwrap());
        let open = open_attempt(&pool, stale.feature_id).await.unwrap();
        assert_eq!(open, None);
    }
}
