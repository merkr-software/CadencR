//! The background poll loop that fires due schedules.
//!
//! One loop for every schedule, not a timer per rule. Creating, editing,
//! pausing or deleting a schedule is just a write to `schedules` — the next
//! tick picks the change up, so there is no in-memory timer set to drift out of
//! sync with the database. Custom actions are scheduled here too (a
//! `custom_action` target), not on timers of their own.

use crate::shared::discard::IgnoreClosed;
use std::time::Duration;

use chrono::Utc;
use tracing::{info, warn};

use super::fire::{self, FireOutcome};
use super::machine_target;
use super::models::{Schedule, ScheduleRanEvent, TargetKind};
use super::planner::{self, DueAction};
use super::repository::{self, ClaimedSchedule, RunBy, RunClaim, RunOutcome};
use super::state::{SchedulesContext, SchedulesState};
use crate::error::AppError;

/// Scheduling is human-grained (minute precision at best), so a 10s tick keeps
/// worst-case lateness imperceptible while staying cheap — the scan is a single
/// indexed query.
const POLL_INTERVAL: Duration = Duration::from_secs(10);

/// Ceiling on how many schedules one tick will fire. Rolling a rule forward
/// always lands strictly in the future, so this can only be reached by a large
/// genuine backlog; capping it keeps one tick from monopolising the runtime and
/// leaves the rest for the next one, ten seconds later.
const MAX_RUNS_PER_TICK: usize = 25;

pub fn spawn(state: SchedulesContext) {
    info!("starting schedule dispatcher");
    tokio::spawn(async move {
        pause_schedules_of_archived_conversations(&state).await;
        let mut ticker = tokio::time::interval(POLL_INTERVAL);
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            ticker.tick().await;
            if let Err(error) = tick(&state).await {
                warn!(error = %error, "schedule scan failed");
            }
        }
    });
}

/// Archiving pauses a conversation's schedules, but conversations archived
/// before it did may still have armed ones. Pausing them before the first
/// tick keeps them from firing into a conversation nobody is looking at. A
/// failure is logged and the loop starts anyway: these schedules have always
/// fired, and holding back every other schedule would be worse.
async fn pause_schedules_of_archived_conversations(state: &SchedulesState) {
    match repository::pause_for_archived_features(&state.write_pool).await {
        Ok(paused) if !paused.is_empty() => {
            info!(
                count = paused.len(),
                "paused the schedules of archived conversations"
            );
            super::service::announce_changed(state, &paused);
        }
        Ok(_) => {}
        Err(error) => warn!(
            error = %error,
            "could not pause the schedules of archived conversations"
        ),
    }
}

async fn tick(state: &SchedulesContext) -> Result<(), AppError> {
    for _ in 0..MAX_RUNS_PER_TICK {
        let Some(claimed) = repository::claim_due(&state.write_pool).await? else {
            return Ok(());
        };
        if claimed.schedule.condition.is_some()
            || claimed.schedule.target.kind == TargetKind::CustomAction
            // A clone on another machine can take minutes too.
            || claimed.schedule.target.node.is_some()
        {
            // A condition command or a custom action can run for minutes;
            // evaluated inline it would hold every other schedule behind it.
            // The claim already keeps the row exclusive, so it can finish on
            // its own task.
            let state = state.clone();
            tokio::spawn(async move { run_claimed(&state, claimed).await });
        } else {
            run_claimed(state, claimed).await;
        }
    }
    Ok(())
}

/// Dispatch one claimed schedule and record what happened.
///
/// Every path ends by releasing the claim, including failure: a rule that can
/// never succeed must still roll forward, or it would re-fire on every tick
/// forever.
async fn run_claimed(state: &SchedulesContext, claimed: ClaimedSchedule) {
    let ClaimedSchedule { schedule, claim } = claimed;
    let now = Utc::now();
    let scheduled_for = schedule
        .next_run_at
        .as_deref()
        .and_then(planner::parse_instant);
    let next_run_at = planner::next_run_after_run(&schedule.recurrence, scheduled_for, now);
    let occurrence = schedule
        .next_run_at
        .clone()
        .unwrap_or_else(|| now.to_rfc3339());

    let recorded = match planner::due_action(scheduled_for, now) {
        DueAction::Skip => {
            info!(
                schedule_id = schedule.id,
                scheduled_for = schedule.next_run_at.as_deref().unwrap_or("?"),
                "skipping a schedule that came due while Cadencr was closed"
            );
            let outcome = skipped(next_run_at);
            repository::finish_run(&state.write_pool, schedule.id, &claim, outcome).await
        }
        DueAction::Run => {
            let outcome = fire::fire(state, &schedule, &occurrence, RunBy::Timer(&claim)).await;
            record(state, &schedule, &claim, outcome, next_run_at).await
        }
    };

    if let Err(error) = recorded {
        warn!(error = %error, schedule_id = schedule.id, "failed to record schedule run");
        return;
    }
    // Announced only after the row is durable, so a client refetching on this
    // cue can't read back the pre-run state. Every outcome is broadcast, not
    // just `sent`: a failed, skipped or held run still advanced the rule.
    state
        .events_tx
        .send(ScheduleRanEvent {
            schedule_id: schedule.id,
        })
        .ignore_closed();
}

async fn record(
    state: &SchedulesContext,
    schedule: &Schedule,
    claim: &RunClaim,
    outcome: FireOutcome,
    next_run_at: Option<String>,
) -> Result<(), AppError> {
    let outcome = match outcome {
        // Paused mid-check: keep the claimed instant, as pausing does, so a
        // one-off still has its time when it is resumed.
        FireOutcome::Paused => {
            return repository::release_claim(
                &state.write_pool,
                schedule.id,
                claim,
                schedule.next_run_at.as_deref(),
            )
            .await;
        }
        // The schedule's own change owns it now, `next_run_at` included.
        FireOutcome::Superseded => {
            return repository::drop_claim(&state.write_pool, schedule.id, &claim.token).await;
        }
        FireOutcome::Passed | FireOutcome::Busy => {
            return repository::release_claim(
                &state.write_pool,
                schedule.id,
                claim,
                next_run_at.as_deref(),
            )
            .await;
        }
        FireOutcome::Delivered { feature_id } => RunOutcome {
            status: "sent",
            error: None,
            feature_id: Some(feature_id),
            next_run_at,
            elsewhere: None,
        },
        FireOutcome::Failed { error } => RunOutcome {
            status: "failed",
            error: Some(error),
            feature_id: None,
            next_run_at,
            elsewhere: None,
        },
        FireOutcome::Elsewhere(run) => RunOutcome {
            status: "sent",
            error: None,
            feature_id: None,
            next_run_at,
            elsewhere: Some(run),
        },
    };
    let elsewhere = outcome.elsewhere.clone();
    repository::finish_run(&state.write_pool, schedule.id, claim, outcome).await?;
    match &elsewhere {
        Some(run) => machine_target::sync_run(&state.mesh, run).await,
        None => Ok(()),
    }
}

fn skipped(next_run_at: Option<String>) -> RunOutcome {
    RunOutcome {
        status: "skipped",
        error: Some(
            "Cadencr was not running when this was due, and it was too old to send late.".into(),
        ),
        feature_id: None,
        next_run_at,
        elsewhere: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::schedules::repository::test_support::once_into_conversation;
    use crate::domain::schedules::repository::{get, insert};
    use cadencr_conversations::test_support::fixture;

    // A one-off paused mid-check (its conversation was archived) must keep its
    // instant: releasing it with the rolled-forward slot — `None` for a
    // one-off — would mark it completed and lose the message for good.
    #[tokio::test]
    async fn a_one_off_paused_mid_check_keeps_its_instant() {
        let (pool, _, feature_id) = fixture().await;
        let body = once_into_conversation(feature_id, "2099-01-01T09:00:00Z");
        let schedule = insert(&pool, body).await.unwrap();
        sqlx::query("UPDATE schedules SET claim_token = 'token', enabled = 0 WHERE id = ?")
            .bind(schedule.id)
            .execute(&pool)
            .await
            .unwrap();
        let state = SchedulesContext::quiet(pool.clone());

        let claim = RunClaim {
            token: "token".into(),
            revision: 0,
        };
        record(&state, &schedule, &claim, FireOutcome::Paused, None)
            .await
            .unwrap();

        let after = get(&pool, schedule.id).await.unwrap().unwrap();
        assert_eq!(after.next_run_at.as_deref(), Some("2099-01-01T09:00:00Z"));
        assert!(after.last_run.is_none());
        let token: Option<String> =
            sqlx::query_scalar("SELECT claim_token FROM schedules WHERE id = ?")
                .bind(schedule.id)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(token, None);
    }
}
