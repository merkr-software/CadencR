//! A schedule's run handed to the queue is recorded `sent` with the launch's
//! uuid; when that launch settles, the run's record follows: the
//! conversation it opened, or why it failed (`MeshHost::scheduled_launch_ended`).

use super::model::{Delivery, LaunchError, LaunchState};
use super::store::{LaunchRow, NOW};
use crate::domain::mesh::host::{LaunchOutcome, ScheduledLaunch};
use crate::domain::mesh::state::MeshContext;
use crate::error::AppError;

pub(super) async fn launch_settled(
    state: &MeshContext,
    row: &LaunchRow,
    delivery: &Delivery,
) -> Result<(), AppError> {
    let outcome = match delivery {
        Delivery::Delivered {
            conversation_uuid,
            warning,
        } => LaunchOutcome::Delivered {
            conversation_uuid: conversation_uuid.clone(),
            warning: warning.as_ref().map(|warning| warning.message.clone()),
        },
        Delivery::Failed(error) => LaunchOutcome::Failed {
            error: error.message.clone(),
        },
        Delivery::Retrying(_) | Delivery::Cancelled | Delivery::NotClaimed => return Ok(()),
    };
    report(state, row, outcome).await
}

/// Tell the schedule `row` runs for, if any, how it ended.
async fn report(
    state: &MeshContext,
    row: &LaunchRow,
    outcome: LaunchOutcome,
) -> Result<(), AppError> {
    let Some(schedule_id) = row.schedule_id else {
        return Ok(());
    };
    let launch = ScheduledLaunch {
        schedule_id,
        launch_uuid: &row.uuid,
    };
    state.host.scheduled_launch_ended(launch, outcome).await
}

/// Apply a settled launch's outcome again (see `sync_schedule_run`).
pub(super) async fn resync(state: &MeshContext, row: &LaunchRow) -> Result<(), AppError> {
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

pub(super) async fn launch_cancelled(state: &MeshContext, row: &LaunchRow) -> Result<(), AppError> {
    let machine = row.target_name.as_deref().unwrap_or(&row.target_node_id);
    let reason = format!("Cancelled before it reached {machine}.");
    report(state, row, LaunchOutcome::Cancelled { reason }).await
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
