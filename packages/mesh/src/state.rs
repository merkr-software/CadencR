//! What the mesh and remote access keep in memory while the service runs.

use std::ops::Deref;
use std::sync::Arc;

use axum::extract::FromRef;
use sqlx::SqlitePool;
use tokio::sync::broadcast;

use super::host::MeshHost;
use super::service::{MeshPools, MeshSelf};
use crate::error::AppError;
use crate::remote::models::RemoteConnectedEvent;
#[cfg(any(test, feature = "test-support"))]
use crate::remote::RemoteConfig;
use crate::remote::RemoteController;
use cadencr_conversations::state::ConversationsState;
use cadencr_projects::state::ProjectsState;

/// Everything this machine works with towards other machines and devices;
/// the service holds one. Cheap to clone: pools, channels and `Arc`s.
#[derive(Clone)]
pub struct MeshState {
    /// Read-only pool, shared with the whole service.
    pub read_pool: SqlitePool,
    /// Read-write pool: one connection, which serializes the service's writes.
    pub write_pool: SqlitePool,
    pub projects: ProjectsState,
    pub conversations: ConversationsState,
    /// This machine as a mesh node: identity, row, capabilities and links.
    pub node: Arc<MeshSelf>,
    /// Lifecycle owner for the optional remote-access TLS listener. The
    /// loopback server is unaffected.
    pub remote: Arc<RemoteController>,
    /// Broadcast when a remote device opens its first live socket. Subscribed
    /// host clients turn this into a "device connected" toast. Emitted once per
    /// device-connection (deduped at the live-session registry), not per socket.
    pub remote_events_tx: broadcast::Sender<RemoteConnectedEvent>,
}

#[bon::bon]
impl MeshState {
    /// A builder because the two pools swap positionally.
    #[builder(finish_fn = build)]
    pub fn new(
        read_pool: SqlitePool,
        write_pool: SqlitePool,
        projects: ProjectsState,
        conversations: ConversationsState,
        node: Arc<MeshSelf>,
        remote: Arc<RemoteController>,
    ) -> Self {
        Self {
            read_pool,
            write_pool,
            projects,
            conversations,
            node,
            remote,
            remote_events_tx: broadcast::channel(16).0,
        }
    }

    /// The remote pepper: keys token hashes and seals stored mesh credentials.
    pub(crate) fn pepper(&self) -> Result<Arc<Vec<u8>>, AppError> {
        self.remote
            .pepper()
            .map_err(|error| AppError::internal(format!("mesh secrets unavailable: {error}")))
    }

    /// The pools as calls on this machine's node take them.
    pub fn pools(&self) -> MeshPools {
        MeshPools {
            write: self.write_pool.clone(),
            read: self.read_pool.clone(),
        }
    }
}

/// The state, with the service around it: for what also reaches the schedules
/// or serves the remote routes. Made on demand: the service holds the state,
/// so a state holding the service would keep both alive for ever.
#[derive(Clone)]
pub struct MeshContext {
    pub state: MeshState,
    pub host: Arc<dyn MeshHost>,
}

impl MeshContext {
    pub fn new(state: MeshState, host: Arc<dyn MeshHost>) -> Self {
        Self { state, host }
    }

    /// The state around one database, in a service where nothing else runs.
    #[cfg(any(test, feature = "test-support"))]
    pub fn quiet(pool: SqlitePool) -> Self {
        let scratch = std::env::temp_dir();
        let conversations =
            cadencr_conversations::state::ConversationsContext::quiet(pool.clone()).state;
        let node = MeshSelf::builder()
            .node_file(scratch.join(format!("cadencr-test-node-{}.json", uuid::Uuid::new_v4())))
            .headless(false)
            .cadencr_version(env!("CARGO_PKG_VERSION").to_string())
            .build();
        let remote = RemoteController::new(RemoteConfig {
            renderer_dir: None,
            remote_port: 0,
            data_dir: scratch.join("cadencr-remote-test"),
        });
        let state = MeshState::builder()
            .read_pool(pool.clone())
            .write_pool(pool)
            .projects(conversations.projects.clone())
            .conversations(conversations)
            .node(Arc::new(node))
            .remote(Arc::new(remote))
            .build();
        Self::new(state, Arc::new(super::host::test_support::QuietHost))
    }
}

impl Deref for MeshContext {
    type Target = MeshState;

    fn deref(&self) -> &MeshState {
        &self.state
    }
}

impl FromRef<MeshContext> for MeshState {
    fn from_ref(context: &MeshContext) -> Self {
        context.state.clone()
    }
}
