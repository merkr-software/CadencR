//! Schedules that start their conversation on another machine of the mesh
//! (`target.node`: a paired machine's id, or `auto`). The schedule lives on
//! the machine that created it; at fire time a run goes through the mesh
//! launch queue (`domain::mesh::launch_queue`): delivered at once when its
//! machine is online, held until it is otherwise. `auto` asks placement at
//! each run. A target that gets unpaired pauses the schedule with a visible
//! reason: it never runs here instead.

mod auto_skill;
mod fire;
mod launch_outcome;
mod run_target;

pub(super) use auto_skill::resolve as resolve_auto_skill;

use axum::http::StatusCode;
use sqlx::SqlitePool;

pub(super) use fire::{fire_elsewhere, Run};
pub(crate) use launch_outcome::launch_ended;
pub use run_target::RunFence;

use super::events::announce_changed;
use super::models::{ScheduleTarget, TargetKind};
use super::pins::trimmed;
use super::state::SchedulesState;
use crate::domain::mesh::state::MeshContext;
use crate::domain::mesh::{directory, launch_queue};
use crate::error::AppError;

/// `target.node` letting placement choose at each run.
pub const AUTO_TARGET: &str = "auto";

/// Where a run elsewhere went.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RemoteRun {
    pub node_id: String,
    pub queue_uuid: String,
    /// Set once delivered; absent while the launch waits.
    pub conversation_uuid: Option<String>,
}

fn refused(code: &'static str, message: &str) -> AppError {
    AppError::coded(StatusCode::BAD_REQUEST, code, message.to_string())
}

/// The machine to store for `target`: `None` for this machine (omitted, or
/// named by its own id), `auto`, or a paired machine's id. Only a schedule
/// that creates its conversation can run elsewhere, without a gating
/// command (it would run here) and without a profile (one of this machine's).
pub async fn normalize(
    pool: &SqlitePool,
    target: &ScheduleTarget,
    has_condition: bool,
) -> Result<Option<String>, AppError> {
    let Some(node) = trimmed(target.node.as_deref()) else {
        return Ok(None);
    };
    if target.kind != TargetKind::NewConversation {
        return Err(refused(
            "SCHEDULE_NODE_NEEDS_NEW_CONVERSATION",
            "Only a schedule that starts a new conversation can run on another machine: an \
             existing conversation stays on its own machine",
        ));
    }
    if has_condition {
        return Err(refused(
            "SCHEDULE_NODE_CONDITION",
            "A schedule gated on a command runs the command here: it cannot target another \
             machine",
        ));
    }
    if trimmed(target.profile.as_deref()).is_some() {
        return Err(refused(
            "SCHEDULE_NODE_PROFILE",
            "A profile names a profile of this machine: leave it out to run on another machine",
        ));
    }
    if node == AUTO_TARGET {
        return Ok(Some(node));
    }
    let machines = directory::known_machines(pool).await?;
    let machine = directory::find(&machines, &node)?;
    Ok((!machine.is_self).then(|| machine.id.clone()))
}

/// Note the conversation whose agent created `schedule_id` to run elsewhere.
pub async fn mark_created_by(
    pool: &SqlitePool,
    schedule_id: i64,
    feature_id: i64,
) -> Result<(), AppError> {
    sqlx::query("UPDATE schedules SET created_by_feature_id = ? WHERE id = ?")
        .bind(feature_id)
        .bind(schedule_id)
        .execute(pool)
        .await?;
    Ok(())
}

/// The launch may have settled before the run was recorded (its machine
/// came back meanwhile): bring the record up to date.
pub async fn sync_run(mesh: &MeshContext, run: &RemoteRun) -> Result<(), AppError> {
    launch_queue::sync_schedule_run(mesh, &run.queue_uuid).await
}

/// Pause the schedule with `reason` shown in its list, unless the run's
/// fence no longer holds (a user who redirected or paused it meanwhile keeps
/// their choice; a timer run whose claim was taken over writes nothing).
/// Whether it paused.
pub(super) async fn pause_with_reason(
    pool: &SqlitePool,
    fence: &RunFence<'_>,
    reason: &str,
) -> Result<bool, AppError> {
    let mut tx = pool.begin().await?;
    if !fence.holds(&mut tx).await? {
        return Ok(false);
    }
    sqlx::query(
        "UPDATE schedules SET enabled = 0, paused_reason = ?, updated_at = datetime('now')
         WHERE id = ?",
    )
    .bind(reason)
    .bind(fence.schedule_id)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(true)
}

/// Why a schedule paused for its unpaired machine, naming that machine as
/// it was known here (its record outlives the pairing; the reason is
/// stored, so the name stays once it is gone), by id only without a name.
/// Only the name is read: unpairing must not hinge on the rest of the row.
pub(super) async fn unpaired_reason(pool: &SqlitePool, node_id: &str) -> Result<String, AppError> {
    let name: Option<String> = sqlx::query_scalar("SELECT name FROM mesh_nodes WHERE id = ?")
        .bind(node_id)
        .fetch_optional(pool)
        .await?;
    let machine = name
        .as_deref()
        .filter(|name| !name.trim().is_empty())
        .unwrap_or(node_id);
    Ok(format!(
        "Paused: its machine, {machine}, was unpaired. Pick another machine, then resume it."
    ))
}

/// `node_id` was unpaired: every armed schedule targeting it pauses.
pub async fn pause_for_unpaired(state: &SchedulesState, node_id: &str) -> Result<(), AppError> {
    let paused: Vec<i64> = sqlx::query_scalar(
        "UPDATE schedules SET enabled = 0, paused_reason = ?, updated_at = datetime('now')
         WHERE target_node_id = ? AND enabled = 1 RETURNING id",
    )
    .bind(unpaired_reason(&state.read_pool, node_id).await?)
    .bind(node_id)
    .fetch_all(&state.write_pool)
    .await?;
    announce_changed(state, &paused);
    Ok(())
}

#[cfg(test)]
mod test_support {
    use crate::domain::mesh::launch_queue::test_support::populate;
    use crate::domain::schedules::state::SchedulesContext;

    /// The schedules of a machine paired with two others: `(state, project_id)`.
    pub(super) async fn mesh() -> (SchedulesContext, i64) {
        let state = SchedulesContext::quiet(crate::shared::test_query_plan::migrated_pool().await);
        let project = populate(&state.mesh).await;
        (state, project)
    }
}

#[cfg(test)]
mod tests {
    use super::test_support::mesh;
    use super::*;
    use crate::domain::mesh::launch_queue::test_support::ONLINE;

    use crate::domain::schedules::repository::test_support::daily_new_conversation;

    fn on(node: &str) -> ScheduleTarget {
        let mut target = daily_new_conversation(1, "09:00").target;
        target.node = Some(node.into());
        target
    }

    async fn code_of(pool: &SqlitePool, target: &ScheduleTarget, gated: bool) -> &'static str {
        normalize(pool, target, gated).await.unwrap_err().code()
    }

    #[tokio::test]
    async fn a_target_is_this_machine_auto_or_a_paired_machine() {
        let (state, _) = mesh().await;
        let me = state.mesh.node.self_id(&state.mesh.pools()).await.unwrap();
        let pool = &state.read_pool;
        assert_eq!(normalize(pool, &on(" "), false).await.unwrap(), None);
        assert_eq!(normalize(pool, &on(&me), false).await.unwrap(), None);
        assert_eq!(
            normalize(pool, &on("auto"), false)
                .await
                .unwrap()
                .as_deref(),
            Some("auto")
        );
        assert_eq!(
            normalize(pool, &on(ONLINE), false)
                .await
                .unwrap()
                .as_deref(),
            Some(ONLINE)
        );
        assert_eq!(
            code_of(&state.read_pool, &on("nope"), false).await,
            "MESH_UNKNOWN_MACHINE"
        );
    }

    #[tokio::test]
    async fn only_a_plain_new_conversation_can_run_elsewhere() {
        let (state, _) = mesh().await;
        let mut existing = on(ONLINE);
        existing.kind = TargetKind::Conversation;
        assert_eq!(
            code_of(&state.read_pool, &existing, false).await,
            "SCHEDULE_NODE_NEEDS_NEW_CONVERSATION"
        );
        assert_eq!(
            code_of(&state.read_pool, &on(ONLINE), true).await,
            "SCHEDULE_NODE_CONDITION"
        );
        let mut profiled = on("auto");
        profiled.profile = Some("work".into());
        assert_eq!(
            code_of(&state.read_pool, &profiled, false).await,
            "SCHEDULE_NODE_PROFILE"
        );
    }
}
