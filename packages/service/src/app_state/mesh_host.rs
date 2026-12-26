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
    use crate::domain::schedules::fire::{fire, FireOutcome};
    use crate::domain::schedules::machine_target::{sync_run, RemoteRun};
    use crate::domain::schedules::models::Schedule;
    use crate::domain::schedules::repository::test_support::daily_new_conversation;
    use crate::domain::schedules::repository::{self, get, insert, RunBy};

    /// The service of a machine paired with two others: `(state, project_id)`.
    async fn mesh() -> (AppState, i64) {
        let state = AppState::with_pool(crate::shared::test_query_plan::migrated_pool().await);
        let project = populate(&state.mesh).await;
        (state, project)
    }

    async fn schedule_on(state: &AppState, project: i64, node: &str) -> Schedule {
        let mut body = daily_new_conversation(project, "09:00");
        body.target.node = Some(node.into());
        body.target.provider = Some("claude_code".into());
        insert(&state.write_pool, body).await.unwrap()
    }

    /// Run `schedule` by hand, which queues it for its machine.
    async fn run_elsewhere(state: &AppState, schedule: &Schedule) -> RemoteRun {
        let revision = repository::revision(&state.read_pool, schedule.id)
            .await
            .unwrap()
            .unwrap();
        let by = RunBy::Manual { revision };
        match fire(&state.schedules_context(), schedule, "occ-1", by).await {
            FireOutcome::Elsewhere(run) => run,
            _ => panic!("expected a run elsewhere"),
        }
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

    #[tokio::test]
    async fn editing_a_schedule_dismisses_a_failed_run_but_keeps_its_error() {
        let (state, project) = mesh().await;
        let schedule = schedule_on(&state, project, OFFLINE).await;
        let peer = FakePeer::new(vec![]);
        let run = run_elsewhere(&state, &schedule).await;
        repository::record_manual_run(
            &state.write_pool,
            schedule.id,
            "sent",
            None,
            None,
            Some(&run),
        )
        .await
        .unwrap();
        *peer.project_error.lock().unwrap() = Some(AppError::coded(
            axum::http::StatusCode::BAD_GATEWAY,
            "MESH_PEER_CLONE_FAILED",
            "no access",
        ));
        deliver_through(&state.mesh_context(), &run.queue_uuid, &peer)
            .await
            .unwrap();
        let failed = get(&state.read_pool, schedule.id).await.unwrap().unwrap();
        let error = failed.last_run.unwrap().error;
        assert!(
            error.as_deref().is_some_and(|e| e.contains("no access")),
            "{error:?}"
        );

        let saved = repository::set_enabled(&state.write_pool, schedule.id, false)
            .await
            .unwrap();
        assert_eq!(saved.launches.dismissed, vec![run.queue_uuid.clone()]);
        announce_schedule_launches(&state.mesh_context(), &saved.launches)
            .await
            .unwrap();
        let queue = store::list(&state.read_pool).await.unwrap();
        assert_eq!(queue[0].state, LaunchState::Cancelled);
        let last = get(&state.read_pool, schedule.id).await.unwrap().unwrap();
        assert_eq!(last.last_run.unwrap().error, error);
    }

    #[tokio::test]
    async fn a_queued_run_records_the_conversation_once_delivered() {
        let (state, project) = mesh().await;
        let schedule = schedule_on(&state, project, OFFLINE).await;
        let peer = FakePeer::new(vec![]);
        let run = run_elsewhere(&state, &schedule).await;
        repository::record_manual_run(
            &state.write_pool,
            schedule.id,
            "sent",
            None,
            None,
            Some(&run),
        )
        .await
        .unwrap();
        sync_run(&state.mesh_context(), &run).await.unwrap();
        let last = get(&state.read_pool, schedule.id).await.unwrap().unwrap();
        assert_eq!(last.target.node.as_deref(), Some(OFFLINE));
        deliver_through(&state.mesh_context(), &run.queue_uuid, &peer)
            .await
            .unwrap();
        let last = get(&state.read_pool, schedule.id)
            .await
            .unwrap()
            .unwrap()
            .last_run
            .unwrap();
        assert_eq!(last.node_id.as_deref(), Some(OFFLINE));
        assert_eq!(last.queue_uuid.as_deref(), Some(run.queue_uuid.as_str()));
        assert!(last.conversation_uuid.is_some());
    }
}
