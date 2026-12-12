//! The delivery loop: every [`BACKSTOP`], at once when woken (a launch was
//! queued or retried, a delivery ended), and on `app/mesh_nodes_changed`
//! (`reachability` or `synced`). Each waiting launch whose machine is online
//! and whose retry time has come is delivered on its own task, at most
//! [`MAX_DELIVERIES`] at a time. A machine that comes back has its launches'
//! backoff lifted.

use std::collections::HashSet;
use std::sync::Arc;
use std::time::{Duration, Instant};

use tokio::sync::broadcast::error::RecvError;
use tokio::sync::Semaphore;

use super::model::LaunchState;
use super::{deliver, notify, store};
use crate::app_state::AppState;
use crate::domain::mesh::view;
use crate::error::AppError;

/// The periodic pass, for what no event announces (a retry time passing).
const BACKSTOP: Duration = Duration::from_secs(30);
/// Deliveries at once: each holds its attachments and a spawn there.
const MAX_DELIVERIES: usize = 3;
/// How often settled launches and spawn keys are forgotten.
const PURGE_EVERY: Duration = Duration::from_secs(24 * 60 * 60);

/// Requeue what a stopped service left mid-delivery, then run the loop.
pub fn spawn(state: &AppState) {
    let state = state.clone();
    tokio::spawn(async move {
        match store::requeue_interrupted(&state.write_pool).await {
            Ok(requeued) => {
                for uuid in requeued {
                    notify(&state, &uuid, LaunchState::Waiting);
                }
            }
            Err(error) => tracing::warn!(%error, "could not requeue interrupted launches"),
        }
        let deliveries = Arc::new(Semaphore::new(MAX_DELIVERIES));
        let mut online = HashSet::new();
        let mut purged_at: Option<Instant> = None;
        let mut events = state.mesh.net().subscribe();
        loop {
            if purged_at.is_none_or(|at| at.elapsed() >= PURGE_EVERY) {
                purged_at = Some(Instant::now());
                if let Err(error) = purge(&state).await {
                    tracing::warn!(%error, "could not purge settled launches");
                }
            }
            if let Err(error) = pass(&state, &mut online, &deliveries).await {
                tracing::warn!(%error, "launch queue pass failed");
            }
            let net = state.mesh.net();
            tokio::select! {
                _ = tokio::time::sleep(BACKSTOP) => {}
                _ = net.queue_wake.notified() => {}
                event = events.recv() => match event {
                    Ok(_) | Err(RecvError::Lagged(_)) => {}
                    Err(RecvError::Closed) => events = net.subscribe(),
                },
            }
        }
    });
}

async fn purge(state: &AppState) -> Result<(), AppError> {
    store::purge_settled(&state.write_pool).await?;
    crate::domain::mesh::spawn_requests::purge_settled(&state.write_pool).await?;
    Ok(())
}

/// Lift the backoff of the machines that came back since the last pass,
/// then start what is due.
async fn pass(
    state: &AppState,
    online: &mut HashSet<String>,
    deliveries: &Arc<Semaphore>,
) -> Result<(), AppError> {
    let now = view::online_peer_ids(state).await?;
    let back: Vec<String> = now.difference(online).cloned().collect();
    *online = now;
    store::clear_backoff(&state.write_pool, &back).await?;
    run_due(state, online, deliveries).await
}

/// Start a delivery for each due launch whose machine is online, while a
/// slot is free; the rest waits for the wake a finished delivery sends.
async fn run_due(
    state: &AppState,
    online: &HashSet<String>,
    deliveries: &Arc<Semaphore>,
) -> Result<(), AppError> {
    for (uuid, target) in store::due(&state.read_pool).await? {
        if !online.contains(&target) {
            continue;
        }
        let Ok(slot) = Arc::clone(deliveries).try_acquire_owned() else {
            break;
        };
        let state = state.clone();
        tokio::spawn(async move {
            if let Err(error) = deliver::deliver(&state, &uuid).await {
                tracing::warn!(%uuid, %error, "queued launch delivery could not be recorded");
            }
            drop(slot);
            state.mesh.net().wake_queue();
        });
    }
    Ok(())
}
