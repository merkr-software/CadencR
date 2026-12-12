//! Devices across the mesh: a device paired with one machine gets, through
//! it, a device token on every other machine (`GET /api/mesh/device-bundle`),
//! provisioned on demand with the `devices.provision` scope. The device keeps
//! one identity (its uuid) everywhere, so revoking it anywhere revokes it on
//! every machine.

use axum::http::StatusCode;
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use super::client::PeerError;
use super::peers::{self, PeerRow};
use super::sync::outbound_token;
use super::view::{self, MeshNode};
use super::wire::{ProvisionRequest, ProvisionResponse, RevocationKind};
use super::{grants, pepper, revocations};
use crate::app_state::AppState;
use crate::domain::remote::{repo as remote_repo, tokens};
use crate::domain::workspace::repository;
use crate::error::AppError;
use crate::shared::cross_machine_id::is_canonical_uuid;

/// Setting holding the uuid the local desktop app uses as a device on peers.
pub const LOCAL_DEVICE_SETTING: &str = "mesh_local_device_uuid";

#[derive(Debug, Serialize, ToSchema)]
pub struct DeviceBundle {
    /// The calling device's identity on every machine.
    pub device_uuid: String,
    /// This machine first, then each paired peer.
    pub machines: Vec<BundleMachine>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct BundleMachine {
    pub node_id: String,
    pub name: String,
    pub is_self: bool,
    pub online: bool,
    pub urls: Vec<String>,
    pub fingerprint: Option<String>,
    /// Send as `X-Cadencr-Token` to this machine. `None` for this machine
    /// (keep the credential used for this call) and when it could not be
    /// provisioned (`error` says why).
    pub device_token: Option<String>,
    pub error: Option<BundleError>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct BundleError {
    /// `MESH_PEER_UNREACHABLE`, `MESH_PEER_NOT_LINKED`, `MESH_PROVISION_REFUSED`.
    pub code: String,
    pub message: String,
}

#[derive(Debug, Deserialize, utoipa::IntoParams)]
pub struct BundleQuery {
    /// Provision a new token on this machine (the one held was refused).
    pub refresh: Option<String>,
}

/// Who asks for a bundle.
pub enum BundleCaller {
    /// A paired device on the remote listener (`remote_devices.id`).
    Device(i64),
    /// The desktop app on loopback.
    LocalDesktop,
}

pub async fn bundle(
    state: &AppState,
    caller: BundleCaller,
    refresh: Option<&str>,
) -> Result<DeviceBundle, AppError> {
    let (device_uuid, label) = match caller {
        BundleCaller::Device(id) => {
            let (uuid, label) = remote_repo::device_identity(&state.read_pool, id)
                .await?
                .ok_or_else(|| AppError::NotFound(format!("device {id}")))?;
            (uuid, label.unwrap_or_else(|| "Remote device".into()))
        }
        BundleCaller::LocalDesktop => local_device(state).await?,
    };
    if revocations::is_revoked(&state.read_pool, RevocationKind::Device, &device_uuid).await? {
        return Err(device_revoked());
    }
    let nodes = view::nodes(state).await?;
    let peers = peers::list(&state.read_pool).await?;
    let entries = futures::future::join_all(nodes.into_iter().map(|node| {
        let peer = peers.iter().find(|peer| peer.id == node.id);
        let fresh = refresh == Some(node.id.as_str());
        let (device_uuid, label) = (device_uuid.as_str(), label.as_str());
        async move {
            let token = match peer {
                Some(peer) => Some(peer_token(state, peer, device_uuid, label, fresh).await),
                None => None,
            };
            machine(node, token)
        }
    }))
    .await;
    Ok(DeviceBundle {
        device_uuid,
        machines: entries,
    })
}

fn machine(node: MeshNode, token: Option<Result<String, BundleError>>) -> BundleMachine {
    let (device_token, error) = match token {
        None => (None, None),
        Some(Ok(token)) => (Some(token), None),
        Some(Err(error)) => (None, Some(error)),
    };
    BundleMachine {
        node_id: node.id,
        name: node.name,
        is_self: node.is_self,
        online: node.online,
        urls: node.urls,
        fingerprint: node.fingerprint,
        device_token,
        error,
    }
}

fn device_revoked() -> AppError {
    AppError::coded(
        StatusCode::FORBIDDEN,
        "MESH_DEVICE_REVOKED",
        "This device was revoked",
    )
}

async fn peer_token(
    state: &AppState,
    peer: &PeerRow,
    device_uuid: &str,
    label: &str,
    fresh: bool,
) -> Result<String, BundleError> {
    let internal = |error: AppError| BundleError {
        code: "MESH_INTERNAL".into(),
        message: error.to_string(),
    };
    let pepper = pepper(state).map_err(internal)?;
    // One provisioning per device and machine at a time: each one replaces
    // the token there, so two crossing could leave the older one cached.
    let key = (device_uuid.to_string(), peer.id.clone());
    let lock = state.mesh.net().provisioning.lock_for(&key).await;
    let _provisioning = lock.lock().await;
    if !fresh {
        if let Some(token) = grants::get(&state.read_pool, &pepper, device_uuid, &peer.id)
            .await
            .map_err(internal)?
        {
            return Ok(token);
        }
    }
    let Some(node_token) = outbound_token(&pepper, peer).map_err(internal)? else {
        return Err(BundleError {
            code: "MESH_PEER_NOT_LINKED".into(),
            message: format!("{} has not given this machine a token yet", peer.name),
        });
    };
    if !fresh && state.mesh.net().last_call_failed(&peer.id) {
        // Do not hold the whole bundle on a machine the last sync could not
        // reach; `refresh` asks it anyway.
        return Err(BundleError {
            code: "MESH_PEER_UNREACHABLE".into(),
            message: format!("{} did not answer the last sync", peer.name),
        });
    }
    // The call replaces the token held there: a call cut short must leave no
    // grant rather than one that no longer works.
    grants::forget(&state.write_pool, device_uuid, &peer.id)
        .await
        .map_err(internal)?;
    let request = ProvisionRequest {
        device_uuid: device_uuid.to_string(),
        label: label.to_string(),
    };
    let (answer, _): (ProvisionResponse, String) = state
        .mesh
        .net()
        .http
        .post_to_peer(peer, &node_token, "/api/mesh/devices/provision", &request)
        .await
        .map_err(|error| BundleError {
            code: match error {
                PeerError::Offline(_) => "MESH_PEER_UNREACHABLE",
                _ => "MESH_PROVISION_REFUSED",
            }
            .into(),
            message: error.to_string(),
        })?;
    grants::put(
        &state.write_pool,
        &pepper,
        device_uuid,
        &peer.id,
        &answer.device_token,
    )
    .await
    .map_err(internal)?;
    Ok(answer.device_token)
}

/// The desktop app's device identity on peers, created on first use and
/// replaced when revoked (this machine's launch token is the stronger
/// credential; revoking the desktop device alone protects nothing while the
/// machine stays paired).
async fn local_device(state: &AppState) -> Result<(String, String), AppError> {
    let stored = repository::get_setting(&state.read_pool, LOCAL_DEVICE_SETTING).await?;
    let uuid = match stored {
        Some(uuid)
            if !revocations::is_revoked(&state.read_pool, RevocationKind::Device, &uuid)
                .await? =>
        {
            uuid
        }
        _ => {
            let uuid = crate::shared::cross_machine_id::new_uuid();
            repository::set_setting(&state.write_pool, LOCAL_DEVICE_SETTING, &uuid).await?;
            uuid
        }
    };
    let name = state.mesh.info(&super::MeshPools::from(state)).await?.name;
    Ok((uuid, format!("{name} · CadencR desktop")))
}

/// `POST /api/mesh/devices/provision` from peer `node_id`.
pub async fn provision(
    state: &AppState,
    node_id: &str,
    request: &ProvisionRequest,
    pepper: &[u8],
) -> Result<ProvisionResponse, AppError> {
    if !is_canonical_uuid(&request.device_uuid) {
        return Err(AppError::BadRequest("device_uuid must be a UUID".into()));
    }
    // Check and insert while no revocation is being merged: a device
    // revoked in between would otherwise get a live row, and a machine
    // unpaired after the middleware let its request in would provision one
    // its unpairing never revokes.
    let _merging = state.mesh.net().merges.lock().await;
    if revocations::is_revoked(&state.read_pool, RevocationKind::Node, node_id).await? {
        return Err(AppError::coded(
            StatusCode::FORBIDDEN,
            "MESH_NODE_REVOKED",
            "This machine was unpaired from the mesh",
        ));
    }
    if revocations::is_revoked(
        &state.read_pool,
        RevocationKind::Device,
        &request.device_uuid,
    )
    .await?
    {
        return Err(device_revoked());
    }
    let label: String = request.label.trim().chars().take(120).collect();
    let raw = tokens::mint_raw_token();
    let (id, replaced) = remote_repo::upsert_provisioned_device(
        &state.write_pool,
        &request.device_uuid,
        node_id,
        &label,
        &tokens::hash_token(pepper, &raw),
    )
    .await?;
    if replaced {
        state.remote.token_cache().evict_device(id);
    }
    remote_repo::record_audit(
        &state.write_pool,
        "mesh_device_provisioned",
        Some(id),
        Some(node_id),
    )
    .await?;
    Ok(ProvisionResponse { device_token: raw })
}
