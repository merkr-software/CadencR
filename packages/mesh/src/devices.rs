//! Devices across the mesh: a device paired with one machine gets, through
//! it, a device token on every other machine (`GET /api/mesh/device-bundle`),
//! provisioned on demand with the `devices.provision` scope. The device keeps
//! one identity (its uuid) everywhere, so revoking it anywhere revokes it on
//! every machine.
//!
//! Only the machine a device paired with hands it tokens on the others: a
//! device another machine provisioned here gets none through this one. Each
//! token then has the device's own machine as its issuer, and unpairing that
//! machine revokes every token it obtained (no chain to follow).

use axum::http::StatusCode;
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use super::client::PeerError;
use super::peers::{self, PeerRow};
use super::sync::outbound_token;
use super::view::{self, MeshNode};
use super::wire::{ProvisionRequest, ProvisionResponse, RevocationKind};
use super::{grants, revocations};
use crate::error::AppError;
use crate::remote::repo as remote_repo;
use crate::shared::bearer_token;
use crate::shared::cross_machine_id::is_canonical_uuid;
use crate::state::MeshState;
use cadencr_projects::workspace::repository;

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
    /// `MESH_PEER_UNREACHABLE`, `MESH_PEER_NOT_LINKED`, `MESH_PROVISION_REFUSED`,
    /// `MESH_DEVICE_PAIRED_ELSEWHERE`.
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
    state: &MeshState,
    caller: BundleCaller,
    refresh: Option<&str>,
) -> Result<DeviceBundle, AppError> {
    // The desktop app's shell pins each machine's certificate; a remote
    // device (a browser) trusts what its browser does.
    let pins = matches!(caller, BundleCaller::LocalDesktop);
    let (device_uuid, label, issuer) = match caller {
        BundleCaller::Device(id) => {
            let (uuid, label) = remote_repo::device_identity(&state.read_pool, id)
                .await?
                .ok_or_else(|| AppError::NotFound(format!("device {id}")))?;
            let issuer = remote_repo::provisioned_by(&state.read_pool, id).await?;
            (
                uuid,
                label.unwrap_or_else(|| "Remote device".into()),
                issuer,
            )
        }
        BundleCaller::LocalDesktop => {
            let (uuid, label) = local_device(state).await?;
            (uuid, label, None)
        }
    };
    if revocations::is_revoked(&state.read_pool, RevocationKind::Device, &device_uuid).await? {
        return Err(device_revoked());
    }
    let nodes = view::nodes(state).await?;
    let peers = peers::list(&state.read_pool).await?;
    // Named as the user knows it, when this machine still does.
    let issuer = issuer.map(|id| match peers.iter().find(|peer| peer.id == id) {
        Some(peer) => peer.name.clone(),
        None => id,
    });
    let entries = futures::future::join_all(nodes.into_iter().map(|node| {
        let peer = peers.iter().find(|peer| peer.id == node.id);
        let fresh = refresh == Some(node.id.as_str());
        let (device_uuid, label, issuer) =
            (device_uuid.as_str(), label.as_str(), issuer.as_deref());
        async move {
            let token = match (peer, issuer) {
                (Some(_), Some(issuer)) => Some(Err(paired_elsewhere(issuer))),
                (Some(peer), None) => {
                    Some(peer_token(state, peer, device_uuid, label, fresh).await)
                }
                (None, _) => None,
            };
            machine(node, token, pins)
        }
    }))
    .await;
    Ok(DeviceBundle {
        device_uuid,
        machines: entries,
    })
}

/// The addresses a client may send a token to. A browser trusts any
/// certificate the web PKI (or its user) vouches for, so it gets only the
/// URLs a machine stated itself, never a relay's: the same rule this
/// machine's own calls follow. A client that pins (`pins`) gets them all.
fn callable_urls(node: &MeshNode, pins: bool) -> Vec<String> {
    if pins || node.urls_from_self {
        node.urls.clone()
    } else {
        Vec::new()
    }
}

fn machine(
    node: MeshNode,
    token: Option<Result<String, BundleError>>,
    pins: bool,
) -> BundleMachine {
    let urls = callable_urls(&node, pins);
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
        urls,
        fingerprint: node.fingerprint,
        device_token,
        error,
    }
}

/// A device machine `issuer` provisioned here gets its tokens on other
/// machines from `issuer`: one obtained here would outlive `issuer`'s
/// unpairing.
fn paired_elsewhere(issuer: &str) -> BundleError {
    BundleError {
        code: "MESH_DEVICE_PAIRED_ELSEWHERE".into(),
        message: format!(
            "This device was paired with {issuer}: it gets its tokens on other machines there"
        ),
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
    state: &MeshState,
    peer: &PeerRow,
    device_uuid: &str,
    label: &str,
    fresh: bool,
) -> Result<String, BundleError> {
    let internal = |error: AppError| BundleError {
        code: "MESH_INTERNAL".into(),
        message: error.to_string(),
    };
    let pepper = state.pepper().map_err(internal)?;
    // One provisioning per device and machine at a time: each one replaces
    // the token there, so two crossing could leave the older one cached.
    let key = (device_uuid.to_string(), peer.id.clone());
    let lock = state.node.net().provisioning.lock_for(&key).await;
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
    if !fresh && state.node.net().last_call_failed(&peer.id) {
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
        .node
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
async fn local_device(state: &MeshState) -> Result<(String, String), AppError> {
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
    let name = state.node.info(&state.pools()).await?.name;
    Ok((uuid, format!("{name} · CadencR desktop")))
}

/// `POST /api/mesh/devices/provision` from peer `node_id`.
pub async fn provision(
    state: &MeshState,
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
    let _merging = state.node.net().merges.lock().await;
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
    let raw = bearer_token::mint_raw_token();
    let (id, replaced) = remote_repo::upsert_provisioned_device(
        &state.write_pool,
        &request.device_uuid,
        node_id,
        &label,
        &bearer_token::hash_token(pepper, &raw),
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

#[cfg(test)]
mod tests {
    use super::*;

    fn node(urls_from_self: bool) -> MeshNode {
        MeshNode {
            id: "p".into(),
            name: "Box".into(),
            os: "linux".into(),
            arch: "x86_64".into(),
            cadencr_version: "1.0.0".into(),
            headless: true,
            is_self: false,
            capabilities: None,
            urls: vec!["https://box.example.net".into()],
            fingerprint: Some("AB".into()),
            urls_from_self,
            online: true,
            last_seen_at: None,
            linked: true,
            last_error: None,
            load: None,
        }
    }

    /// A browser trusts any certificate the web PKI vouches for: a relay's
    /// address for a machine never reaches it; the pinning desktop app gets it.
    #[test]
    fn a_browser_gets_only_the_urls_a_machine_stated_itself() {
        assert_eq!(
            callable_urls(&node(true), false),
            ["https://box.example.net"]
        );
        assert!(callable_urls(&node(false), false).is_empty());
        assert_eq!(
            callable_urls(&node(false), true),
            ["https://box.example.net"]
        );
    }
}
