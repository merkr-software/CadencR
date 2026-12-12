//! Enforcing revocations on this machine, whoever made them, and the two a
//! user makes here: a device, a machine (unpairing).
//!
//! A revocation is enforced before it is stored: if enforcing fails, nothing
//! records it as done, so the next sync (or the user's retry) enforces it
//! again. At startup, [`reconcile`] enforces every stored one again before
//! the gate opens, which covers a crash in between. Merging, enforcing,
//! lifting (pairing) and provisioning hold `MeshNet::merges`, so none acts
//! on a revocation state another is changing.

use chrono::Utc;

use super::peers::PeerRow;
use super::revocations::{self, is_effective};
use super::sync_runner::{self, Outcome};
use super::wire::{RevocationKind, RevocationRecord};
use super::{grants, node_tokens, peers, view, MeshPools};
use crate::app_state::AppState;
use crate::domain::remote::{repo as remote_repo, revocation::revoke_device};
use crate::error::AppError;

/// Make `record` hold here: a device loses every token it has on this
/// machine (and its open sockets); an unpaired machine loses its node
/// tokens and those it obtained for others by introducing them, this
/// machine's token to call it, its pinned key, and the devices it
/// provisioned here.
/// Idempotent.
async fn enforce(state: &AppState, record: &RevocationRecord) -> Result<(), AppError> {
    if !is_effective(&record.revoked_at, record.lifted_at.as_deref()) {
        return Ok(());
    }
    match record.kind {
        RevocationKind::Device => {
            for id in remote_repo::active_ids_by_uuid(&state.read_pool, &record.subject).await? {
                revoke_device(state, id).await?;
            }
            grants::delete_device(&state.write_pool, &record.subject).await?;
        }
        RevocationKind::Node => {
            node_tokens::revoke_for_node(&state.write_pool, &record.subject).await?;
            node_tokens::revoke_introduced_by(&state.write_pool, &record.subject).await?;
            peers::set_outbound_token(&state.write_pool, &record.subject, None).await?;
            super::identity_keys::forget(&state.write_pool, &record.subject).await?;
            grants::delete_node(&state.write_pool, &record.subject).await?;
            for id in
                remote_repo::active_ids_provisioned_by(&state.read_pool, &record.subject).await?
            {
                revoke_device(state, id).await?;
            }
            state.mesh.net().forget(&record.subject);
            super::launch_queue::on_node_unpaired(state, &record.subject).await?;
        }
    }
    Ok(())
}

async fn audit(state: &AppState, record: &RevocationRecord) -> Result<(), AppError> {
    let kind = match record.kind {
        RevocationKind::Device => "device",
        RevocationKind::Node => "machine",
    };
    let detail = format!(
        "{kind} {} (revoked on {})",
        record.subject, record.origin_node_id
    );
    remote_repo::record_audit(&state.write_pool, "mesh_revocation", None, Some(&detail)).await
}

/// Merge the revocations `sender` sent and enforce the new ones. Runs
/// before anything else a sync carries, with [`super::runtime::MeshNet::merges`]
/// held by the caller. Returns whether anything changed.
pub async fn merge_and_apply(
    state: &AppState,
    sender: &str,
    records: &[RevocationRecord],
) -> Result<bool, AppError> {
    let mut held = revocations::stored(&state.read_pool).await?;
    let changes = revocations::plan(&mut held, records, sender, Utc::now())?;
    let new: Vec<&RevocationRecord> = changes
        .iter()
        .filter(|change| change.newly_effective)
        .map(|change| &change.record)
        .collect();
    for record in &new {
        enforce(state, record).await?;
    }
    let merged: Vec<RevocationRecord> = changes.iter().map(|c| c.record.clone()).collect();
    revocations::store(&state.write_pool, &merged).await?;
    for record in new {
        audit(state, record).await?;
    }
    if !changes.is_empty() {
        view::refresh_origins(state).await?;
    }
    Ok(!changes.is_empty())
}

/// Enforce every stored revocation again (startup, before the gate opens).
pub async fn reconcile(state: &AppState) -> Result<(), AppError> {
    let _merging = state.mesh.net().merges.lock().await;
    for record in revocations::list(&state.read_pool).await? {
        enforce(state, &record).await?;
    }
    Ok(())
}

/// Revoke `subject` here, now, for every machine.
async fn revoke_everywhere(
    state: &AppState,
    kind: RevocationKind,
    subject: &str,
) -> Result<(), AppError> {
    let pools = MeshPools::from(state);
    let self_id = state.mesh.self_id(&pools).await?;
    let _merging = state.mesh.net().merges.lock().await;
    let record = revocations::revocation_here(&pools.read, kind, subject, &self_id).await?;
    enforce(state, &record).await?;
    revocations::store(&pools.write, std::slice::from_ref(&record)).await?;
    audit(state, &record).await?;
    view::refresh_origins(state).await?;
    state.mesh.net().wake_sync();
    Ok(())
}

/// `DELETE /api/remote/devices/{id}`: revoke the device on every machine.
/// The row here is revoked first, by the existing path (cache, sockets,
/// audit), so nothing the mesh does can delay it. `false` when there is no
/// such device or it is already revoked everywhere; a retry after a partial
/// failure finishes the job.
pub async fn revoke_device_everywhere(state: &AppState, id: i64) -> Result<bool, AppError> {
    let Some((uuid, _)) = remote_repo::device_identity(&state.read_pool, id).await? else {
        return Ok(false);
    };
    let revoked_here = revoke_device(state, id).await?;
    if !revoked_here
        && revocations::is_revoked(&state.read_pool, RevocationKind::Device, &uuid).await?
    {
        return Ok(false);
    }
    revoke_everywhere(state, RevocationKind::Device, &uuid).await?;
    Ok(true)
}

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
