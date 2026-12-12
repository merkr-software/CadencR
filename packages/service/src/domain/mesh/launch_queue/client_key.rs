//! A launch's uuid chosen by the client that queues it (`POST /api/mesh/queue
//! {uuid}`): a request repeated after its answer was lost finds the launch
//! the first one queued instead of queuing it twice.

use axum::http::StatusCode;

use super::model::{NewLaunch, QueuedLaunch};
use super::store;
use crate::app_state::AppState;
use crate::error::AppError;
use crate::shared::cross_machine_id::{canonical_client_uuid, new_uuid};

/// The client's uuid in its canonical form, or a new one when it sent none.
pub fn launch_uuid(requested: Option<&str>) -> Result<String, AppError> {
    match requested {
        None => Ok(new_uuid()),
        Some(raw) => canonical_client_uuid(raw, "uuid"),
    }
}

/// The launch already queued under `launch.uuid`: the same requester asking
/// for the same machine and project gets it back; anything else is refused.
pub async fn existing(state: &AppState, launch: &NewLaunch) -> Result<QueuedLaunch, AppError> {
    let row = store::get(&state.read_pool, &launch.uuid)
        .await?
        .ok_or_else(|| AppError::internal("queued launch vanished"))?;
    let same = row.requested_by_kind == launch.requester.kind()
        && row.requested_by == launch.requester.id()
        && row.target_node_id == launch.target_node_id
        && row.project_id == launch.project_id;
    if !same {
        return Err(AppError::coded(
            StatusCode::CONFLICT,
            "MESH_QUEUE_UUID_TAKEN",
            "Another launch already uses this uuid.",
        ));
    }
    row.into_view()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::mesh::launch_queue::model::{EnqueueLaunchRequest, Requester};
    use crate::domain::mesh::launch_queue::test_support::{mesh, OFFLINE};

    fn request(project_id: i64, uuid: &str) -> EnqueueLaunchRequest {
        serde_json::from_value(serde_json::json!({
            "uuid": uuid,
            "target_node_id": OFFLINE,
            "project_id": project_id,
            "prompt": "fix the build",
            "branch": {"mode": "none"},
        }))
        .unwrap()
    }

    async fn queued(state: &AppState) -> i64 {
        sqlx::query_scalar("SELECT COUNT(*) FROM mesh_launch_queue")
            .fetch_one(&state.read_pool)
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn a_repeated_enqueue_answers_the_launch_already_queued() {
        let (state, project) = mesh().await;
        let uuid = "6f1c2b9e-1a2b-4c3d-8e9f-0a1b2c3d4e5f";
        let device = || Requester::Device("phone".into());
        let first = super::super::enqueue(&state, request(project, uuid), device())
            .await
            .unwrap();
        let again = super::super::enqueue(&state, request(project, uuid), device())
            .await
            .unwrap();
        assert_eq!(first.uuid, uuid);
        assert_eq!(again.uuid, uuid);
        assert_eq!(queued(&state).await, 1);

        // Someone else's request under that uuid is not handed this launch.
        let other = super::super::enqueue(
            &state,
            request(project, uuid),
            Requester::Device("tablet".into()),
        )
        .await
        .unwrap_err();
        assert_eq!(other.code(), "MESH_QUEUE_UUID_TAKEN");

        // Nor is the same requester's launch for another project.
        let dir = tempfile::tempdir().unwrap().keep();
        let second = crate::domain::projects::service::create_project(
            &state.write_pool,
            "second",
            dir.to_str().unwrap(),
        )
        .await
        .unwrap();
        sqlx::query("UPDATE projects SET origin_url = ?, origin_identity = ? WHERE id = ?")
            .bind("https://github.com/acme/other.git")
            .bind("github.com/acme/other")
            .bind(second.id)
            .execute(&state.write_pool)
            .await
            .unwrap();
        let elsewhere = super::super::enqueue(&state, request(second.id, uuid), device())
            .await
            .unwrap_err();
        assert_eq!(elsewhere.code(), "MESH_QUEUE_UUID_TAKEN");
    }

    #[test]
    fn keeps_the_clients_uuid_in_canonical_form_and_refuses_anything_else() {
        assert_eq!(
            launch_uuid(Some("6F1C2B9E-1A2B-4C3D-8E9F-0A1B2C3D4E5F")).unwrap(),
            "6f1c2b9e-1a2b-4c3d-8e9f-0a1b2c3d4e5f"
        );
        assert!(launch_uuid(Some("nope")).is_err());
        assert_eq!(launch_uuid(None).unwrap().len(), 36);
    }
}
