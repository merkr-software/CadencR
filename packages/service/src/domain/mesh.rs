//! Multi-machine ("mesh") foundations. Every CadencR install is a machine
//! that can run agents: it has a stable identity (`<data>/node.json`), a row
//! in `mesh_nodes`, and capabilities other machines read before handing it a
//! conversation. Peers join the same table once machines pair.

pub mod capabilities;
pub mod host_name;
pub mod identity;
pub mod models;
pub mod repository;
pub mod routes;
mod service;

pub use service::{MeshPools, MeshSelf, MAX_NAME_CHARS};

use crate::app_state::AppState;

/// Startup spawns several agent CLIs (model catalogs, prewarm); the probe's
/// own `--version` and sign-in checks wait until that burst is over, like
/// the provider update check does.
const STARTUP_PROBE_DELAY: std::time::Duration = std::time::Duration::from_secs(20);

/// Record this machine at once, then probe it once startup has settled; both
/// in the background, so neither delays startup. Opening the Machines page
/// earlier starts the probe itself, and this one is then skipped. A failure is logged here and reported by
/// the next `/api/mesh/self` call, which retries.
pub fn spawn_startup_probe(state: &AppState) {
    let mesh = state.mesh.clone();
    let pools = MeshPools::from(state);
    tokio::spawn(async move {
        if let Err(error) = mesh.info(&pools).await {
            tracing::warn!(%error, "could not record this machine at startup");
            return;
        }
        tokio::time::sleep(STARTUP_PROBE_DELAY).await;
        match mesh.info(&pools).await {
            // The Machines page, opened meanwhile, already probed.
            Ok(node) if node.capabilities.is_some() => return,
            Ok(_) => {}
            Err(error) => {
                tracing::warn!(%error, "could not read this machine before probing it");
                return;
            }
        }
        if let Err(error) = mesh.refresh_capabilities(&pools).await {
            tracing::warn!(%error, "could not probe this machine's capabilities");
        }
    });
}
