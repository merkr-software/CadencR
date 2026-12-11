//! Pairing two machines with a one-time code.
//!
//! B (the code's machine) must run its remote listener; A (the joining
//! machine) need not: A calls B, pinning the fingerprint the code carries,
//! hands B a node token to call A, and gets one to call B. Both then hold the
//! other in `mesh_nodes`; the first sync follows at once.

use axum::http::StatusCode;
use serde::{Deserialize, Serialize};
use serde_json::json;
use utoipa::ToSchema;

use super::client::{PeerError, PeerTarget};
use super::code::MachineCode;
use super::scopes::MACHINE_SCOPES;
use super::sync::store_outbound_token;
use super::view::{self, MeshNode};
use super::wire::{PairAcceptRequest, PairAcceptResponse};
use super::{node_tokens, peers, pepper, revocations, MeshPools};
use crate::app_state::AppState;
use crate::domain::remote::repo as remote_repo;
use crate::error::AppError;
use crate::shared::cross_machine_id::is_canonical_uuid;

/// `POST /api/mesh/pairing-code`.
#[derive(Debug, Serialize, ToSchema)]
pub struct MachinePairingCode {
    /// Paste it on the other machine (`POST /api/mesh/pair`).
    pub code: String,
    pub expires_in_secs: u64,
    pub node_id: String,
    pub name: String,
    pub urls: Vec<String>,
    pub fingerprint: String,
}

/// `POST /api/mesh/pair`.
#[derive(Debug, Deserialize, ToSchema)]
pub struct PairMachineRequest {
    pub code: String,
}

/// Mint a machine pairing code for this machine (replacing a previous one).
pub async fn mint_code(state: &AppState) -> Result<MachinePairingCode, AppError> {
    if state.remote.status().await.is_none() {
        return Err(AppError::coded(
            StatusCode::CONFLICT,
            "MESH_PAIRING_REMOTE_DISABLED",
            "Turn remote access on: the other machine connects to this one",
        ));
    }
    let me = view::self_advert(state).await?;
    let fingerprint = me.fingerprint.clone().unwrap_or_default();
    let minted = state.mesh.net().machine_codes.mint();
    let code = MachineCode::new(&me.id, &me.name, me.urls.clone(), &fingerprint, minted.code);
    Ok(MachinePairingCode {
        code: code.encode(),
        expires_in_secs: minted.expires_in_secs,
        node_id: me.id,
        name: me.name,
        urls: me.urls,
        fingerprint,
    })
}

/// A: join the machine whose code the user pasted. Returns that machine.
pub async fn join(state: &AppState, code: &str) -> Result<MeshNode, AppError> {
    let code = MachineCode::decode(code)?;
    let pools = MeshPools::from(state);
    let self_id = state.mesh.self_id(&pools).await?;
    if code.node_id == self_id {
        return Err(pair_self());
    }
    let pepper = pepper(state)?;
    // Nothing is retired before the peer confirms: if the answer is lost
    // after the peer linked this machine, the token it used still works.
    let token_for_peer =
        node_tokens::mint_pending(&pools.write, &pepper, &code.node_id, &MACHINE_SCOPES).await?;
    let request = PairAcceptRequest {
        secret: code.secret.clone(),
        node: view::self_advert(state).await?,
        token: token_for_peer.clone(),
    };
    let target = PeerTarget {
        urls: &code.urls,
        fingerprint: &code.fingerprint,
        token: None,
    };
    let answer = state
        .mesh
        .net()
        .http
        .post::<_, PairAcceptResponse>(&target, "/api/mesh/pair/accept", &request)
        .await;
    // A refusal withdraws the token minted for the peer; with no answer the
    // peer may have linked this machine anyway, so the token stays.
    let (failure, withdraw) = match answer {
        Ok((answer, used)) if answer.node.id == code.node_id => {
            link(state, &self_id, &answer.node, &answer.token).await?;
            node_tokens::trim(&pools.write, &code.node_id).await?;
            peers::record_call(&pools.write, &code.node_id, Ok(&used)).await?;
            remote_repo::record_audit(&pools.write, "mesh_pair", None, Some(&code.node_id)).await?;
            state.mesh.net().wake_sync();
            return paired_node(state, &code.node_id).await;
        }
        Ok(_) => (
            AppError::coded(
                StatusCode::BAD_GATEWAY,
                "MESH_PAIR_IDENTITY_MISMATCH",
                "The machine that answered is not the one in the code",
            ),
            true,
        ),
        Err(error) => {
            let withdraw = matches!(error, PeerError::Rejected { .. });
            (join_error(&code, error), withdraw)
        }
    };
    if withdraw {
        node_tokens::revoke_raw(&pools.write, &pepper, &token_for_peer).await?;
    }
    let detail = format!("{}: {failure}", code.node_id);
    remote_repo::record_audit(&pools.write, "mesh_pair_failed", None, Some(&detail)).await?;
    Err(failure)
}

async fn paired_node(state: &AppState, node_id: &str) -> Result<MeshNode, AppError> {
    view::nodes(state)
        .await?
        .into_iter()
        .find(|node| node.id == node_id)
        .ok_or_else(|| AppError::internal("the paired machine is missing from the list"))
}

fn pair_self() -> AppError {
    AppError::coded(
        StatusCode::BAD_REQUEST,
        "MESH_PAIR_SELF",
        "This code belongs to this machine: paste it on the other one",
    )
}

fn join_error(code: &MachineCode, error: PeerError) -> AppError {
    match error {
        PeerError::Offline(detail) => AppError::coded(
            StatusCode::BAD_GATEWAY,
            "MESH_PAIR_UNREACHABLE",
            format!("Cannot reach {} at {}", code.name, code.urls.join(", ")),
        )
        .with_public_details(json!({ "detail": detail })),
        PeerError::Rejected {
            code: Some(ref rejected),
            ..
        } if rejected == "MESH_PAIRING_CODE_INVALID" => AppError::coded(
            StatusCode::BAD_REQUEST,
            "MESH_PAIRING_CODE_INVALID",
            "The pairing code was already used or has expired: create a new one",
        ),
        other => AppError::coded(
            StatusCode::BAD_GATEWAY,
            "MESH_PAIR_FAILED",
            format!("{} refused the pairing: {other}", code.name),
        ),
    }
}

/// B: `POST /api/mesh/pair/accept`, authenticated by the code's secret.
pub async fn accept(
    state: &AppState,
    request: &PairAcceptRequest,
) -> Result<PairAcceptResponse, AppError> {
    let pools = MeshPools::from(state);
    if !state.mesh.net().machine_codes.consume(&request.secret) {
        remote_repo::record_audit(&pools.write, "mesh_pair_rejected", None, None).await?;
        return Err(AppError::coded(
            StatusCode::BAD_REQUEST,
            "MESH_PAIRING_CODE_INVALID",
            "Invalid or expired pairing code",
        ));
    }
    let self_id = state.mesh.self_id(&pools).await?;
    if !is_canonical_uuid(&request.node.id) {
        return Err(AppError::coded(
            StatusCode::BAD_REQUEST,
            "MESH_PAIR_INVALID_MACHINE",
            "The joining machine sent an invalid machine id",
        ));
    }
    if request.node.id == self_id {
        return Err(pair_self());
    }
    link(state, &self_id, &request.node, &request.token).await?;
    let token = node_tokens::mint(
        &pools.write,
        &pepper(state)?,
        &request.node.id,
        &MACHINE_SCOPES,
    )
    .await?;
    remote_repo::record_audit(&pools.write, "mesh_pair", None, Some(&request.node.id)).await?;
    state.mesh.net().wake_sync();
    Ok(PairAcceptResponse {
        node: view::self_advert(state).await?,
        token,
    })
}

/// Record a freshly paired machine: lift an older unpairing, store its
/// description and the token to call it.
async fn link(
    state: &AppState,
    self_id: &str,
    node: &super::wire::NodeAdvert,
    token: &str,
) -> Result<(), AppError> {
    let _merging = state.mesh.net().merges.lock().await;
    revocations::lift_node(&state.write_pool, &node.id, self_id).await?;
    peers::merge_advert(&state.write_pool, node, true).await?;
    peers::touch_seen(&state.write_pool, &node.id).await?;
    peers::mark_paired(&state.write_pool, &node.id).await?;
    store_outbound_token(state, &node.id, token).await?;
    view::refresh_origins(state).await?;
    state.mesh.net().changed("paired");
    Ok(())
}
