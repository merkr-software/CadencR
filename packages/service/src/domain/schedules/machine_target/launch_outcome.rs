//! How the launch of a run elsewhere ended, on the schedule's last run. The
//! run was recorded `sent` with its launch's uuid (`last_queue_uuid`); a
//! later run has replaced it and is left alone.

use crate::app_state::AppState;
use crate::domain::mesh::host::{LaunchOutcome, ScheduledLaunch};
use crate::domain::schedules::events::announce_changed;
use crate::error::AppError;

pub async fn launch_ended(
    state: &AppState,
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
    state: &AppState,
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

#[cfg(test)]
mod tests {
    use crate::domain::mesh::launch_queue::deliver::deliver_through;
    use crate::domain::mesh::launch_queue::model::{Delivery, LaunchState};
    use crate::domain::mesh::launch_queue::outcome::check_through;
    use crate::domain::mesh::launch_queue::store;
    use crate::domain::mesh::launch_queue::test_support::{launch, queued, FakePeer, Next, ONLINE};
    use crate::domain::schedules::machine_target::test_support::mesh;
    use crate::domain::schedules::repository::test_support::daily_new_conversation;
    use crate::domain::schedules::repository::{get, insert};

    /// S21: a scheduled run whose first prompt fails after its delivery
    /// was recorded shows the failure on the schedule's last run.
    #[tokio::test]
    async fn a_late_prompt_failure_reaches_the_schedule_last_run() {
        let (state, project) = mesh().await;
        let schedule = insert(&state.write_pool, daily_new_conversation(project, "09:00"))
            .await
            .unwrap();
        let mut item = launch(ONLINE, project);
        item.schedule_id = Some(schedule.id);
        queued(&state.mesh, &item).await;
        sqlx::query(
            "UPDATE schedules SET last_status = 'sent', last_run_at = datetime('now'),
                last_queue_uuid = ?, last_node_id = ? WHERE id = ?",
        )
        .bind(&item.uuid)
        .bind(ONLINE)
        .bind(schedule.id)
        .execute(&state.write_pool)
        .await
        .unwrap();
        let peer = FakePeer::new(vec![Next::Pending]);
        deliver_through(&state.mesh_context(), &item.uuid, &peer)
            .await
            .unwrap();
        let ran = get(&state.read_pool, schedule.id).await.unwrap().unwrap();
        assert!(ran.last_run.unwrap().error.is_none());

        peer.outcomes
            .lock()
            .unwrap()
            .insert(item.uuid.clone(), Some("the agent could not start".into()));
        let pending = store::outcome_pending(&state.read_pool).await.unwrap();
        check_through(&state.mesh_context(), &item.uuid, &pending[0].2, &peer)
            .await
            .unwrap();
        let ran = get(&state.read_pool, schedule.id).await.unwrap().unwrap();
        let error = ran.last_run.unwrap().error.unwrap();
        assert!(error.contains("the agent could not start"), "{error}");
    }

    /// A failed schedule update cannot take back the delivery or publish it twice.
    #[tokio::test]
    async fn a_schedule_write_failure_follows_the_queue_notification() {
        let (state, project) = mesh().await;
        let schedule = insert(&state.write_pool, daily_new_conversation(project, "09:00"))
            .await
            .unwrap();
        let mut item = launch(ONLINE, project);
        item.schedule_id = Some(schedule.id);
        queued(&state.mesh, &item).await;
        sqlx::query("UPDATE schedules SET last_queue_uuid = ? WHERE id = ?")
            .bind(&item.uuid)
            .bind(schedule.id)
            .execute(&state.write_pool)
            .await
            .unwrap();
        sqlx::query(
            "CREATE TRIGGER reject_schedule BEFORE UPDATE OF last_conversation_uuid ON schedules
             BEGIN SELECT RAISE(FAIL, 'reject schedule'); END",
        )
        .execute(&state.write_pool)
        .await
        .unwrap();
        let peer = FakePeer::new(vec![]);
        let mut events = state.mesh.node.net().subscribe_queue();
        let schedules = state.schedule_events_tx.subscribe();
        let error = deliver_through(&state.mesh_context(), &item.uuid, &peer)
            .await
            .unwrap_err();
        assert!(error.to_string().contains("reject schedule"), "{error}");
        let stored = store::get(&state.read_pool, &item.uuid)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(
            (stored.state, stored.attempts, stored.sent_at.is_some()),
            (LaunchState::Delivered, 1, true)
        );
        assert_eq!(
            deliver_through(&state.mesh_context(), &item.uuid, &peer)
                .await
                .unwrap(),
            Delivery::NotClaimed
        );
        assert_eq!(events.try_recv().unwrap().state, LaunchState::Delivering);
        assert_eq!(events.try_recv().unwrap().state, LaunchState::Delivered);
        assert!(events.is_empty());
        assert!(schedules.is_empty());
        assert_eq!(peer.requests.lock().unwrap().len(), 1);
    }
}
