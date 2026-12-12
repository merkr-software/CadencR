//! Pausing, resuming and deleting a schedule. Each moves the schedule's
//! revision (or removes it) and, for a pause or a deletion, cancels its
//! launches not yet sent, in one transaction: a run claimed before then
//! queues nothing (`machine_target::RunFence`).

use chrono::Utc;
use sqlx::SqlitePool;

use super::archive::refuse_arming_into_archived;
use super::mutations::require_row;
use super::reads::get;
use crate::domain::mesh::launch_queue::{settle_for_schedule, ScheduleLaunches};
use crate::domain::schedules::models::Schedule;
use crate::domain::schedules::planner;
use crate::error::AppError;

/// A schedule as saved, and what its change did to its launches: announce
/// them once committed (`launch_queue::announce_schedule_launches`).
#[derive(Debug)]
pub struct Saved {
    pub schedule: Schedule,
    pub launches: ScheduleLaunches,
}

/// Whether a schedule went away, and what that did to its launches.
#[derive(Debug)]
pub struct Deleted {
    pub deleted: bool,
    pub launches: ScheduleLaunches,
}

/// Pause or resume. Pausing keeps `next_run_at` so the rule reads the same when
/// it comes back; resuming re-derives it (see [`planner::next_run_on_resume`]).
pub async fn set_enabled(pool: &SqlitePool, id: i64, enabled: bool) -> Result<Saved, AppError> {
    let current = require_row(get(pool, id).await?, id)?;
    let mut tx = pool.begin().await?;
    refuse_arming_into_archived(&mut tx, &current.target, enabled).await?;
    let next_run_at = if enabled {
        planner::next_run_on_resume(
            &current.recurrence,
            current.next_run_at.as_deref(),
            Utc::now(),
        )
    } else {
        current.next_run_at.clone()
    };
    sqlx::query(
        "UPDATE schedules SET enabled = ?, next_run_at = datetime(?),
            paused_reason = CASE WHEN ? THEN NULL ELSE paused_reason END,
            revision = revision + 1, updated_at = datetime('now')
         WHERE id = ?",
    )
    .bind(enabled)
    .bind(&next_run_at)
    .bind(enabled)
    .bind(id)
    .execute(&mut *tx)
    .await?;
    let launches = if enabled {
        ScheduleLaunches::default()
    } else {
        settle_for_schedule(&mut tx, id).await?
    };
    tx.commit().await?;
    Ok(Saved {
        schedule: require_row(get(pool, id).await?, id)?,
        launches,
    })
}

pub async fn delete(pool: &SqlitePool, id: i64) -> Result<Deleted, AppError> {
    let mut tx = pool.begin().await?;
    let launches = settle_for_schedule(&mut tx, id).await?;
    let rows = sqlx::query("DELETE FROM schedules WHERE id = ?")
        .bind(id)
        .execute(&mut *tx)
        .await?
        .rows_affected();
    tx.commit().await?;
    Ok(Deleted {
        deleted: rows > 0,
        launches,
    })
}
