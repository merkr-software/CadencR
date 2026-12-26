//! How the launch of a run elsewhere ended, on the schedule's last run. The
//! run was recorded `sent` with its launch's uuid (`last_queue_uuid`); a
//! later run has replaced it and is left alone.

use crate::domain::mesh::host::{LaunchOutcome, ScheduledLaunch};
use crate::domain::schedules::events::announce_changed;
use crate::domain::schedules::state::SchedulesState;
use crate::error::AppError;

pub async fn launch_ended(
    state: &SchedulesState,
    launch: ScheduledLaunch<'_>,
    outcome: LaunchOutcome,
) -> Result<(), AppError> {
    let recorded = match outcome {
        LaunchOutcome::Delivered {
            conversation_uuid,
            warning,
        } => sqlx::query(
            "UPDATE schedules SET last_conversation_uuid = ?, last_error = ?
             WHERE id = ? AND last_queue_uuid = ?",
        )
        .bind(conversation_uuid)
        .bind(warning)
        .bind(launch.schedule_id)
        .bind(launch.launch_uuid)
        .execute(&state.write_pool)
        .await?
        .rows_affected(),
        LaunchOutcome::Failed { error } => not_run(state, launch, "failed", &error).await?,
        LaunchOutcome::Cancelled { reason } => not_run(state, launch, "skipped", &reason).await?,
    };
    if recorded > 0 {
        announce_changed(state, &[launch.schedule_id]);
    }
    Ok(())
}

async fn not_run(
    state: &SchedulesState,
    launch: ScheduledLaunch<'_>,
    status: &str,
    reason: &str,
) -> Result<u64, AppError> {
    Ok(sqlx::query(
        "UPDATE schedules SET last_status = ?, last_error = ?
         WHERE id = ? AND last_queue_uuid = ?",
    )
    .bind(status)
    .bind(reason)
    .bind(launch.schedule_id)
    .bind(launch.launch_uuid)
    .execute(&state.write_pool)
    .await?
    .rows_affected())
}
