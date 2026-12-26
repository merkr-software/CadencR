//! Multi-machine ("mesh") foundations. Every CadencR install is a machine
//! that can run agents: it has a stable identity (`<data>/node.json`), a row
//! in `mesh_nodes`, and capabilities other machines read before handing it a
//! conversation. Peers join the same table once machines pair.
//!
//! Machines pair with a one-time code (`pairing`), call each other with
//! scoped node tokens (`node_tokens`, `scopes`) over TLS pinned to each
//! other's certificate (`client`), and keep each other current with one
//! bidirectional sync (`sync`, `sync_runner`) carrying descriptions, peers,
//! revocations and introductions. A device paired with any machine gets a
//! token on every other one (`devices`). See `docs/MESH.md`.

pub mod address;
pub mod capabilities;
pub mod client;
pub mod code;
pub mod devices;
pub mod directory;
pub mod follow_runtime;
pub mod follow_wire;
mod grants;
pub mod host;
pub mod host_name;
pub mod identity;
pub mod identity_keys;
pub mod launch_origin;
pub mod launch_queue;
pub mod link_routes;
pub mod load;
pub mod machine_key;
pub mod models;
pub mod node_tokens;
pub mod pairing;
pub mod peer_api;
pub mod peer_project;
pub mod peers;
pub mod placement;
pub mod placement_query;
pub mod placement_routes;
mod power;
pub mod project_pins;
pub mod pushed_branch;
pub mod remote_routes;
pub mod repository;
pub mod revocations;
pub mod revoke;
pub mod routes;
pub mod runtime;
pub mod scopes;
mod seal;
mod service;
pub mod session_wire;
pub mod spawn_requests;
pub mod state;
pub mod sync;
pub mod sync_runner;
pub mod unpair;
pub mod view;
pub mod wire;

pub use service::{MeshPools, MeshSelf, MAX_NAME_CHARS};

use std::sync::Arc;

use crate::domain::mesh::state::MeshState;
use crate::error::AppError;

/// The remote pepper: keys token hashes and seals stored mesh credentials.
pub(crate) fn pepper(state: &MeshState) -> Result<Arc<Vec<u8>>, AppError> {
    state
        .remote
        .pepper()
        .map_err(|error| AppError::internal(format!("mesh secrets unavailable: {error}")))
}

/// Startup spawns several agent CLIs (model catalogs, prewarm); the probe's
/// own `--version` and sign-in checks wait until that burst is over, like
/// the provider update check does.
const STARTUP_PROBE_DELAY: std::time::Duration = std::time::Duration::from_secs(20);

/// Record this machine at once, then probe it once startup has settled; both
/// in the background, so neither delays startup. Opening the Machines page
/// earlier starts the probe itself, and this one is then skipped. A failure is logged here and reported by
/// the next `/api/mesh/self` call, which retries.
pub fn spawn_startup_probe(state: &MeshState) {
    let mesh = state.node.clone();
    let pools = state.pools();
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
