//! What one run of a schedule elsewhere holds on to across a crash, and
//! what it is fenced by.
//!
//! - Its launch's uuid follows from this machine, the schedule and the
//!   occurrence: a run retried after a crash finds the launch it queued, and
//!   two machines' schedules sharing a row id never share a key on the
//!   machine they both target. Launches queued before the machine was part
//!   of the key are still found under their old uuid.
//! - A timer run writes the machine it chose (Auto included, this machine
//!   included) before it runs; a retry of the same occurrence goes there.
//! - Each of those writes, and the queueing itself, holds only while the
//!   run's claim and the schedule's revision do and the schedule is armed:
//!   an edit, a pause or a deletion committed meanwhile wins.

use sqlx::{SqliteConnection, SqlitePool};
use uuid::Uuid;

use super::RemoteRun;
use crate::app_state::AppState;
use crate::domain::mesh::launch_queue::store;
use crate::domain::schedules::repository::{RunBy, RunClaim};
use crate::error::AppError;

/// What a run of `schedule_id` writes under: the revision it was built
/// from (no edit, pause or deletion since), and for a timer run its claim.
pub struct RunFence<'a> {
    pub schedule_id: i64,
    pub by: RunBy<'a>,
}

impl RunFence<'_> {
    /// Whether the run may still write; read in the transaction that writes.
    pub async fn holds(&self, conn: &mut SqliteConnection) -> Result<bool, AppError> {
        Ok(sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM schedules WHERE id = ?1 AND revision = ?3
                 AND (?2 IS NULL OR (claim_token = ?2 AND enabled = 1)))",
        )
        .bind(self.schedule_id)
        .bind(self.by.claim().map(|claim| &claim.token))
        .bind(self.by.revision())
        .fetch_one(conn)
        .await?)
    }
}

/// The machine an earlier attempt of this timer run chose, if any.
pub(super) async fn chosen(
    pool: &SqlitePool,
    schedule_id: i64,
    occurrence: &str,
    claim: &RunClaim,
) -> Result<Option<String>, AppError> {
    Ok(sqlx::query_scalar(
        "SELECT run_node_id FROM schedules
         WHERE id = ? AND run_occurrence = ? AND run_revision = ?",
    )
    .bind(schedule_id)
    .bind(occurrence)
    .bind(claim.revision)
    .fetch_optional(pool)
    .await?
    .flatten())
}

/// Remember the machine this timer run goes to before it runs there;
/// `false` when the fence no longer holds.
pub(super) async fn remember(
    pool: &SqlitePool,
    schedule_id: i64,
    claim: &RunClaim,
    occurrence: &str,
    node_id: &str,
) -> Result<bool, AppError> {
    let rows = sqlx::query(
        "UPDATE schedules SET run_occurrence = ?, run_revision = revision, run_node_id = ?
         WHERE id = ? AND claim_token = ? AND revision = ? AND enabled = 1",
    )
    .bind(occurrence)
    .bind(node_id)
    .bind(schedule_id)
    .bind(&claim.token)
    .bind(claim.revision)
    .execute(pool)
    .await?
    .rows_affected();
    Ok(rows == 1)
}

/// The launch of `schedule_id`'s `occurrence` queued by this machine (`me`).
pub fn launch_uuid(me: &str, schedule_id: i64, occurrence: &str) -> String {
    Uuid::new_v5(
        &Uuid::NAMESPACE_URL,
        format!("cadencr:schedule-launch:{me}:{schedule_id}:{occurrence}").as_bytes(),
    )
    .to_string()
}

/// The uuid the same launch had before the machine was part of it.
fn legacy_launch_uuid(schedule_id: i64, occurrence: &str) -> String {
    Uuid::new_v5(
        &Uuid::NAMESPACE_URL,
        format!("cadencr:schedule-launch:{schedule_id}:{occurrence}").as_bytes(),
    )
    .to_string()
}

/// The launch an earlier attempt of this run already queued, under either
/// uuid: the run is that launch, wherever it went.
pub(super) async fn queued_run(
    state: &AppState,
    me: &str,
    schedule_id: i64,
    occurrence: &str,
) -> Result<Option<RemoteRun>, AppError> {
    for uuid in [
        launch_uuid(me, schedule_id, occurrence),
        legacy_launch_uuid(schedule_id, occurrence),
    ] {
        let Some(row) = store::get(&state.read_pool, &uuid).await? else {
            continue;
        };
        if row.schedule_id == Some(schedule_id) {
            return Ok(Some(RemoteRun {
                node_id: row.target_node_id,
                queue_uuid: row.uuid,
                conversation_uuid: row.delivered_conversation_uuid,
            }));
        }
    }
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// S10: two machines' schedules with the same row id, due at the same
    /// instant, give the machine they both target two keys.
    #[test]
    fn the_key_names_the_machine_that_queued_it() {
        let a = launch_uuid("node-a", 1, "2026-12-12T09:00:00Z");
        let b = launch_uuid("node-b", 1, "2026-12-12T09:00:00Z");
        assert_ne!(a, b);
        assert_eq!(a, launch_uuid("node-a", 1, "2026-12-12T09:00:00Z"));
        assert_ne!(a, legacy_launch_uuid(1, "2026-12-12T09:00:00Z"));
    }
}
