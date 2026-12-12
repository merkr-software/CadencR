//! The delivery loop: every [`BACKSTOP`], at once when woken (a launch was
//! queued or retried), and on `app/mesh_nodes_changed` (`reachability` or
//! `synced`), each waiting launch whose machine is online and whose retry
//! time has come is delivered on its own task. A machine that comes back
//! (`reachability`) has its launches' backoff lifted.

use std::collections::HashSet;
use std::time::Duration;

use tokio::sync::broadcast::error::RecvError;

use super::model::LaunchState;
use super::{deliver, notify, store};
use crate::app_state::AppState;
use crate::domain::mesh::view;
use crate::error::AppError;

/// The periodic pass, for what no event announces (a retry time passing).
const BACKSTOP: Duration = Duration::from_secs(30);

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
        let mut events = state.mesh.net().subscribe();
        loop {
            if let Err(error) = run_due(&state).await {
                tracing::warn!(%error, "launch queue pass failed");
            }
            let net = state.mesh.net();
            tokio::select! {
                _ = tokio::time::sleep(BACKSTOP) => {}
                _ = net.queue_wake.notified() => {}
                event = events.recv() => match event {
                    Ok(event) if event.reason == "reachability" => {
                        if let Err(error) = lift_backoff(&state).await {
                            tracing::warn!(%error, "could not lift the launch queue's backoff");
                        }
                    }
                    // `synced` and the rest only start the pass below.
                    Ok(_) | Err(RecvError::Lagged(_)) => {}
                    Err(RecvError::Closed) => events = net.subscribe(),
                },
            }
        }
    });
}

async fn online_peers(state: &AppState) -> Result<HashSet<String>, AppError> {
    Ok(view::nodes(state)
        .await?
        .into_iter()
        .filter(|node| !node.is_self && node.online)
        .map(|node| node.id)
        .collect())
}

async fn lift_backoff(state: &AppState) -> Result<(), AppError> {
    let online: Vec<String> = online_peers(state).await?.into_iter().collect();
    store::clear_backoff(&state.write_pool, &online).await
}

/// Start a delivery for each due launch whose machine is online.
pub async fn run_due(state: &AppState) -> Result<(), AppError> {
    let due = store::due(&state.read_pool).await?;
    if due.is_empty() {
        return Ok(());
    }
    let online = online_peers(state).await?;
    for (uuid, target) in due {
        if !online.contains(&target) {
            continue;
        }
        let state = state.clone();
        tokio::spawn(async move {
            if let Err(error) = deliver::deliver(&state, &uuid).await {
                tracing::warn!(%uuid, %error, "queued launch delivery could not be recorded");
            }
        });
    }
    Ok(())
}
