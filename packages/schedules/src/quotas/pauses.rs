//! Conversations a spent limit stopped (`quota_pauses`): offered a resume at
//! the reset, which only the user can accept.

use chrono::{DateTime, Utc};
use sqlx::SqlitePool;

use super::models::QuotaPause;
use super::QuotaAccount;
use crate::error::AppError;
use crate::schedules::models::{RecurrenceInput, SaveScheduleRequest, Schedule, ScheduleTarget};
use crate::schedules::recurrence::RecurrenceKind;
use crate::schedules::repository;

/// Providers count down to the second; a prompt sent on the very reset could
/// still be refused.
const AFTER_RESET_SECONDS: i64 = 60;
/// A resume accepted after the reset starts at the scheduler's next look.
const SOON_SECONDS: i64 = 5;

/// The turn a spent limit ended.
pub(super) struct StoppedTurn<'a> {
    pub feature_id: i64,
    pub session_id: i64,
    pub account: &'a QuotaAccount,
    pub resets_at: i64,
    /// Newest user message when the turn failed.
    pub last_user_message_id: i64,
}

/// Still waiting for an answer: the user neither accepted it nor wrote since.
macro_rules! where_offered {
    ($statement:literal) => {
        concat!(
            $statement,
            " WHERE p.feature_id = ? AND p.schedule_id IS NULL AND NOT EXISTS (
                SELECT 1 FROM agent_messages m
                WHERE m.session_id = p.session_id AND m.message_type = 'user_message'
                  AND m.id > p.last_user_message_id)"
        )
    };
}

/// Offer to resume the conversation. False when a resume it already accepted
/// is still to come: a second one would send the prompt twice.
pub(super) async fn offer(pool: &SqlitePool, turn: &StoppedTurn<'_>) -> Result<bool, AppError> {
    let rows = sqlx::query(
        "INSERT INTO quota_pauses
             (feature_id, session_id, provider, profile, resets_at, last_user_message_id)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(feature_id) DO UPDATE SET
             session_id = excluded.session_id, provider = excluded.provider,
             profile = excluded.profile, resets_at = excluded.resets_at,
             last_user_message_id = excluded.last_user_message_id,
             schedule_id = NULL, created_at = excluded.created_at
         WHERE NOT EXISTS (
             SELECT 1 FROM schedules s
             WHERE s.id = quota_pauses.schedule_id
               AND s.enabled = 1 AND s.next_run_at IS NOT NULL)",
    )
    .bind(turn.feature_id)
    .bind(turn.session_id)
    .bind(&turn.account.provider)
    .bind(&turn.account.profile)
    .bind(turn.resets_at)
    .bind(turn.last_user_message_id)
    .execute(pool)
    .await?
    .rows_affected();
    Ok(rows > 0)
}

pub(super) async fn offered(
    pool: &SqlitePool,
    feature_id: i64,
) -> Result<Option<QuotaPause>, AppError> {
    Ok(sqlx::query_as(where_offered!(
        "SELECT p.feature_id, p.provider, p.profile, p.resets_at FROM quota_pauses p"
    ))
    .bind(feature_id)
    .fetch_optional(pool)
    .await?)
}

/// Whether a limit that stopped this conversation still holds: the user had it
/// resumed at the reset, still to come, or has not answered the offer.
pub(crate) async fn holds(pool: &SqlitePool, feature_id: i64) -> Result<bool, AppError> {
    if let Some(pause) = offered(pool, feature_id).await? {
        return Ok(pause.resets_at + AFTER_RESET_SECONDS > Utc::now().timestamp());
    }
    Ok(sqlx::query_scalar(
        "SELECT EXISTS (
             SELECT 1 FROM quota_pauses p JOIN schedules s ON s.id = p.schedule_id
             WHERE p.feature_id = ? AND s.enabled = 1 AND s.next_run_at IS NOT NULL)",
    )
    .bind(feature_id)
    .fetch_one(pool)
    .await?)
}

/// Accept the offer: one prompt, in the same conversation, after the reset.
/// The offer is taken and the schedule made in one transaction, so a second
/// click, another device or a crash in between never plans two.
pub(super) async fn schedule_resume(
    pool: &SqlitePool,
    feature_id: i64,
    prompt: String,
    now: DateTime<Utc>,
) -> Result<Schedule, AppError> {
    let gone = || AppError::Conflict("this conversation is no longer waiting for a reset".into());
    let pause = offered(pool, feature_id).await?.ok_or_else(gone)?;
    let run_at = (pause.resets_at + AFTER_RESET_SECONDS).max(now.timestamp() + SOON_SECONDS);
    let run_at = DateTime::from_timestamp(run_at, 0)
        .ok_or_else(|| AppError::BadRequest("the limit's reset time is not a date".into()))?;
    let ready = repository::prepare(pool, resume_request(feature_id, prompt, run_at)).await?;
    let mut tx = pool.begin().await?;
    let id = repository::insert_prepared(&mut tx, &ready).await?;
    let taken = sqlx::query(where_offered!(
        "UPDATE quota_pauses AS p SET schedule_id = ?"
    ))
    .bind(id)
    .bind(feature_id)
    .execute(&mut *tx)
    .await?
    .rows_affected();
    if taken == 0 {
        // Dropping the transaction takes the schedule back with it.
        return Err(gone());
    }
    tx.commit().await?;
    repository::require_row(repository::get(pool, id).await?, id)
}

fn resume_request(feature_id: i64, prompt: String, run_at: DateTime<Utc>) -> SaveScheduleRequest {
    SaveScheduleRequest {
        name: None,
        prompt,
        target: ScheduleTarget::conversation(feature_id),
        recurrence: RecurrenceInput {
            kind: RecurrenceKind::Once,
            run_at: Some(run_at.to_rfc3339()),
            interval_seconds: None,
            time_of_day: None,
            weekdays: None,
            day_of_month: None,
            timezone: Some("UTC".into()),
        },
        condition: None,
        enabled: None,
    }
}

/// Decline the offer. A resume already accepted is cancelled as a schedule.
pub(super) async fn dismiss(pool: &SqlitePool, feature_id: i64) -> Result<bool, AppError> {
    let rows = sqlx::query("DELETE FROM quota_pauses WHERE feature_id = ? AND schedule_id IS NULL")
        .bind(feature_id)
        .execute(pool)
        .await?
        .rows_affected();
    Ok(rows > 0)
}

/// The resume planned for the session's conversation, unless `message_uuid` was
/// already sent: a message sent again after a lost connection is not a new one.
pub(super) async fn planned_resume(
    pool: &SqlitePool,
    session_id: i64,
    message_uuid: &str,
) -> Result<Option<i64>, AppError> {
    Ok(sqlx::query_scalar(
        "SELECT p.schedule_id FROM quota_pauses p
         JOIN agent_sessions s ON s.feature_id = p.feature_id
         WHERE s.id = ?1 AND p.schedule_id IS NOT NULL AND NOT EXISTS (
             SELECT 1 FROM agent_messages
             WHERE session_id = ?1 AND message_uuid = ?2)",
    )
    .bind(session_id)
    .bind(message_uuid)
    .fetch_optional(pool)
    .await?)
}

/// Cancel a planned resume the user made pointless, unless it was sent or is
/// being sent. One edited since is linked to no pause: it is the user's own.
pub(super) async fn cancel_resume(pool: &SqlitePool, id: i64) -> Result<bool, AppError> {
    let rows = sqlx::query(
        "DELETE FROM schedules
         WHERE id = ? AND enabled = 1 AND next_run_at IS NOT NULL AND claim_token IS NULL
           AND id IN (SELECT schedule_id FROM quota_pauses)",
    )
    .bind(id)
    .execute(pool)
    .await?
    .rows_affected();
    Ok(rows > 0)
}

/// Schedule `id` is about to be sent by hand: when it is a planned resume, that
/// is its one run. True when it was.
pub(super) async fn take_resume(pool: &SqlitePool, id: i64) -> Result<bool, AppError> {
    let rows = sqlx::query(
        "UPDATE schedules SET next_run_at = NULL, updated_at = datetime('now')
         WHERE id = ? AND next_run_at IS NOT NULL AND claim_token IS NULL
           AND id IN (SELECT schedule_id FROM quota_pauses)",
    )
    .bind(id)
    .execute(pool)
    .await?
    .rows_affected();
    Ok(rows > 0)
}

/// A resume taken by hand failed: ask again instead of planning it again, as
/// its prompt may have left all the same (the offer then ends by itself).
pub(super) async fn offer_again(pool: &SqlitePool, id: i64) -> Result<Option<i64>, AppError> {
    let mut tx = pool.begin().await?;
    let feature_id = sqlx::query_scalar(
        "UPDATE quota_pauses SET schedule_id = NULL WHERE schedule_id = ? RETURNING feature_id",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;
    if feature_id.is_some() {
        sqlx::query("DELETE FROM schedules WHERE id = ?")
            .bind(id)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    Ok(feature_id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use cadencr_conversations::sessions::user_messages::last_user_message_id;
    use cadencr_conversations::test_support::fixture;

    /// Far off: the scheduler refuses an instant past on the real clock.
    const RESET: i64 = 4_000_000_000;

    fn before_reset() -> DateTime<Utc> {
        DateTime::from_timestamp(RESET - 3600, 0).unwrap()
    }

    fn account() -> QuotaAccount {
        QuotaAccount {
            provider: "fake".into(),
            profile: None,
        }
    }

    async fn session(pool: &SqlitePool, feature_id: i64) -> i64 {
        sqlx::query_scalar(
            "INSERT INTO agent_sessions (feature_id, agent_type, status)
             VALUES (?, 'session', 'completed') RETURNING id",
        )
        .bind(feature_id)
        .fetch_one(pool)
        .await
        .unwrap()
    }

    async fn write(pool: &SqlitePool, session_id: i64) {
        sqlx::query(
            "INSERT INTO agent_messages (session_id, role, content, message_type)
             VALUES (?, 'user', 'hello', 'user_message')",
        )
        .bind(session_id)
        .execute(pool)
        .await
        .unwrap();
    }

    async fn stop(pool: &SqlitePool, feature_id: i64, session_id: i64, resets_at: i64) -> bool {
        let last_user_message_id = last_user_message_id(pool, session_id).await.unwrap();
        offer(
            pool,
            &StoppedTurn {
                feature_id,
                session_id,
                account: &account(),
                resets_at,
                last_user_message_id,
            },
        )
        .await
        .unwrap()
    }

    async fn schedules(pool: &SqlitePool) -> i64 {
        sqlx::query_scalar("SELECT COUNT(*) FROM schedules")
            .fetch_one(pool)
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn accepting_plans_one_prompt_after_the_reset() {
        let (pool, _, feature) = fixture().await;
        let session = session(&pool, feature).await;
        write(&pool, session).await;
        assert!(stop(&pool, feature, session, RESET).await);
        assert_eq!(
            offered(&pool, feature).await.unwrap().unwrap().resets_at,
            RESET
        );

        let resume = || schedule_resume(&pool, feature, "go on".into(), before_reset());
        let schedule = resume().await.unwrap();
        assert_eq!(schedule.target.feature_id, Some(feature));
        assert_eq!(schedule.prompt, "go on");
        let run_at = DateTime::parse_from_rfc3339(schedule.next_run_at.as_deref().unwrap());
        assert_eq!(run_at.unwrap().timestamp(), RESET + AFTER_RESET_SECONDS);

        assert!(matches!(resume().await, Err(AppError::Conflict(_))));
        assert_eq!(offered(&pool, feature).await.unwrap(), None);
        assert_eq!(schedules(&pool).await, 1);
    }

    #[tokio::test]
    async fn a_second_limit_before_the_resume_offers_nothing_more() {
        let (pool, _, feature) = fixture().await;
        let session = session(&pool, feature).await;
        stop(&pool, feature, session, RESET).await;
        let schedule = schedule_resume(&pool, feature, "go on".into(), before_reset())
            .await
            .unwrap();
        write(&pool, session).await;
        assert!(!stop(&pool, feature, session, RESET).await);

        // Once that resume ran, hitting the next limit offers another.
        sqlx::query("UPDATE schedules SET next_run_at = NULL WHERE id = ?")
            .bind(schedule.id)
            .execute(&pool)
            .await
            .unwrap();
        assert!(stop(&pool, feature, session, RESET + 18_000).await);
        assert!(offered(&pool, feature).await.unwrap().is_some());
    }

    #[tokio::test]
    async fn an_offer_ends_once_the_user_writes_or_declines() {
        let (pool, _, feature) = fixture().await;
        let session = session(&pool, feature).await;
        stop(&pool, feature, session, RESET).await;
        write(&pool, session).await;
        assert_eq!(offered(&pool, feature).await.unwrap(), None);
        let late = schedule_resume(&pool, feature, "go on".into(), before_reset()).await;
        assert!(matches!(late, Err(AppError::Conflict(_))));

        stop(&pool, feature, session, RESET).await;
        assert!(dismiss(&pool, feature).await.unwrap());
        assert_eq!(offered(&pool, feature).await.unwrap(), None);
        assert_eq!(schedules(&pool).await, 0);
    }

    #[tokio::test]
    async fn an_offer_accepted_after_the_reset_resumes_soon() {
        let (pool, _, feature) = fixture().await;
        let session = session(&pool, feature).await;
        stop(&pool, feature, session, RESET).await;
        let now = DateTime::from_timestamp(RESET + 7200, 0).unwrap();
        let schedule = schedule_resume(&pool, feature, "go on".into(), now)
            .await
            .unwrap();
        assert!(schedule.next_run_at.is_some());
    }

    #[tokio::test]
    async fn cancelling_the_planned_resume_settles_the_pause() {
        let (pool, _, feature) = fixture().await;
        let session = session(&pool, feature).await;
        stop(&pool, feature, session, RESET).await;
        let schedule = schedule_resume(&pool, feature, "go on".into(), before_reset())
            .await
            .unwrap();
        repository::delete(&pool, schedule.id).await.unwrap();
        let left: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM quota_pauses")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(left, 0);
    }

    async fn planned(pool: &SqlitePool, feature: i64, session: i64) -> i64 {
        assert!(stop(pool, feature, session, RESET).await);
        schedule_resume(pool, feature, "go on".into(), before_reset())
            .await
            .unwrap()
            .id
    }

    #[tokio::test]
    async fn writing_before_the_reset_cancels_the_planned_resume_alone() {
        let (pool, _, feature) = fixture().await;
        let session = session(&pool, feature).await;
        let mine = resume_request(feature, "mine".into(), before_reset());
        repository::insert(&pool, mine).await.unwrap();
        assert_eq!(planned_resume(&pool, session, "a").await.unwrap(), None);

        let resume = planned(&pool, feature, session).await;
        let found = planned_resume(&pool, session, "a").await.unwrap();
        assert_eq!(found, Some(resume));
        assert!(cancel_resume(&pool, resume).await.unwrap());
        assert_eq!(schedules(&pool).await, 1);

        // The limit still holds: the user is asked again.
        write(&pool, session).await;
        assert!(stop(&pool, feature, session, RESET).await);
        assert!(offered(&pool, feature).await.unwrap().is_some());
    }

    #[tokio::test]
    async fn the_users_own_prompt_cancels_the_planned_resume_and_says_so() {
        let (pool, _, feature) = fixture().await;
        let session = session(&pool, feature).await;
        let resume = planned(&pool, feature, session).await;
        let state = crate::state::SchedulesState::quiet(pool.clone());
        let mut changes = state.events_tx.subscribe();

        super::super::user_took_over(&state, session, "a")
            .await
            .unwrap();

        assert_eq!(schedules(&pool).await, 0);
        assert_eq!(changes.try_recv().unwrap().schedule_id, resume);
    }

    #[tokio::test]
    async fn a_message_sent_again_is_not_a_new_one() {
        let (pool, _, feature) = fixture().await;
        let session = session(&pool, feature).await;
        planned(&pool, feature, session).await;
        write(&pool, session).await;
        sqlx::query("UPDATE agent_messages SET message_uuid = 'sent'")
            .execute(&pool)
            .await
            .unwrap();
        assert_eq!(planned_resume(&pool, session, "sent").await.unwrap(), None);
    }

    #[tokio::test]
    async fn a_resume_being_sent_or_paused_is_left_alone() {
        let (pool, _, feature) = fixture().await;
        let session = session(&pool, feature).await;
        let resume = planned(&pool, feature, session).await;
        sqlx::query("UPDATE schedules SET claim_token = 'sending'")
            .execute(&pool)
            .await
            .unwrap();
        assert!(!cancel_resume(&pool, resume).await.unwrap());
        assert!(!take_resume(&pool, resume).await.unwrap());
        sqlx::query("UPDATE schedules SET claim_token = NULL")
            .execute(&pool)
            .await
            .unwrap();
        let enable = |on| repository::set_enabled(&pool, resume, on);
        enable(false).await.unwrap();
        assert!(!cancel_resume(&pool, resume).await.unwrap());
        enable(true).await.unwrap();
        assert!(cancel_resume(&pool, resume).await.unwrap());
    }

    #[tokio::test]
    async fn an_edited_resume_is_the_users_own_schedule() {
        let (pool, _, feature) = fixture().await;
        let session = session(&pool, feature).await;
        let resume = planned(&pool, feature, session).await;
        let edited = resume_request(feature, "my own words".into(), before_reset());
        repository::update(&pool, resume, edited).await.unwrap();
        assert_eq!(planned_resume(&pool, session, "a").await.unwrap(), None);
        assert!(!cancel_resume(&pool, resume).await.unwrap());
        assert!(!take_resume(&pool, resume).await.unwrap());
    }

    #[tokio::test]
    async fn a_resume_sent_by_hand_is_not_sent_again_at_the_reset() {
        let (pool, _, feature) = fixture().await;
        let session = session(&pool, feature).await;
        let resume = planned(&pool, feature, session).await;
        assert!(take_resume(&pool, resume).await.unwrap());
        let schedule = repository::get(&pool, resume).await.unwrap().unwrap();
        assert_eq!(schedule.next_run_at, None);
        // The turn it starts can hit the limit again before it is recorded.
        write(&pool, session).await;
        assert!(stop(&pool, feature, session, RESET).await);
    }

    #[tokio::test]
    async fn a_resume_that_failed_by_hand_is_offered_again_unless_it_left() {
        let (pool, _, feature) = fixture().await;
        let session = session(&pool, feature).await;
        for left in [false, true] {
            let resume = planned(&pool, feature, session).await;
            take_resume(&pool, resume).await.unwrap();
            if left {
                write(&pool, session).await;
            }
            let asked = offer_again(&pool, resume).await.unwrap();
            assert_eq!(asked, Some(feature));
            assert_eq!(offered(&pool, feature).await.unwrap().is_some(), !left);
            assert_eq!(schedules(&pool).await, 0);
        }
    }
}
