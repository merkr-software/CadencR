//! `/api/mesh/queue`: the launches this machine holds for other machines.
//! Loopback and paired devices (no node scope reaches it).

use axum::extract::{DefaultBodyLimit, Path, State};
use axum::http::StatusCode;
use axum::routing::{delete, get, post};
use axum::{Extension, Json, Router};

use super::model::{EnqueueLaunchRequest, LaunchState, QueuedLaunch, Requester};
use super::{notify, store};
use crate::app_state::AppState;
use crate::domain::mesh::revocations;
use crate::domain::mesh::wire::RevocationKind;
use crate::domain::mesh::MeshPools;
use crate::domain::remote::repo as remote_repo;
use crate::domain::remote::DeviceId;
use crate::domain::remote::RemoteContext;
use crate::error::AppError;

/// A first prompt may carry screenshots and files.
pub const MAX_LAUNCH_BODY_BYTES: usize = 64 * 1024 * 1024;

pub fn router() -> Router<AppState> {
    Router::new()
        .route(
            "/api/mesh/queue",
            get(list_launches)
                .post(enqueue_launch)
                .layer(DefaultBodyLimit::max(MAX_LAUNCH_BODY_BYTES)),
        )
        .route("/api/mesh/queue/{uuid}", delete(cancel_launch))
        .route("/api/mesh/queue/{uuid}/retry", post(retry_launch))
}

/// Every launch still open, and those settled within the last day, newest
/// first; a delivered one only while its machine is paired.
/// `app/mesh_queue_changed` tells when to refetch.
#[utoipa::path(get, path = "/api/mesh/queue", tag = "mesh",
    responses((status = 200, body = Vec<QueuedLaunch>)))]
pub async fn list_launches(
    State(state): State<AppState>,
) -> Result<Json<Vec<QueuedLaunch>>, AppError> {
    let rows = store::list(&state.read_pool).await?;
    Ok(Json(
        rows.into_iter()
            .map(store::LaunchRow::into_view)
            .collect::<Result<_, _>>()?,
    ))
}

/// Hold a launch until its machine can take it. Delivered at once when it
/// is reachable.
#[utoipa::path(post, path = "/api/mesh/queue", tag = "mesh", request_body = EnqueueLaunchRequest,
    responses((status = 200, body = QueuedLaunch),
        (status = 400, description = "MESH_QUEUE_TARGET_IS_SELF, an empty prompt, bad attachments"),
        (status = 404, description = "MESH_UNKNOWN_MACHINE, or no such project"),
        (status = 409, description = "PROJECT_NO_ORIGIN, PROJECT_ORIGIN_NO_ACCOUNT")))]
pub async fn enqueue_launch(
    State(state): State<AppState>,
    remote: Option<Extension<RemoteContext>>,
    device: Option<Extension<DeviceId>>,
    Json(request): Json<EnqueueLaunchRequest>,
) -> Result<Json<QueuedLaunch>, AppError> {
    let requester = requester(&state, remote.is_some(), device.map(|d| d.0 .0)).await?;
    Ok(Json(super::enqueue(&state, request, requester).await?))
}

async fn requester(
    state: &AppState,
    remote: bool,
    device: Option<i64>,
) -> Result<Requester, AppError> {
    match (remote, device) {
        (false, _) => Ok(Requester::Node(
            state.mesh.self_id(&MeshPools::from(state)).await?,
        )),
        (true, Some(id)) => {
            let (uuid, _) = remote_repo::device_identity(&state.read_pool, id)
                .await?
                .ok_or_else(|| AppError::internal(format!("device {id} has no row")))?;
            Ok(Requester::Device(uuid))
        }
        (true, None) => Err(crate::domain::mesh::scopes::scope_denied()),
    }
}

/// Cancel a launch that has not left for its machine, or that failed.
#[utoipa::path(delete, path = "/api/mesh/queue/{uuid}", tag = "mesh",
    params(("uuid" = String, Path, description = "Launch uuid")),
    responses((status = 200, body = QueuedLaunch),
        (status = 404, description = "No such launch"),
        (status = 409, description = "MESH_QUEUE_ALREADY_SENT: it may exist there already")))]
pub async fn cancel_launch(
    State(state): State<AppState>,
    Path(uuid): Path<String>,
) -> Result<Json<QueuedLaunch>, AppError> {
    let row = existing(&state, &uuid).await?;
    if !store::cancel(&state.write_pool, &uuid).await? {
        return Err(AppError::coded(
            StatusCode::CONFLICT,
            "MESH_QUEUE_ALREADY_SENT",
            format!(
                "This launch already left for {} (or settled): it may exist there. Open it \
                 there instead.",
                row.target_name.as_deref().unwrap_or(&row.target_node_id)
            ),
        ));
    }
    notify(&state, &uuid, LaunchState::Cancelled);
    super::schedule_link::launch_cancelled(&state, &row).await?;
    Ok(Json(existing(&state, &uuid).await?.into_view()?))
}

/// Put a failed launch back in line, tried at once if its machine is online.
#[utoipa::path(post, path = "/api/mesh/queue/{uuid}/retry", tag = "mesh",
    params(("uuid" = String, Path, description = "Launch uuid")),
    responses((status = 200, body = QueuedLaunch),
        (status = 404, description = "No such launch"),
        (status = 409, description = "MESH_QUEUE_NOT_FAILED, or MESH_NODE_UNPAIRED: its machine \
            was unpaired")))]
pub async fn retry_launch(
    State(state): State<AppState>,
    Path(uuid): Path<String>,
) -> Result<Json<QueuedLaunch>, AppError> {
    let row = existing(&state, &uuid).await?;
    if !store::retry(&state.write_pool, &uuid).await? {
        let node = RevocationKind::Node;
        if revocations::is_revoked(&state.read_pool, node, &row.target_node_id).await? {
            return Err(AppError::coded(
                StatusCode::CONFLICT,
                "MESH_NODE_UNPAIRED",
                format!(
                    "{} was unpaired: pair it again to retry the launch, or cancel it",
                    row.target_name.as_deref().unwrap_or(&row.target_node_id)
                ),
            ));
        }
        return Err(AppError::coded(
            StatusCode::CONFLICT,
            "MESH_QUEUE_NOT_FAILED",
            "Only a failed launch can be retried",
        ));
    }
    notify(&state, &uuid, LaunchState::Waiting);
    state.mesh.net().wake_queue();
    Ok(Json(existing(&state, &uuid).await?.into_view()?))
}

async fn existing(state: &AppState, uuid: &str) -> Result<store::LaunchRow, AppError> {
    store::get(&state.read_pool, uuid)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("queued launch {uuid}")))
}
