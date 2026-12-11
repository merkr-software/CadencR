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
use super::wire::{
    IntroduceRequest, IntroduceResponse, PairAcceptRequest, PairAcceptResponse, ProvisionRequest,
    ProvisionResponse, RevocationKind, SyncPayload,
};
use super::{devices, node_tokens, pairing, peers, revocations, sync_runner, view, MeshPools};
use crate::app_state::AppState;
use crate::domain::remote::repo as remote_repo;
use crate::error::AppError;
use crate::remote::RemoteContext;
use crate::shared::cross_machine_id::is_canonical_uuid;

/// Bearer-exempt: authenticated by the code's secret.
pub const PAIR_ACCEPT_PATH: &str = "/api/mesh/pair/accept";

pub fn router() -> Router<AppState> {
    Router::new()
        .route(PAIR_ACCEPT_PATH, post(accept_pairing))
        .route("/api/mesh/sync", post(sync))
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
/// `node` a token to call this machine and hand it to the introducer.
async fn introduce(
    State(state): State<AppState>,
    Extension(ctx): Extension<RemoteContext>,
    auth: Option<Extension<NodeAuth>>,
    Json(request): Json<IntroduceRequest>,
) -> Result<Json<IntroduceResponse>, AppError> {
    let auth = require(auth, NodeScope::MeshSync)?;
    let node = &request.node;
    let self_id = state.mesh.self_id(&MeshPools::from(&state)).await?;
    if node.id == self_id
        || node.id == auth.node_id
        || !is_canonical_uuid(&node.id)
        || revocations::is_revoked(&state.read_pool, RevocationKind::Node, &node.id).await?
    {
        return Err(AppError::coded(
            StatusCode::FORBIDDEN,
            "MESH_INTRODUCTION_REFUSED",
            "This machine cannot be introduced here",
        ));
    }
    peers::merge_advert(&state.write_pool, node, false).await?;
    let token =
        node_tokens::mint(&state.write_pool, &ctx.pepper, &node.id, &MACHINE_SCOPES).await?;
    let detail = format!("{} by {}", node.id, auth.node_id);
    remote_repo::record_audit(&state.write_pool, "mesh_introduce", None, Some(&detail)).await?;
    view::refresh_origins(&state).await?;
    state.mesh.net().changed("introduced");
    Ok(Json(IntroduceResponse { token }))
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
