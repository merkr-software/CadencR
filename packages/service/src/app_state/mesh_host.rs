//! What the rest of the service does for the mesh, which knows neither the
//! schedules nor the routes served to other devices.

use std::path::Path;
use std::sync::Arc;

use async_trait::async_trait;

use crate::app_state::AppState;
use crate::domain::mesh::host::{LaunchOutcome, MeshHost, ScheduledLaunch};
use crate::domain::mesh::state::MeshContext;
use crate::domain::schedules::machine_target;
use crate::error::AppError;
use crate::shared::security::RemoteContext;

impl AppState {
    /// The mesh, with this service around it.
    pub fn mesh_context(&self) -> MeshContext {
        MeshContext::new(self.mesh.clone(), Arc::new(self.clone()))
    }
}

#[async_trait]
impl MeshHost for AppState {
    fn remote_router(&self, renderer_dir: &Path, context: RemoteContext) -> axum::Router {
        crate::api::build_remote_router(self.clone(), renderer_dir, context)
    }

    async fn scheduled_launch_ended(
        &self,
        launch: ScheduledLaunch<'_>,
        outcome: LaunchOutcome,
    ) -> Result<(), AppError> {
        machine_target::launch_ended(&self.schedules, launch, outcome).await
    }

    async fn pause_schedules_on(&self, node_id: &str) -> Result<(), AppError> {
        machine_target::pause_for_unpaired(&self.schedules, node_id).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::mesh::launch_queue::deliver::deliver_through;
    use crate::domain::mesh::launch_queue::model::{Delivery, LaunchState};
    use crate::domain::mesh::launch_queue::outcome::check_through;
    use crate::domain::mesh::launch_queue::test_support::{
        launch, populate, queued, FakePeer, Next, OFFLINE, ONLINE,
    };
    use crate::domain::mesh::launch_queue::{announce_schedule_launches, store};
    use crate::domain::schedules::models::ScheduleLastRun;
    use crate::domain::schedules::repository::test_support::{daily_new_conversation, schedule_on};
    use crate::domain::schedules::repository::{self, get, insert};
    use crate::domain::schedules::service::run_now;

    /// The service of a machine paired with two others: `(state, project_id)`.
    async fn mesh() -> (AppState, i64) {
        let state = AppState::with_pool(crate::shared::test_query_plan::migrated_pool().await);
        let project = populate(&state.mesh).await;
        (state, project)
    }

    /// The schedule's last run, as its list shows it.
    async fn last_run(state: &AppState, id: i64) -> ScheduleLastRun {
        let schedule = get(&state.read_pool, id).await.unwrap().unwrap();
        schedule.last_run.unwrap()
    }

    /// Run schedule `id` by hand: the launch it queued for its machine.
    async fn run_by_hand(state: &AppState, id: i64) -> String {
        assert!(run_now(&state.schedules_context(), id).await.unwrap().ran);
        let run = last_run(state, id).await;
        assert_eq!(run.status, "sent");
        run.queue_uuid.unwrap()
    }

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
        assert!(last_run(&state, schedule.id).await.error.is_none());

        peer.outcomes
            .lock()
            .unwrap()
            .insert(item.uuid.clone(), Some("the agent could not start".into()));
        let pending = store::outcome_pending(&state.read_pool).await.unwrap();
        check_through(&state.mesh_context(), &item.uuid, &pending[0].2, &peer)
            .await
            .unwrap();
        let error = last_run(&state, schedule.id).await.error.unwrap();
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
        let schedules = state.schedules.events_tx.subscribe();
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

    /// S7: the edit cancels the run queued before it in its own commit, and the
    /// schedule's last run says so.
    #[tokio::test]
    async fn editing_a_schedule_cancels_its_run_not_yet_sent() {
        let (state, project) = mesh().await;
        let schedule = schedule_on(&state.write_pool, project, OFFLINE).await;
        let launch = run_by_hand(&state, schedule.id).await;
        let mut edit = daily_new_conversation(project, "10:00");
        edit.target.node = Some(OFFLINE.into());
        let saved = repository::update(&state.write_pool, schedule.id, edit)
            .await
            .unwrap();
        assert_eq!(saved.launches.cancelled, vec![launch.clone()]);
        let queue = store::list(&state.read_pool).await.unwrap();
        assert_eq!(queue.len(), 1);
        assert_eq!(
            (&queue[0].uuid, queue[0].state, queue[0].schedule_id),
            (&launch, LaunchState::Cancelled, Some(schedule.id))
        );

        announce_schedule_launches(&state.mesh_context(), &saved.launches)
            .await
            .unwrap();
        let last = last_run(&state, schedule.id).await;
        assert_eq!(last.status, "skipped");
        let reason = last.error.unwrap();
        assert!(
            reason.starts_with("Cancelled before it reached"),
            "{reason}"
        );
    }

    #[tokio::test]
    async fn editing_a_schedule_dismisses_a_failed_run_but_keeps_its_error() {
        let (state, project) = mesh().await;
        let schedule = schedule_on(&state.write_pool, project, OFFLINE).await;
        let peer = FakePeer::new(vec![]);
        let launch = run_by_hand(&state, schedule.id).await;
        *peer.project_error.lock().unwrap() = Some(AppError::coded(
            axum::http::StatusCode::BAD_GATEWAY,
            "MESH_PEER_CLONE_FAILED",
            "no access",
        ));
        deliver_through(&state.mesh_context(), &launch, &peer)
            .await
            .unwrap();
        let error = last_run(&state, schedule.id).await.error;
        assert!(
            error.as_deref().is_some_and(|e| e.contains("no access")),
            "{error:?}"
        );

        let saved = repository::set_enabled(&state.write_pool, schedule.id, false)
            .await
            .unwrap();
        assert_eq!(saved.launches.dismissed, vec![launch]);
        announce_schedule_launches(&state.mesh_context(), &saved.launches)
            .await
            .unwrap();
        let queue = store::list(&state.read_pool).await.unwrap();
        assert_eq!(queue[0].state, LaunchState::Cancelled);
        assert_eq!(last_run(&state, schedule.id).await.error, error);
    }

    #[tokio::test]
    async fn a_queued_run_records_the_conversation_once_delivered() {
        let (state, project) = mesh().await;
        let schedule = schedule_on(&state.write_pool, project, OFFLINE).await;
        let peer = FakePeer::new(vec![]);
        let launch = run_by_hand(&state, schedule.id).await;
        let last = get(&state.read_pool, schedule.id).await.unwrap().unwrap();
        assert_eq!(last.target.node.as_deref(), Some(OFFLINE));
        deliver_through(&state.mesh_context(), &launch, &peer)
            .await
            .unwrap();
        let last = last_run(&state, schedule.id).await;
        assert_eq!(last.node_id.as_deref(), Some(OFFLINE));
        assert_eq!(last.queue_uuid.as_deref(), Some(launch.as_str()));
        assert!(last.conversation_uuid.is_some());
    }
}
