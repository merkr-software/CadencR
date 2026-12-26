//! The sync loop: every [`SYNC_INTERVAL`], and at once when woken (pairing,
//! a revocation, `sync-now`), this machine syncs with each peer it can call.
//! An unreachable peer backs off (30 s doubling to 5 min). A peer that
//! cannot be called (no token or no address) is still kept current by its
//! own calls here.

use std::collections::HashSet;
use std::time::{Duration, Instant};

use super::client::PeerError;
use super::peers::{self, PeerRow};
use super::pepper;
use super::sync::{apply_payload, build_payload, introductions_for, outbound_token};
use super::wire::SyncPayload;
use super::{identity_keys, project_pins, revocations, revoke, view};
use crate::domain::mesh::state::{MeshContext, MeshState};
use crate::error::AppError;

pub const SYNC_INTERVAL: Duration = Duration::from_secs(30);

/// How one peer's sync ended, for the gate and the backoff.
#[derive(Debug, Clone, PartialEq)]
pub enum Outcome {
    Synced,
    /// Nothing answered: nothing to learn from it now.
    Offline,
    /// It answered, but its state could not be applied.
    Failed,
    /// One side refused the other's machine key: no later round changes
    /// that until it is unpaired and paired again, so it holds no gate.
    KeyRefused,
    /// Not attempted (backoff, no token, no address).
    Skipped,
}

/// Close the gate and start the loop. Called once at service startup,
/// before the remote listener is restored.
pub fn spawn(state: &MeshContext) {
    state.node.net().gate.close_for_startup();
    let state = state.clone();
    tokio::spawn(async move {
        loop {
            if let Err(error) = run_round(&state, false).await {
                tracing::warn!(%error, "mesh sync round failed");
            }
            let net = state.node.net();
            tokio::select! {
                _ = tokio::time::sleep(SYNC_INTERVAL) => {}
                _ = net.wake.notified() => {}
            }
        }
    });
}

/// One round over every peer; `force` ignores backoff (`sync-now`).
pub async fn run_round(state: &MeshContext, force: bool) -> Result<(), AppError> {
    let net = state.node.net();
    let _round = net.rounds.lock().await;
    if !net.gate.is_open() {
        // Fail closed: the gate waits for every stored revocation to hold.
        revoke::reconcile(state).await?;
        view::refresh_origins(state).await?;
    }
    let peers = peers::list(&state.read_pool).await?;
    // A hand edit, a clone or an origin found since: published before the
    // payloads are built. It never holds up the round (revocations ride it).
    if !peers.is_empty() {
        // Boxed for the same reason as the merge in `sync::apply_payload`.
        if let Err(error) = Box::pin(project_pins::reconcile(state)).await {
            tracing::warn!(%error, "could not reconcile preferred machines before syncing");
        }
    }
    let callable: Vec<&PeerRow> = peers
        .iter()
        .filter(|peer| {
            peer.linked() && peer.fingerprint.is_some() && !peer.candidate_urls().is_empty()
        })
        .collect();
    net.gate.wait_for(
        callable
            .iter()
            .map(|peer| peer.id.clone())
            .collect::<HashSet<_>>(),
    );
    let now = Instant::now();
    let outcomes = futures::future::join_all(callable.iter().map(|peer| async move {
        if !force && !net.due(&peer.id, now) {
            return (peer.id.clone(), Outcome::Skipped);
        }
        (peer.id.clone(), sync_with(state, peer).await)
    }))
    .await;
    let mut flipped = false;
    for (id, outcome) in outcomes {
        match outcome {
            Outcome::Synced => {
                flipped |= net.record_outcome(&id, true, Instant::now());
                net.gate.settled(&id);
            }
            Outcome::Offline | Outcome::KeyRefused => {
                flipped |= net.record_outcome(&id, false, Instant::now());
                net.gate.settled(&id);
            }
            Outcome::Failed => {
                flipped |= net.record_outcome(&id, false, Instant::now());
            }
            Outcome::Skipped => {}
        }
    }
    if flipped {
        net.changed("reachability");
    }
    Ok(())
}

/// Sync with one peer, recording where it answered or why not.
pub async fn sync_with(state: &MeshContext, peer: &PeerRow) -> Outcome {
    match exchange(state, peer).await {
        Ok((changed, used)) => {
            if let Err(error) = peers::record_call(&state.write_pool, &peer.id, Ok(&used)).await {
                tracing::warn!(peer = %peer.id, %error, "could not record a mesh sync");
            }
            if changed {
                state.node.net().changed("synced");
            }
            Outcome::Synced
        }
        Err(SyncError::Peer(error)) if error.is_rejected_code(identity_keys::KEY_CHANGED) => {
            let message = error.to_string();
            // Refused at every sync until the machines pair again, and only a
            // restart gives this machine another key: said once per process.
            if state
                .node
                .net()
                .first_report(format!("key-refused-by:{}", peer.id))
            {
                tracing::warn!(peer = %peer.id, error = %message, "the peer refuses this machine's key");
            }
            store_failure(state, peer, &message).await;
            Outcome::KeyRefused
        }
        Err(SyncError::Peer(error)) => {
            let outcome = match &error {
                PeerError::Offline(_) => Outcome::Offline,
                _ => Outcome::Failed,
            };
            record_failure(state, peer, &error.to_string()).await;
            if error.is_rejected_status(401) {
                // The peer no longer knows this machine's token (unpaired
                // there, or replaced by a newer introduction): drop it so a
                // fresh introduction can link the two again.
                if let Err(error) =
                    peers::set_outbound_token(&state.write_pool, &peer.id, None).await
                {
                    tracing::warn!(peer = %peer.id, %error, "could not drop a refused mesh token");
                }
            }
            outcome
        }
        // Prefixed for clients, which read `last_error` by its prefix;
        // `identity_keys::check` warned once already.
        Err(SyncError::Local(error)) if error.code() == identity_keys::KEY_CHANGED => {
            let message = format!("key refused ({}): {error}", identity_keys::KEY_CHANGED);
            store_failure(state, peer, &message).await;
            Outcome::KeyRefused
        }
        Err(SyncError::Local(error)) => {
            record_failure(state, peer, &error.to_string()).await;
            Outcome::Failed
        }
    }
}

async fn record_failure(state: &MeshState, peer: &PeerRow, message: &str) {
    tracing::info!(peer = %peer.id, error = %message, "mesh sync failed");
    store_failure(state, peer, message).await;
}

async fn store_failure(state: &MeshState, peer: &PeerRow, message: &str) {
    if let Err(error) = peers::record_call(&state.write_pool, &peer.id, Err(message)).await {
        tracing::warn!(peer = %peer.id, %error, "could not record a mesh sync failure");
    }
}

enum SyncError {
    Peer(PeerError),
    Local(AppError),
}

impl From<AppError> for SyncError {
    fn from(error: AppError) -> Self {
        Self::Local(error)
    }
}

async fn exchange(state: &MeshContext, peer: &PeerRow) -> Result<(bool, String), SyncError> {
    let pepper = pepper(state)?;
    let token = outbound_token(&pepper, peer)?
        .ok_or_else(|| AppError::internal(format!("no token to call {}", peer.id)))?;
    let introductions = introductions_for(state, peer).await?;
    // Stamped under the lock every revocation write holds: a record stamped
    // before is committed, so the payload read next carries it.
    let sent = {
        let _merging = state.node.net().merges.lock().await;
        revocations::now_stamp()
    };
    let payload = build_payload(state, introductions).await?;
    let (answer, used): (SyncPayload, String) = state
        .node
        .net()
        .http
        .post_to_peer(peer, &token, "/api/mesh/sync", &payload)
        .await
        .map_err(SyncError::Peer)?;
    // The peer answers once it applied the payload: delivered.
    peers::mark_revocations_sent(&state.write_pool, &peer.id, &sent).await?;
    let changed = apply_payload(state, &peer.id, &answer).await?;
    Ok((changed, used))
}

/// `POST /api/mesh/sync` from `from`: merge its state, answer with ours
/// (and the introductions it lacks).
pub async fn answer_sync(
    state: &MeshContext,
    from: &str,
    payload: &SyncPayload,
) -> Result<SyncPayload, AppError> {
    let changed = apply_payload(state, from, payload).await?;
    let net = state.node.net();
    net.gate.settled(from);
    if net.record_outcome(from, true, Instant::now()) || changed {
        net.changed("synced");
    }
    let introductions = match peers::get(&state.read_pool, from).await? {
        Some(peer) => introductions_for(state, &peer).await?,
        None => Vec::new(),
    };
    // Not counted as delivered: nothing says the answer reaches the peer.
    // Only an exchange this machine starts, which the peer acknowledges,
    // marks revocations sent.
    build_payload(state, introductions).await
}
