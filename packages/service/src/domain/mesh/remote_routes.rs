//! Machine-to-machine endpoints, mounted on the remote listener only.
//! `pair/accept` authenticates with the pairing code's secret; the others
//! with a node token (`X-Cadencr-Node-Token`) carrying the route's scope,
//! checked by the remote auth middleware (`scopes::required_scope`).

use axum::extract::State;
use axum::http::StatusCode;
use axum::routing::post;
use axum::{Extension, Json, Router};

use super::node_tokens::NodeAuth;
use super::scopes::scope_denied;
use super::scopes::{NodeScope, MACHINE_SCOPES};
use super::sync::introduction_context;
use super::wire::{
    IntroduceRequest, IntroduceResponse, PairAcceptRequest, PairAcceptResponse, ProvisionRequest,
    ProvisionResponse, RevocationKind, SyncPayload,
};
use super::{
    devices, identity_keys, machine_key, node_tokens, pairing, peers, revocations, sync_runner,
    view, MeshPools,
};
use crate::app_state::AppState;
use crate::domain::remote::repo as remote_repo;
use crate::error::AppError;
use crate::remote::RemoteContext;
use crate::shared::cross_machine_id::is_canonical_uuid;

/// Bearer-exempt: authenticated by the code's secret.
pub const PAIR_ACCEPT_PATH: &str = "/api/mesh/pair/accept";
/// The one node route the startup gate lets through.
pub const SYNC_PATH: &str = "/api/mesh/sync";

pub fn router() -> Router<AppState> {
    Router::new()
        .route(PAIR_ACCEPT_PATH, post(accept_pairing))
        .route(SYNC_PATH, post(sync))
        .route("/api/mesh/introduce", post(introduce))
        .route("/api/mesh/devices/provision", post(provision))
        .merge(super::session_routes::router())
}

pub(super) fn require(
    auth: Option<Extension<NodeAuth>>,
    scope: NodeScope,
) -> Result<NodeAuth, AppError> {
    match auth {
        Some(Extension(auth)) if auth.allows(scope) => Ok(auth),
        _ => Err(scope_denied()),
    }
}

async fn accept_pairing(
    State(state): State<AppState>,
    Json(request): Json<PairAcceptRequest>,
) -> Result<Json<PairAcceptResponse>, AppError> {
    Ok(Json(pairing::accept(&state, &request).await?))
}

async fn sync(
    State(state): State<AppState>,
    auth: Option<Extension<NodeAuth>>,
    Json(payload): Json<SyncPayload>,
) -> Result<Json<SyncPayload>, AppError> {
    let auth = require(auth, NodeScope::MeshSync)?;
    Ok(Json(
        sync_runner::answer_sync(&state, &auth.node_id, &payload).await?,
    ))
}

/// A peer introduces `node` (which it can reach, or which reaches it): mint
/// `node` a token to call this machine and hand it to the introducer, sealed
/// to `node`'s machine key so the introducer can neither read nor use it.
/// It is minted only for a machine this one cannot link with by itself, for
/// the key pinned to that machine when one is, and it is revoked with the
/// introducer's unpairing (the introducer vouched for that machine).
async fn introduce(
    State(state): State<AppState>,
    Extension(ctx): Extension<RemoteContext>,
    auth: Option<Extension<NodeAuth>>,
    Json(request): Json<IntroduceRequest>,
) -> Result<Json<IntroduceResponse>, AppError> {
    let auth = require(auth, NodeScope::MeshSync)?;
    let node = &request.node;
    let self_id = state.mesh.self_id(&MeshPools::from(&state)).await?;
    // Checked and minted while no revocation is being merged: an introducer
    // unpaired after the middleware let it in gets nothing.
    let _merging = state.mesh.net().merges.lock().await;
    if node.id == self_id
        || node.id == auth.node_id
        || !is_canonical_uuid(&node.id)
        || revocations::is_revoked(&state.read_pool, RevocationKind::Node, &node.id).await?
        || revocations::is_revoked(&state.read_pool, RevocationKind::Node, &auth.node_id).await?
    {
        return Err(AppError::coded(
            StatusCode::FORBIDDEN,
            "MESH_INTRODUCTION_REFUSED",
            "This machine cannot be introduced here",
        ));
    }
    let Some(key) = node.key.as_deref() else {
        return Err(AppError::coded(
            StatusCode::CONFLICT,
            INTRODUCTION_KEY_REQUIRED,
            "The introduced machine has no machine key: a CadencR that predates them is linked \
             by pairing it directly",
        ));
    };
    let via = format!("introduction by {}", auth.node_id);
    identity_keys::check(&state, &node.id, Some(key), &via).await?;
    if can_link_itself(&state, &node.id).await? {
        return Err(AppError::coded(
            StatusCode::CONFLICT,
            INTRODUCTION_NOT_NEEDED,
            "This machine reaches it and gives it a token itself",
        ));
    }
    peers::merge_advert_checked(&state, node, false).await?;
    // Sealed to the key this machine holds for it: a relay names the key of
    // a machine this one has a link of its own with only after that machine
    // stated it itself (`identity_keys::learn`).
    if identity_keys::held(&state.write_pool, &node.id)
        .await?
        .as_deref()
        != Some(key)
    {
        return Err(AppError::coded(
            StatusCode::CONFLICT,
            INTRODUCTION_KEY_REQUIRED,
            "This machine has not learned that machine's key from it yet",
        ));
    }
    let context = introduction_context(&self_id, &node.id);
    let token = node_tokens::mint_introduced(
        &state.write_pool,
        &ctx.pepper,
        &node.id,
        &MACHINE_SCOPES,
        &auth.node_id,
    )
    .await?;
    let sealed_token = machine_key::seal_to(key, &context, &token)?;
    let detail = format!("{} by {}", node.id, auth.node_id);
    remote_repo::record_audit(&state.write_pool, "mesh_introduce", None, Some(&detail)).await?;
    view::refresh_origins(&state).await?;
    state.mesh.net().changed("introduced");
    Ok(Json(IntroduceResponse {
        token: None,
        sealed_token: Some(sealed_token),
    }))
}

/// Answer to an introduction from a CadencR that predates machine keys (or
/// of a machine without one): nothing is minted on the introducer's word.
pub const INTRODUCTION_KEY_REQUIRED: &str = "MESH_INTRODUCTION_KEY_REQUIRED";

/// Answer to an introduction this machine does not need: it calls the
/// machine itself and will hand it a token on its next sync, so no third
/// machine ever holds a token in that machine's name.
pub const INTRODUCTION_NOT_NEEDED: &str = "MESH_INTRODUCTION_NOT_NEEDED";

/// This machine holds a token to call `node` and its last call worked.
async fn can_link_itself(state: &AppState, node: &str) -> Result<bool, AppError> {
    Ok(peers::get(&state.read_pool, node)
        .await?
        .is_some_and(|peer| {
            peer.linked() && peer.last_error.is_none() && !state.mesh.net().last_call_failed(node)
        }))
}

async fn provision(
    State(state): State<AppState>,
    Extension(ctx): Extension<RemoteContext>,
    auth: Option<Extension<NodeAuth>>,
    Json(request): Json<ProvisionRequest>,
) -> Result<Json<ProvisionResponse>, AppError> {
    let auth = require(auth, NodeScope::DevicesProvision)?;
    Ok(Json(
        devices::provision(&state, &auth.node_id, &request, &ctx.pepper).await?,
    ))
}
