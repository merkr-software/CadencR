//! Mesh endpoints for this machine's own clients: the node list and device
//! bundle (desktop and paired devices), pairing and unpairing (desktop only).

use axum::extract::{Path, Query, State};
use axum::routing::{delete, get, post};
use axum::{Extension, Json, Router};

use super::devices::{self, BundleCaller, BundleQuery, DeviceBundle};
use super::pairing::{self, MachinePairingCode, PairMachineRequest};
use super::view::{self, MeshNode};
use super::{sync_runner, unpair};
use crate::domain::mesh::state::{MeshContext, MeshState};
use crate::domain::remote::DeviceId;
use crate::domain::remote::RemoteContext;
use crate::error::AppError;

/// On both listeners: the desktop app and paired devices.
pub fn shared_router() -> Router<MeshContext> {
    Router::new()
        .route("/api/mesh/nodes", get(list_mesh_nodes))
        .route("/api/mesh/device-bundle", get(get_device_bundle))
        .merge(super::placement_routes::router())
        .merge(super::launch_queue::routes::router())
        .merge(super::launch_origin::router())
}

/// Loopback only: pairing and unpairing are this machine's owner's call.
pub fn loopback_router() -> Router<MeshContext> {
    Router::new()
        .route("/api/mesh/pairing-code", post(create_machine_pairing_code))
        .route("/api/mesh/pair", post(pair_machine))
        .route("/api/mesh/nodes/{id}", delete(unpair_machine))
        .route("/api/mesh/sync-now", post(sync_mesh_now))
}

/// This machine, then every paired machine with its online state, URLs and
/// certificate fingerprint. `app/mesh_nodes_changed` tells when to refetch.
#[utoipa::path(get, path = "/api/mesh/nodes", tag = "mesh",
    responses((status = 200, body = Vec<MeshNode>)))]
pub async fn list_mesh_nodes(
    State(state): State<MeshState>,
) -> Result<Json<Vec<MeshNode>>, AppError> {
    Ok(Json(view::nodes(&state).await?))
}

/// Every machine with a device token valid there for the caller, provisioned
/// on demand. A paired device calls it with its device token; the desktop
/// app on loopback gets tokens for its own device identity.
#[utoipa::path(get, path = "/api/mesh/device-bundle", tag = "mesh", params(BundleQuery),
    responses((status = 200, body = DeviceBundle), (status = 403, description = "Device revoked")))]
pub async fn get_device_bundle(
    State(state): State<MeshState>,
    remote: Option<Extension<RemoteContext>>,
    device: Option<Extension<DeviceId>>,
    Query(query): Query<BundleQuery>,
) -> Result<Json<DeviceBundle>, AppError> {
    let caller = match (remote, device) {
        (None, _) => BundleCaller::LocalDesktop,
        (Some(_), Some(Extension(DeviceId(id)))) => BundleCaller::Device(id),
        (Some(_), None) => return Err(super::scopes::scope_denied()),
    };
    Ok(Json(
        devices::bundle(&state, caller, query.refresh.as_deref()).await?,
    ))
}

/// A one-time code (10 min) to paste on another machine. Needs remote access.
#[utoipa::path(post, path = "/api/mesh/pairing-code", tag = "mesh",
    responses((status = 200, body = MachinePairingCode),
        (status = 409, description = "Remote access is off")))]
pub async fn create_machine_pairing_code(
    State(state): State<MeshState>,
) -> Result<Json<MachinePairingCode>, AppError> {
    Ok(Json(pairing::mint_code(&state).await?))
}

/// Pair with the machine whose code was pasted here.
#[utoipa::path(post, path = "/api/mesh/pair", tag = "mesh", request_body = PairMachineRequest,
    responses((status = 200, body = MeshNode),
        (status = 400, description = "Malformed, used or expired code"),
        (status = 502, description = "The machine cannot be reached")))]
pub async fn pair_machine(
    State(state): State<MeshState>,
    Json(request): Json<PairMachineRequest>,
) -> Result<Json<MeshNode>, AppError> {
    Ok(Json(pairing::join(&state, &request.code).await?))
}

/// `DELETE /api/mesh/nodes/{id}` query.
#[derive(Debug, serde::Deserialize, utoipa::IntoParams)]
pub struct UnpairQuery {
    /// Unpair even though the machine could not be told of revocations it
    /// has not received yet.
    pub force: Option<bool>,
}

/// Unpair a machine here and, through sync, on every machine. Revocations
/// it has not received are pushed to it first.
#[utoipa::path(delete, path = "/api/mesh/nodes/{id}", tag = "mesh",
    params(("id" = String, Path, description = "Machine id"), UnpairQuery),
    responses((status = 200, body = Vec<MeshNode>), (status = 404, description = "Unknown machine"),
        (status = 409, description = "MESH_UNPAIR_REVOCATIONS_PENDING: it could not be told of revocations it lacks; retry, or pass force=true")))]
pub async fn unpair_machine(
    State(state): State<MeshContext>,
    Path(id): Path<String>,
    Query(query): Query<UnpairQuery>,
) -> Result<Json<Vec<MeshNode>>, AppError> {
    unpair::unpair(&state, &id, query.force.unwrap_or(false)).await?;
    Ok(Json(view::nodes(&state).await?))
}

/// Sync with every reachable peer now, ignoring backoff.
#[utoipa::path(post, path = "/api/mesh/sync-now", tag = "mesh",
    responses((status = 200, body = Vec<MeshNode>)))]
pub async fn sync_mesh_now(
    State(state): State<MeshContext>,
) -> Result<Json<Vec<MeshNode>>, AppError> {
    sync_runner::run_round(&state, true).await?;
    Ok(Json(view::nodes(&state).await?))
}
