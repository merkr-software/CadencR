//! Enforcing revocations on this machine, whoever made them, and the two a
//! user makes here: a device, a machine (unpairing, which [`super::unpair`]
//! starts).
//!
//! A revocation is enforced before it is stored: if enforcing fails, nothing
//! records it as done, so the next sync (or the user's retry) enforces it
//! again. At startup, [`reconcile`] enforces every stored one again before
//! the gate opens, which covers a crash in between. Merging, enforcing,
//! lifting (pairing) and provisioning hold `MeshNet::merges`, so none acts
//! on a revocation state another is changing.

use chrono::Utc;

use super::revocations::{self, is_effective};
use super::wire::{RevocationKind, RevocationRecord};
use super::{grants, node_tokens, peers, view};
use crate::domain::mesh::state::{MeshContext, MeshState};
use crate::domain::remote::{repo as remote_repo, revocation::revoke_device};
use crate::error::AppError;

/// Make `record` hold here: a device loses every token it has on this
/// machine (and its open sockets); an unpaired machine loses its node
/// tokens and those it obtained for others by introducing them, this
/// machine's token to call it, its pinned key, and the devices it
/// provisioned here.
/// Idempotent.
async fn enforce(state: &MeshContext, record: &RevocationRecord) -> Result<(), AppError> {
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
            state.node.net().forget(&record.subject);
            super::launch_queue::on_node_unpaired(state, &record.subject).await?;
        }
    }
    Ok(())
}

/// What follows from `record` once it is stored, since it reads it back:
/// the queue's list leaves out what was delivered to an unpaired machine.
async fn stored(state: &MeshContext, record: &RevocationRecord) -> Result<(), AppError> {
    match record.kind {
        RevocationKind::Node => {
            super::launch_queue::on_unpairing_stored(state, &record.subject).await
        }
        RevocationKind::Device => Ok(()),
    }
}

async fn audit(state: &MeshState, record: &RevocationRecord) -> Result<(), AppError> {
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
    state: &MeshContext,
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
        stored(state, record).await?;
        audit(state, record).await?;
    }
    if !changes.is_empty() {
        view::refresh_origins(state).await?;
    }
    Ok(!changes.is_empty())
}

/// Enforce every stored revocation again (startup, before the gate opens).
pub async fn reconcile(state: &MeshContext) -> Result<(), AppError> {
    let _merging = state.node.net().merges.lock().await;
    for record in revocations::list(&state.read_pool).await? {
        enforce(state, &record).await?;
    }
    Ok(())
}

/// Revoke `subject` here, now, for every machine.
pub(super) async fn revoke_everywhere(
    state: &MeshContext,
    kind: RevocationKind,
    subject: &str,
) -> Result<(), AppError> {
    let self_id = state.node.self_id(&state.pools()).await?;
    let _merging = state.node.net().merges.lock().await;
    revoke_held(state, kind, subject, &self_id).await
}

/// What [`unpair_everywhere`] did.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Unpairing {
    Done,
    /// Nothing changed: the machine has not received this many revocations.
    Pending(i64),
}

/// Unpair `node_id` here, now, for every machine, unless revocations it has
/// not received are pending and `force` is off. Checked under the lock every
/// revocation made here takes, so none made after the caller's last check
/// slips through: once unpaired, the machine would never learn it.
pub(super) async fn unpair_everywhere(
    state: &MeshContext,
    node_id: &str,
    force: bool,
) -> Result<Unpairing, AppError> {
    let self_id = state.node.self_id(&state.pools()).await?;
    let _merging = state.node.net().merges.lock().await;
    if !force {
        let pending = revocations::pending_for(&state.read_pool, node_id).await?;
        if pending > 0 {
            return Ok(Unpairing::Pending(pending));
        }
    }
    revoke_held(state, RevocationKind::Node, node_id, &self_id).await?;
    Ok(Unpairing::Done)
}

/// Record and enforce a revocation made here; the caller holds `merges`.
async fn revoke_held(
    state: &MeshContext,
    kind: RevocationKind,
    subject: &str,
    self_id: &str,
) -> Result<(), AppError> {
    let pools = state.pools();
    let record = revocations::revocation_here(&pools.read, kind, subject, self_id).await?;
    enforce(state, &record).await?;
    revocations::store(&pools.write, std::slice::from_ref(&record)).await?;
    stored(state, &record).await?;
    audit(state, &record).await?;
    view::refresh_origins(state).await?;
    state.node.net().wake_sync();
    Ok(())
}

/// `DELETE /api/remote/devices/{id}`: revoke the device on every machine.
/// The row here is revoked first, by the existing path (cache, sockets,
/// audit), so nothing the mesh does can delay it. `false` when there is no
/// such device or it is already revoked everywhere; a retry after a partial
/// failure finishes the job.
pub async fn revoke_device_everywhere(state: &MeshContext, id: i64) -> Result<bool, AppError> {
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
