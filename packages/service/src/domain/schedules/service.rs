use crate::shared::discard::IgnoreClosed;
use chrono::Utc;

use super::fire::{self, FireOutcome};
use super::machine_target;
use super::models::{ScheduleRanEvent, ScheduleRunResult};
use super::repository::{self, RunBy};
use crate::app_state::AppState;
use crate::error::AppError;

/// Run a schedule on demand.
///
/// A manual run is a preview: it delivers the prompt exactly as the scheduler
/// would — evaluating the condition first, if there is one — but leaves
/// `next_run_at` alone so testing a daily message at 3pm doesn't move
/// tomorrow's 9am run. The failure is reported in the response *and* recorded
/// on the row, so it shows up in the list like any other run.
pub async fn run_now(state: &AppState, id: i64) -> Result<ScheduleRunResult, AppError> {
    let not_found = || AppError::NotFound(format!("schedule {id} not found"));
    // Read first: an edit committed after it fences out the run built from
    // the schedule read below.
    let revision = repository::revision(&state.read_pool, id)
        .await?
        .ok_or_else(not_found)?;
    let schedule = repository::get(&state.read_pool, id)
        .await?
        .ok_or_else(not_found)?;

    // Distinct per invocation: a manual run is a genuinely new message, not a
    // redelivery of the occurrence the timer owns.
    let occurrence = format!("manual:{}", Utc::now().to_rfc3339());
    let result = match fire::fire(state, &schedule, &occurrence, RunBy::Manual { revision }).await {
        FireOutcome::Delivered { feature_id } => {
            // Logged, not propagated: the prompt has already been delivered, so
            // failing the request would invite a retry that sends the user's
            // conversation a second real message. Losing the history row is the
            // lesser of the two, and the run itself still succeeded.
            let recorded = repository::record_manual_run(
                &state.write_pool,
                id,
                "sent",
                None,
                Some(feature_id),
            )
            .await;
            let recorded = match recorded {
                Ok(()) => machine_target::record_run_machine(&state.write_pool, id, None).await,
                Err(error) => Err(error),
            };
            if let Err(error) = recorded {
                tracing::warn!(
                    error = %error,
                    schedule_id = id,
                    "a manual run was delivered but its history row could not be written"
                );
            }
            ScheduleRunResult {
                ran: true,
                condition_passed: false,
                feature_id: Some(feature_id),
                error: None,
            }
        }
        FireOutcome::Failed { error } => {
            repository::record_manual_run(&state.write_pool, id, "failed", Some(&error), None)
                .await?;
            machine_target::record_run_machine(&state.write_pool, id, None).await?;
            ScheduleRunResult {
                ran: false,
                condition_passed: false,
                feature_id: None,
                error: Some(error),
            }
        }
        FireOutcome::Elsewhere(run) => {
            repository::record_manual_run(&state.write_pool, id, "sent", None, None).await?;
            machine_target::record_run_machine(&state.write_pool, id, Some(&run)).await?;
            machine_target::sync_run(state, &run).await?;
            ScheduleRunResult {
                ran: true,
                condition_passed: false,
                feature_id: None,
                error: None,
            }
        }
        // Its machine was unpaired: the schedule paused, say why.
        FireOutcome::Paused => {
            let paused = repository::get(&state.read_pool, id).await?;
            ScheduleRunResult {
                ran: false,
                condition_passed: false,
                feature_id: None,
                error: paused.and_then(|schedule| schedule.paused_reason),
            }
        }
        // Edited, paused or deleted while it ran: nothing was queued.
        FireOutcome::Superseded => ScheduleRunResult {
            ran: false,
            condition_passed: false,
            feature_id: None,
            error: Some("The schedule changed while it ran: nothing was sent.".into()),
        },
        // Not a run: nothing reached the agent. (A manual run never skips for
        // a busy agent, so `Busy` doesn't occur here.)
        outcome @ (FireOutcome::Passed | FireOutcome::Busy) => ScheduleRunResult {
            ran: false,
            condition_passed: matches!(outcome, FireOutcome::Passed),
            feature_id: None,
            error: None,
        },
    };

    // A manual run leaves `next_run_at` alone but still writes a history row,
    // so the caller's own refetch isn't enough — every other client (and every
    // other device) is now showing a stale last-run badge.
    state
        .schedule_events_tx
        .send(ScheduleRanEvent { schedule_id: id })
        .ignore_closed();
    Ok(result)
}

/// Cue every open Schedules page and composer banner to refetch: without it, a
/// change made elsewhere (an agent, an archive, another device) stays invisible
/// until the user reloads. Send it once the change is committed, so a refetch
/// can't read back the old rows.
pub fn announce_changed(state: &AppState, schedule_ids: &[i64]) {
    for schedule_id in schedule_ids {
        state
            .schedule_events_tx
            .send(ScheduleRanEvent {
                schedule_id: *schedule_id,
            })
            .ignore_closed();
    }
}
