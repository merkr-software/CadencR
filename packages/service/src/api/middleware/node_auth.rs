//! Node-token authentication on the remote listener, and the mesh gate.
//!
//! A request carrying `X-Cadencr-Node-Token` is a peer machine: it reaches
//! only the routes whose scope its token holds (`mesh::scopes`), never the
//! device API. While the mesh gate is closed (a restart, before peers'
//! revocations are in), only the sync exchange itself passes: nothing that
//! issues a credential (an introduction) runs before revocations are in.

use axum::extract::Request;
use axum::http::StatusCode;
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};

use super::response::unauthorized;
use crate::app_state::AppState;
use crate::domain::mesh::remote_routes::SYNC_PATH;
use crate::domain::mesh::scopes::{required_scope, scope_denied};
use crate::domain::mesh::wire::RevocationKind;
use crate::domain::mesh::{node_tokens, revocations};
use crate::error::AppError;
use crate::remote::RemoteContext;

pub(super) async fn authenticate_node(
    state: &AppState,
    ctx: &RemoteContext,
    token: &str,
    mut request: Request,
    next: Next,
) -> Response {
    let auth = match node_tokens::verify(&state.read_pool, &ctx.pepper, token).await {
        Ok(Some(auth)) => auth,
        Ok(None) => return unauthorized(),
        Err(error) => return error.into_response(),
    };
    // An unpaired machine is refused even if revoking its tokens failed.
    match revocations::is_revoked(&state.read_pool, RevocationKind::Node, &auth.node_id).await {
        Ok(false) => {}
        Ok(true) => return unauthorized(),
        Err(error) => return error.into_response(),
    }
    let Some(scope) = required_scope(request.method(), request.uri().path()) else {
        return scope_denied().into_response();
    };
    if !auth.allows(scope) {
        return scope_denied().into_response();
    }
    if !state.mesh.net().gate.is_open() && !is_sync_exchange(&request) {
        return gate_closed();
    }
    request.extensions_mut().insert(auth);
    next.run(request).await
}

fn is_sync_exchange(request: &Request) -> bool {
    request.method() == axum::http::Method::POST && request.uri().path() == SYNC_PATH
}

/// The mesh gate is closed: this machine is still learning its peers'
/// revocations after a restart.
pub(super) fn gate_closed() -> Response {
    AppError::coded(
        StatusCode::SERVICE_UNAVAILABLE,
        "MESH_GATE_CLOSED",
        "This machine is syncing with its peers; retry in a few seconds",
    )
    .into_response()
}
