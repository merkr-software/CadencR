//! A schedule's run handed to the queue is recorded `sent` with the launch's
//! uuid (`schedules.last_queue_uuid`); when that launch settles, the run's
//! record follows: the conversation it opened, or why it failed. A later run
//! has replaced `last_queue_uuid` and is left alone.

use super::deliver::Delivery;
use super::model::{LaunchError, LaunchState};
use super::store::{LaunchRow, NOW};
use crate::app_state::AppState;
use crate::domain::schedules::models::ScheduleRanEvent;
use crate::error::AppError;
use crate::shared::discard::IgnoreClosed;

pub(super) async fn launch_settled(
    state: &AppState,
    row: &LaunchRow,
    delivery: &Delivery,
) -> Result<(), AppError> {
    let Some(schedule_id) = row.schedule_id else {
        return Ok(());
    };
    let rows = match delivery {
        Delivery::Delivered {
            conversation_uuid,
            warning,
        } => sqlx::query(
            "UPDATE schedules SET last_conversation_uuid = ?, last_error = ?
             WHERE id = ? AND last_queue_uuid = ?",
        )
        .bind(conversation_uuid)
        .bind(warning.as_ref().map(|warning| &warning.message))
        .bind(schedule_id)
        .bind(&row.uuid)
        .execute(&state.write_pool)
        .await?
        .rows_affected(),
        Delivery::Failed(error) => {
            record(state, schedule_id, &row.uuid, "failed", &error.message).await?
        }
        Delivery::Retrying(_) | Delivery::Cancelled | Delivery::NotClaimed => return Ok(()),
    };
    announce(state, schedule_id, rows);
    Ok(())
}

/// Apply a settled launch's outcome again (see `sync_schedule_run`).
pub(super) async fn resync(state: &AppState, row: &LaunchRow) -> Result<(), AppError> {
    let delivery = match row.state {
        LaunchState::Delivered => Delivery::Delivered {
            conversation_uuid: row.delivered_conversation_uuid.clone(),
            warning: row.last_error_code.clone().map(|code| LaunchError {
                code,
                message: row.last_error.clone().unwrap_or_default(),
                details: None,
            }),
        },
        LaunchState::Failed => Delivery::Failed(LaunchError {
            code: row.last_error_code.clone().unwrap_or_default(),
            message: row.last_error.clone().unwrap_or_default(),
            details: None,
        }),
        LaunchState::Cancelled => return launch_cancelled(state, row).await,
        LaunchState::Waiting | LaunchState::Delivering | LaunchState::Skipped => return Ok(()),
    };
    launch_settled(state, row, &delivery).await
}

pub(super) async fn launch_cancelled(state: &AppState, row: &LaunchRow) -> Result<(), AppError> {
    let Some(schedule_id) = row.schedule_id else {
        return Ok(());
    };
    let machine = row.target_name.as_deref().unwrap_or(&row.target_node_id);
    let reason = format!("Cancelled before it reached {machine}.");
    let rows = record(state, schedule_id, &row.uuid, "skipped", &reason).await?;
    announce(state, schedule_id, rows);
    Ok(())
}

async fn record(
    state: &AppState,
    schedule_id: i64,
    queue_uuid: &str,
    status: &str,
    error: &str,
) -> Result<u64, AppError> {
    Ok(sqlx::query(
        "UPDATE schedules SET last_status = ?, last_error = ?
         WHERE id = ? AND last_queue_uuid = ?",
    )
    .bind(status)
    .bind(error)
    .bind(schedule_id)
    .bind(queue_uuid)
    .execute(&state.write_pool)
    .await?
    .rows_affected())
}

fn announce(state: &AppState, schedule_id: i64, rows: u64) {
    if rows > 0 {
        state
            .schedule_events_tx
            .send(ScheduleRanEvent { schedule_id })
            .ignore_closed();
    }
}

/// What a schedule's edit, pause or deletion did to its launches.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct ScheduleLaunches {
    /// Not yet sent: cancelled (they were built from the schedule as it was).
    pub cancelled: Vec<String>,
    /// Failed: dismissed; their run keeps its error.
    pub dismissed: Vec<String>,
}

/// Cancel the schedule's launches not yet sent and dismiss its failed ones,
/// in the transaction that changes the schedule: no run of the schedule as
/// it was can be sent once the change is committed.
pub async fn settle_for_schedule(
    conn: &mut sqlx::SqliteConnection,
    schedule_id: i64,
) -> Result<ScheduleLaunches, AppError> {
    let cancel = format!(
        "UPDATE mesh_launch_queue SET state = 'cancelled', next_attempt_at = NULL,
            updated_at = {NOW}
         WHERE schedule_id = ? AND sent_at IS NULL AND state IN ('waiting', 'delivering')
         RETURNING uuid"
    );
    let cancelled = sqlx::query_scalar(sqlx::AssertSqlSafe(cancel))
        .bind(schedule_id)
        .fetch_all(&mut *conn)
        .await?;
    let dismiss = format!(
        "UPDATE mesh_launch_queue SET state = 'cancelled', updated_at = {NOW}
         WHERE schedule_id = ? AND state = 'failed' RETURNING uuid"
    );
    let dismissed = sqlx::query_scalar(sqlx::AssertSqlSafe(dismiss))
        .bind(schedule_id)
        .fetch_all(&mut *conn)
        .await?;
    Ok(ScheduleLaunches {
        cancelled,
        dismissed,
    })
}
