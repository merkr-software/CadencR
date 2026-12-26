use sqlx::SqlitePool;

use super::reads::get;
use crate::domain::schedules::condition::CheckRecord;
use crate::domain::schedules::machine_target::RemoteRun;
use crate::domain::schedules::models::Schedule;
use crate::error::AppError;

/// How long a dispatch claim stays honoured before another pass may take it
/// over. A run that is still in flight after this has almost certainly died
/// with the process that owned it; leaving the claim forever would wedge the
/// schedule permanently, which is worse than a rare duplicate.
///
/// Must outlast the slowest legitimate run: a condition command at its
/// timeout ceiling (10 min) followed by a dispatch at its own (10 min).
const STALE_CLAIM_MINUTES: i64 = 25;

pub struct ClaimedSchedule {
    pub schedule: Schedule,
    pub claim: RunClaim,
}

/// A timer run's hold on its schedule: the claim token, and the revision
/// the schedule had when it was claimed. An edit, a pause or a resume moves
/// the revision: what the run then writes is refused (`RunFence`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RunClaim {
    pub token: String,
    pub revision: i64,
}

/// What runs a schedule now: the timer under its claim, or the user (Run
/// now) with the revision it read before reading the schedule.
#[derive(Debug, Clone, Copy)]
pub enum RunBy<'a> {
    Timer(&'a RunClaim),
    Manual { revision: i64 },
}

impl<'a> RunBy<'a> {
    pub fn claim(self) -> Option<&'a RunClaim> {
        match self {
            Self::Timer(claim) => Some(claim),
            Self::Manual { .. } => None,
        }
    }

    /// The revision the run was built from.
    pub fn revision(self) -> i64 {
        match self {
            Self::Timer(claim) => claim.revision,
            Self::Manual { revision } => revision,
        }
    }
}

/// The schedule's revision, `None` once it is gone. Read before the schedule
/// itself, so a run built from what follows is fenced by it.
pub async fn revision(pool: &SqlitePool, id: i64) -> Result<Option<i64>, AppError> {
    Ok(
        sqlx::query_scalar("SELECT revision FROM schedules WHERE id = ?")
            .bind(id)
            .fetch_optional(pool)
            .await?,
    )
}

/// Take ownership of the next due schedule, or `None` when nothing is due.
///
/// The claim is what makes dispatch at-most-once per tick: the row is stamped
/// in the same statement that selects it, so a second pass (or a second
/// process) skips it instead of double-sending.
pub async fn claim_due(pool: &SqlitePool) -> Result<Option<ClaimedSchedule>, AppError> {
    let token = uuid::Uuid::new_v4().to_string();
    let claimed: Option<(i64, i64)> = sqlx::query_as(
        "UPDATE schedules
         SET claim_token = ?, claimed_at = datetime('now'), updated_at = datetime('now')
         WHERE id = (
             SELECT id FROM schedules
             WHERE enabled = 1
               AND next_run_at IS NOT NULL
               AND next_run_at <= datetime('now')
               AND (
                   claim_token IS NULL
                   OR claimed_at IS NULL
                   OR claimed_at <= datetime('now', ?)
               )
             ORDER BY next_run_at ASC
             LIMIT 1
         )
         RETURNING id, revision",
    )
    .bind(&token)
    .bind(format!("-{STALE_CLAIM_MINUTES} minutes"))
    .fetch_optional(pool)
    .await?;

    let Some((id, revision)) = claimed else {
        return Ok(None);
    };
    // The projection joins conversation/project context, which RETURNING can't
    // produce, so the claimed row is read back through the shared query. An
    // edit in between moved the revision: the run then queues nothing.
    let Some(schedule) = get(pool, id).await? else {
        return Ok(None);
    };
    Ok(Some(ClaimedSchedule {
        schedule,
        claim: RunClaim { token, revision },
    }))
}

/// Outcome of one dispatch attempt.
pub struct RunOutcome {
    pub status: &'static str,
    /// Surfaced verbatim on the schedule row so the user sees *why* nothing
    /// arrived, not merely that nothing did.
    pub error: Option<String>,
    /// Conversation the run landed in, for the "open last run" link.
    pub feature_id: Option<i64>,
    /// Where the rule points next; `None` finishes a one-shot schedule.
    pub next_run_at: Option<String>,
    /// The other machine the run was queued for; `None` for a run here (or
    /// none at all), which clears the previous run's.
    pub elsewhere: Option<RemoteRun>,
}

/// Record the outcome, where it went and roll the rule forward, releasing
/// the claim, in one write: a Stop or a Run now landing once the claim is
/// released cannot pair this run's result with another run's destination.
///
/// Guarded on the claim token: if the claim was stolen (a stale-claim takeover
/// after this process stalled), the newer owner is authoritative and this write
/// must not clobber it. An edit, pause or resume committed since the claim
/// (its revision moved) set `next_run_at` itself: it is kept.
pub async fn finish_run(
    pool: &SqlitePool,
    id: i64,
    claim: &RunClaim,
    outcome: RunOutcome,
) -> Result<(), AppError> {
    // A skipped run never reached the agent, so it must not inflate the count
    // of runs the user sees, but it does replace `last_status` — that is how
    // the UI explains why nothing arrived.
    let counted = matches!(outcome.status, "sent" | "failed");
    let rows = sqlx::query(
        "UPDATE schedules SET
            last_run_at = datetime('now'),
            last_status = ?,
            last_error = ?,
            last_feature_id = COALESCE(?, last_feature_id),
            last_node_id = ?, last_queue_uuid = ?, last_conversation_uuid = ?,
            run_count = run_count + ?,
            next_run_at = CASE WHEN revision = ? THEN datetime(?) ELSE next_run_at END,
            claim_token = NULL,
            claimed_at = NULL,
            updated_at = datetime('now')
         WHERE id = ? AND claim_token = ?",
    )
    .bind(outcome.status)
    .bind(&outcome.error)
    .bind(outcome.feature_id)
    .bind(outcome.elsewhere.as_ref().map(|run| &run.node_id))
    .bind(outcome.elsewhere.as_ref().map(|run| &run.queue_uuid))
    .bind(
        outcome
            .elsewhere
            .as_ref()
            .and_then(|run| run.conversation_uuid.as_ref()),
    )
    .bind(i64::from(counted))
    .bind(claim.revision)
    .bind(&outcome.next_run_at)
    .bind(id)
    .bind(&claim.token)
    .execute(pool)
    .await?
    .rows_affected();
    if rows != 1 {
        return Err(AppError::internal(format!(
            "schedule {id} dispatch claim is no longer current"
        )));
    }
    Ok(())
}

/// Release a claim without recording a delivery: the condition passed, or the
/// agent was busy. The rule still rolls forward — that is what makes the next
/// evaluation happen at the next slot rather than on the next tick.
/// As [`finish_run`], an edit committed since the claim keeps its own
/// `next_run_at`.
pub async fn release_claim(
    pool: &SqlitePool,
    id: i64,
    claim: &RunClaim,
    next_run_at: Option<&str>,
) -> Result<(), AppError> {
    let rows = sqlx::query(
        "UPDATE schedules SET
            next_run_at = CASE WHEN revision = ? THEN datetime(?) ELSE next_run_at END,
            claim_token = NULL, claimed_at = NULL, updated_at = datetime('now')
         WHERE id = ? AND claim_token = ?",
    )
    .bind(claim.revision)
    .bind(next_run_at)
    .bind(id)
    .bind(&claim.token)
    .execute(pool)
    .await?
    .rows_affected();
    if rows != 1 {
        return Err(AppError::internal(format!(
            "schedule {id} dispatch claim is no longer current"
        )));
    }
    Ok(())
}

/// Let go of a claim whose run the schedule's own change superseded (an
/// edit, a pause, a deletion): that change owns `next_run_at` now, so it is
/// left alone. A deleted schedule has nothing to release.
pub async fn drop_claim(pool: &SqlitePool, id: i64, token: &str) -> Result<(), AppError> {
    sqlx::query(
        "UPDATE schedules SET claim_token = NULL, claimed_at = NULL
         WHERE id = ? AND claim_token = ?",
    )
    .bind(id)
    .bind(token)
    .execute(pool)
    .await?;
    Ok(())
}

/// Record the outcome of a condition evaluation. Independent of the claim: a
/// check result is true whoever owns the row, and it never moves the rule.
pub async fn record_check(pool: &SqlitePool, id: i64, check: CheckRecord) -> Result<(), AppError> {
    sqlx::query(
        "UPDATE schedules SET
            last_check_at = datetime('now'), last_check_status = ?, last_check_exit_code = ?,
            updated_at = datetime('now')
         WHERE id = ?",
    )
    .bind(check.status)
    .bind(check.exit_code)
    .bind(id)
    .execute(pool)
    .await?;
    Ok(())
}

/// Record a manual "run now" outcome. Unlike [`finish_run`] this holds no claim
/// and never touches `next_run_at` — running a schedule by hand reports the
/// result without disturbing when it fires next. As there, the result and
/// where the run went are one write.
pub async fn record_manual_run(
    pool: &SqlitePool,
    id: i64,
    status: &str,
    error: Option<&str>,
    feature_id: Option<i64>,
    elsewhere: Option<&RemoteRun>,
) -> Result<(), AppError> {
    sqlx::query(
        "UPDATE schedules SET
            last_run_at = datetime('now'), last_status = ?, last_error = ?,
            last_feature_id = COALESCE(?, last_feature_id),
            last_node_id = ?, last_queue_uuid = ?, last_conversation_uuid = ?,
            run_count = run_count + 1, updated_at = datetime('now')
         WHERE id = ?",
    )
    .bind(status)
    .bind(error)
    .bind(feature_id)
    .bind(elsewhere.map(|run| &run.node_id))
    .bind(elsewhere.map(|run| &run.queue_uuid))
    .bind(elsewhere.and_then(|run| run.conversation_uuid.as_ref()))
    .bind(id)
    .execute(pool)
    .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::super::test_support::once_into_conversation;
    use super::super::{insert, set_enabled};
    use super::*;
    use crate::domain::conversations::test_support::fixture;

    /// Insert a schedule and force it due, bypassing the "future only" rule the
    /// save path enforces.
    async fn due_schedule(pool: &SqlitePool, feature_id: i64) -> Schedule {
        let created = insert(
            pool,
            once_into_conversation(feature_id, "2099-01-01T09:00:00Z"),
        )
        .await
        .unwrap();
        sqlx::query("UPDATE schedules SET next_run_at = '2000-01-01 09:00:00' WHERE id = ?")
            .bind(created.id)
            .execute(pool)
            .await
            .unwrap();
        created
    }

    #[tokio::test]
    async fn claim_takes_one_due_row_at_a_time() {
        let (pool, _, feature_id) = fixture().await;
        let created = due_schedule(&pool, feature_id).await;

        let claim = claim_due(&pool).await.unwrap().unwrap();
        assert_eq!(claim.schedule.id, created.id);
        // Already claimed: a second pass finds nothing rather than re-sending.
        assert!(claim_due(&pool).await.unwrap().is_none());
    }

    #[tokio::test]
    async fn future_and_paused_schedules_are_never_due() {
        let (pool, _, feature_id) = fixture().await;
        insert(
            &pool,
            once_into_conversation(feature_id, "2099-01-01T09:00:00Z"),
        )
        .await
        .unwrap();
        assert!(claim_due(&pool).await.unwrap().is_none());

        let paused = due_schedule(&pool, feature_id).await;
        set_enabled(&pool, paused.id, false).await.unwrap();
        assert!(claim_due(&pool).await.unwrap().is_none());
    }

    #[tokio::test]
    async fn finishing_a_one_off_clears_its_next_run() {
        let (pool, _, feature_id) = fixture().await;
        let created = due_schedule(&pool, feature_id).await;
        let claim = claim_due(&pool).await.unwrap().unwrap();

        finish_run(
            &pool,
            created.id,
            &claim.claim,
            RunOutcome {
                status: "sent",
                error: None,
                feature_id: Some(feature_id),
                next_run_at: None,
                elsewhere: None,
            },
        )
        .await
        .unwrap();

        let after = super::get(&pool, created.id).await.unwrap().unwrap();
        assert!(after.completed);
        assert_eq!(after.run_count, 1);
        assert_eq!(after.last_run.as_ref().unwrap().status, "sent");
        assert_eq!(after.last_run.unwrap().feature_id, Some(feature_id));
        assert!(claim_due(&pool).await.unwrap().is_none());
    }

    #[tokio::test]
    async fn a_skipped_run_records_itself_without_counting_as_a_run() {
        let (pool, _, feature_id) = fixture().await;
        let created = due_schedule(&pool, feature_id).await;
        let claim = claim_due(&pool).await.unwrap().unwrap();

        finish_run(
            &pool,
            created.id,
            &claim.claim,
            RunOutcome {
                status: "skipped",
                error: Some("missed by more than 24 hours".into()),
                feature_id: None,
                next_run_at: None,
                elsewhere: None,
            },
        )
        .await
        .unwrap();

        let after = super::get(&pool, created.id).await.unwrap().unwrap();
        assert_eq!(after.run_count, 0);
        assert_eq!(after.last_run.as_ref().unwrap().status, "skipped");
    }

    /// An edit committed while the run was out set the next run itself.
    #[tokio::test]
    async fn a_run_finished_after_an_edit_keeps_the_edits_next_run() {
        let (pool, _, feature_id) = fixture().await;
        let created = due_schedule(&pool, feature_id).await;
        let claim = claim_due(&pool).await.unwrap().unwrap();
        let edit = once_into_conversation(feature_id, "2099-01-01T09:00:00Z");
        let edited = super::super::update(&pool, created.id, edit)
            .await
            .unwrap()
            .schedule;

        finish_run(
            &pool,
            created.id,
            &claim.claim,
            RunOutcome {
                status: "sent",
                error: None,
                feature_id: None,
                next_run_at: Some("2098-01-01T00:00:00Z".into()),
                elsewhere: None,
            },
        )
        .await
        .unwrap();

        let after = super::get(&pool, created.id).await.unwrap().unwrap();
        assert_eq!(after.next_run_at, edited.next_run_at);
        assert_eq!(after.last_run.unwrap().status, "sent");
    }

    /// As for a finished run, a released one keeps the edit's next run.
    #[tokio::test]
    async fn a_claim_released_after_an_edit_keeps_the_edits_next_run() {
        let (pool, _, feature_id) = fixture().await;
        let created = due_schedule(&pool, feature_id).await;
        let claim = claim_due(&pool).await.unwrap().unwrap();
        let edit = once_into_conversation(feature_id, "2099-01-01T09:00:00Z");
        let edited = super::super::update(&pool, created.id, edit)
            .await
            .unwrap()
            .schedule;

        release_claim(&pool, created.id, &claim.claim, Some("2098-01-01 00:00:00"))
            .await
            .unwrap();

        let after = super::get(&pool, created.id).await.unwrap().unwrap();
        assert_eq!(after.next_run_at, edited.next_run_at);
    }

    async fn destination(pool: &SqlitePool, id: i64) -> (Option<String>, Option<String>) {
        sqlx::query_as("SELECT last_status, last_node_id FROM schedules WHERE id = ?")
            .bind(id)
            .fetch_one(pool)
            .await
            .unwrap()
    }

    /// A run's result and where it went are one write: no other run's write
    /// can land between them and leave one run's status beside another's
    /// machine.
    #[tokio::test]
    async fn a_run_records_its_result_and_destination_together() {
        let (pool, _, feature_id) = fixture().await;
        let created = due_schedule(&pool, feature_id).await;
        let claim = claim_due(&pool).await.unwrap().unwrap();
        let run = RemoteRun {
            node_id: "node-b".into(),
            queue_uuid: "queue-1".into(),
            conversation_uuid: None,
        };
        let outcome = |elsewhere: Option<RemoteRun>| RunOutcome {
            status: "sent",
            error: None,
            feature_id: None,
            next_run_at: None,
            elsewhere,
        };
        // A stale finish writes neither.
        let stale = RunClaim {
            token: "stale".into(),
            revision: claim.claim.revision,
        };
        assert!(
            finish_run(&pool, created.id, &stale, outcome(Some(run.clone())))
                .await
                .is_err()
        );
        assert_eq!(destination(&pool, created.id).await, (None, None));

        finish_run(&pool, created.id, &claim.claim, outcome(Some(run.clone())))
            .await
            .unwrap();
        assert_eq!(
            destination(&pool, created.id).await,
            (Some("sent".into()), Some("node-b".into()))
        );
        // A Run now here, landing right after the claim was released.
        record_manual_run(&pool, created.id, "failed", Some("no"), None, None)
            .await
            .unwrap();
        assert_eq!(
            destination(&pool, created.id).await,
            (Some("failed".into()), None)
        );
        record_manual_run(&pool, created.id, "sent", None, None, Some(&run))
            .await
            .unwrap();
        assert_eq!(
            destination(&pool, created.id).await,
            (Some("sent".into()), Some("node-b".into()))
        );
    }

    // A stolen claim means another pass owns the row; writing anyway would
    // resurrect a run the new owner already rolled forward.
    #[tokio::test]
    async fn finishing_with_a_stale_token_is_rejected() {
        let (pool, _, feature_id) = fixture().await;
        let created = due_schedule(&pool, feature_id).await;
        let claim = claim_due(&pool).await.unwrap().unwrap();
        let stale = RunClaim {
            token: "not-the-current-token".into(),
            revision: claim.claim.revision,
        };

        let result = finish_run(
            &pool,
            created.id,
            &stale,
            RunOutcome {
                status: "sent",
                error: None,
                feature_id: None,
                next_run_at: None,
                elsewhere: None,
            },
        )
        .await;
        assert!(result.is_err());
    }

    // A process that died mid-dispatch must not wedge the schedule forever.
    #[tokio::test]
    async fn an_abandoned_claim_is_reclaimed_once_it_goes_stale() {
        let (pool, _, feature_id) = fixture().await;
        let created = due_schedule(&pool, feature_id).await;
        claim_due(&pool).await.unwrap().unwrap();

        sqlx::query("UPDATE schedules SET claimed_at = datetime('now', '-1 hour') WHERE id = ?")
            .bind(created.id)
            .execute(&pool)
            .await
            .unwrap();

        let reclaimed = claim_due(&pool).await.unwrap().unwrap();
        assert_eq!(reclaimed.schedule.id, created.id);
    }

    #[tokio::test]
    async fn a_manual_run_records_history_without_moving_the_next_run() {
        let (pool, _, feature_id) = fixture().await;
        let created = insert(
            &pool,
            once_into_conversation(feature_id, "2099-01-01T09:00:00Z"),
        )
        .await
        .unwrap();

        record_manual_run(&pool, created.id, "sent", None, Some(feature_id), None)
            .await
            .unwrap();

        let after = super::get(&pool, created.id).await.unwrap().unwrap();
        assert_eq!(after.run_count, 1);
        assert_eq!(after.next_run_at, created.next_run_at);
    }

    // A passing check delivers nothing, so it must leave the delivery history
    // alone while still rolling the rule and freeing the row.
    #[tokio::test]
    async fn a_held_check_releases_the_claim_without_touching_delivery_history() {
        use crate::domain::schedules::condition::CheckRecord;
        use crate::domain::schedules::models::ScheduleCheckStatus;

        let (pool, _, feature_id) = fixture().await;
        let created = due_schedule(&pool, feature_id).await;
        let claim = claim_due(&pool).await.unwrap().unwrap();

        record_check(
            &pool,
            created.id,
            CheckRecord {
                status: ScheduleCheckStatus::Passed,
                exit_code: Some(0),
            },
        )
        .await
        .unwrap();
        release_claim(&pool, created.id, &claim.claim, Some("2099-02-01 09:00:00"))
            .await
            .unwrap();

        let after = super::get(&pool, created.id).await.unwrap().unwrap();
        assert_eq!(after.run_count, 0);
        assert!(after.last_run.is_none());
        let check = after.last_check.unwrap();
        assert_eq!(check.status, ScheduleCheckStatus::Passed);
        assert_eq!(check.exit_code, Some(0));
        assert_eq!(after.next_run_at.as_deref(), Some("2099-02-01T09:00:00Z"));
        // Released: a second release with the old token is refused.
        assert!(release_claim(&pool, created.id, &claim.claim, None)
            .await
            .is_err());
    }
}
