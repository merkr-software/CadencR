//! Unpairing a machine: the revocations it has not received yet are pushed
//! to it first, then it is revoked here and, through sync, everywhere.

use super::peers::{self, PeerRow};
use super::revocations;
use super::revoke::revoke_everywhere;
use super::sync_runner::{self, Outcome};
use super::wire::RevocationKind;
use super::MeshPools;
use crate::app_state::AppState;
use crate::domain::remote::repo as remote_repo;
use crate::error::AppError;

/// Unpair `node_id`: revoke it here and, through sync, on every machine.
///
/// Unpairing cuts the only route revocations take to that machine, so one
/// it has not received yet (a device revoked since their last sync) is
/// pushed to it first; when it cannot be reached, the unpairing is refused
/// with `409 MESH_UNPAIR_REVOCATIONS_PENDING` unless `force` (it would keep
/// accepting that device's token).
pub async fn unpair(state: &AppState, node_id: &str, force: bool) -> Result<(), AppError> {
    let pools = MeshPools::from(state);
    let self_id = state.mesh.self_id(&pools).await?;
    if node_id == self_id {
        return Err(AppError::coded(
            axum::http::StatusCode::BAD_REQUEST,
            "MESH_UNPAIR_SELF",
            "This machine cannot unpair itself",
        ));
    }
    let Some(peer) = peers::get(&pools.read, node_id).await? else {
        return Err(AppError::NotFound(format!("machine {node_id}")));
    };
    if !force {
        deliver_pending(state, &peer).await?;
    }
    revoke_everywhere(state, RevocationKind::Node, node_id).await?;
    remote_repo::record_audit(&pools.write, "mesh_unpair", None, Some(node_id)).await?;
    state.mesh.net().changed("unpaired");
    Ok(())
}

/// One delivery attempt, every address included: the unpairing answers
/// within it even when the peer takes the connection and never replies.
const DELIVERY_DEADLINE: std::time::Duration = std::time::Duration::from_secs(30);

/// Push the revocations `peer` has not received yet with one sync, or say
/// why the unpairing would leave them undelivered.
async fn deliver_pending(state: &AppState, peer: &PeerRow) -> Result<(), AppError> {
    if revocations::pending_for(&state.read_pool, &peer.id).await? == 0 {
        return Ok(());
    }
    let (outcome, error) = if !peer.linked() || peer.candidate_urls().is_empty() {
        // Not a failure to record on the peer: only its own next sync here
        // can carry them.
        let why = "this machine holds no token or address to call it";
        (Outcome::Skipped, Some(why.to_string()))
    } else {
        match tokio::time::timeout(DELIVERY_DEADLINE, sync_runner::sync_with(state, peer)).await {
            Ok(Outcome::Synced) => (Outcome::Synced, None),
            Ok(outcome) => {
                let held = peers::get(&state.read_pool, &peer.id).await?;
                (outcome, held.and_then(|peer| peer.last_error))
            }
            Err(_) => {
                let why = format!("no answer within {} s", DELIVERY_DEADLINE.as_secs());
                (Outcome::Offline, Some(why))
            }
        }
    };
    let pending = revocations::pending_for(&state.read_pool, &peer.id).await?;
    if pending == 0 {
        return Ok(());
    }
    Err(AppError::coded(
        axum::http::StatusCode::CONFLICT,
        "MESH_UNPAIR_REVOCATIONS_PENDING",
        format!(
            "{} has not received {pending} revocation(s) made since your last sync with it, \
             and could not be reached now: unpaired, it would never learn them and would keep \
             accepting what they revoke. Retry while it is online, or unpair it anyway.",
            peer.name
        ),
    )
    .with_public_details(serde_json::json!({
        "pending": pending,
        "outcome": format!("{outcome:?}"),
        "error": error,
    })))
}
