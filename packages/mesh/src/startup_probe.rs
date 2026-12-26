//! Recording and probing this machine when the service starts.

use std::time::Duration;

use crate::state::MeshState;

/// Startup spawns several agent CLIs (model catalogs, prewarm); the probe's
/// own `--version` and sign-in checks wait until that burst is over, like
/// the provider update check does.
const STARTUP_PROBE_DELAY: Duration = Duration::from_secs(20);

/// Record this machine at once, then probe it once startup has settled; both
/// in the background, so neither delays startup. Opening the Machines page
/// earlier starts the probe itself, and this one is then skipped. A failure is
/// logged here and reported by the next `/api/mesh/self` call, which retries.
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
