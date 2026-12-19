//! This machine as a mesh node: its identity file, its `mesh_nodes` row and
//! its cached capabilities.

use std::path::PathBuf;
use std::sync::Arc;

use sqlx::SqlitePool;
use tokio::sync::{Mutex, OnceCell};

use super::machine_key::MachineKey;
use super::models::NodeInfo;
use super::repository::{self, NodeUpsert};
use super::{capabilities, host_name, identity};
use crate::error::AppError;
use crate::shared::singleflight::Singleflight;

/// Longest name a user can give a machine.
pub const MAX_NAME_CHARS: usize = 64;

/// The pools mesh calls use: writes go through the single writer, reads do
/// not queue behind it.
#[derive(Debug, Clone)]
pub struct MeshPools {
    pub write: SqlitePool,
    pub read: SqlitePool,
}

impl From<&crate::app_state::AppState> for MeshPools {
    fn from(state: &crate::app_state::AppState) -> Self {
        Self {
            write: state.write_pool.clone(),
            read: state.read_pool.clone(),
        }
    }
}

pub struct MeshSelf {
    node_file: PathBuf,
    headless: bool,
    cadencr_version: String,
    local: OnceCell<LocalNode>,
    probes: Singleflight<(), Result<(), String>>,
    /// Renames read, change and write `node.json` one at a time.
    renames: Mutex<()>,
    /// Links with peers: gate, events, origins, pairing codes, backoff.
    net: super::runtime::MeshNet,
    /// Addresses advertised on top of the detected LAN addresses and tunnel
    /// host while the remote listener runs (several machines on one host).
    extra_urls: Vec<String>,
}

#[derive(Debug, Clone)]
struct LocalNode {
    id: String,
    /// The machine's own name, used while the user gave it none.
    own_name: String,
    /// Its key (`node.key` beside `node.json`).
    key: Arc<MachineKey>,
}

#[bon::bon]
impl MeshSelf {
    #[builder]
    pub fn new(
        node_file: PathBuf,
        headless: bool,
        cadencr_version: String,
        #[builder(default)] extra_urls: Vec<String>,
        /// Accept peers on loopback addresses: several machines on one host
        /// (tests). The service startup never sets it.
        #[builder(default)]
        allow_loopback_peers: bool,
    ) -> Self {
        let policy = if allow_loopback_peers {
            super::address::AddressPolicy::LOOPBACK_ALLOWED
        } else {
            super::address::AddressPolicy::STRICT
        };
        Self {
            node_file,
            headless,
            cadencr_version,
            local: OnceCell::new(),
            probes: Singleflight::default(),
            renames: Mutex::new(()),
            net: super::runtime::MeshNet::with_policy(policy),
            extra_urls,
        }
    }
}

impl MeshSelf {
    /// Load or create the identity and record this machine's row, once per
    /// process. A failure is not cached: the next call retries.
    async fn local(&self, write: &SqlitePool) -> Result<&LocalNode, AppError> {
        self.local
            .get_or_try_init(|| async {
                let path = self.node_file.clone();
                let (identity, key) = tokio::task::spawn_blocking(move || {
                    let identity = identity::load_or_create(&path)?;
                    let key = MachineKey::load_or_create(&identity::key_path(&path))?;
                    Ok::<_, AppError>((identity, key))
                })
                .await
                .map_err(|error| AppError::internal(format!("identity task failed: {error}")))??;
                let own_name = host_name::detect().await;
                let name = identity.name.clone().unwrap_or_else(|| own_name.clone());
                repository::upsert_node(write, &self.self_row(&identity.id, name)).await?;
                Ok(LocalNode {
                    id: identity.id,
                    own_name,
                    key: Arc::new(key),
                })
            })
            .await
    }

    fn self_row(&self, id: &str, name: String) -> NodeUpsert {
        NodeUpsert::builder()
            .id(id)
            .name(name)
            .os(std::env::consts::OS)
            .arch(std::env::consts::ARCH)
            .cadencr_version(self.cadencr_version.as_str())
            .headless(self.headless)
            .is_self(true)
            .build()
    }

    /// This machine's mesh id (recording its row on first use).
    pub async fn self_id(&self, pools: &MeshPools) -> Result<String, AppError> {
        Ok(self.local(&pools.write).await?.id.clone())
    }

    /// This machine's key, which credentials introduced to it are sealed to.
    pub async fn machine_key(&self, pools: &MeshPools) -> Result<Arc<MachineKey>, AppError> {
        Ok(Arc::clone(&self.local(&pools.write).await?.key))
    }

    pub fn net(&self) -> &super::runtime::MeshNet {
        &self.net
    }

    pub fn extra_urls(&self) -> &[String] {
        &self.extra_urls
    }

    /// This machine as recorded. Never waits for a probe: `capabilities` is
    /// `None` until the startup probe (or a refresh) has finished.
    pub async fn info(&self, pools: &MeshPools) -> Result<NodeInfo, AppError> {
        self.read(pools).await
    }

    /// Probe again (joining a probe already running) and return the result.
    /// The whole flight runs on its own task: a caller that goes away (a
    /// closed page) cancels neither the probe nor the flight the others wait
    /// on, so one probe runs at a time and its result is the one stored.
    pub async fn refresh_capabilities(
        self: &Arc<Self>,
        pools: &MeshPools,
    ) -> Result<NodeInfo, AppError> {
        let id = self.local(&pools.write).await?.id.clone();
        let (mesh, flight_pools) = (Arc::clone(self), pools.clone());
        tokio::spawn(async move {
            mesh.probes
                .run((), || {
                    let (id, pools) = (id.clone(), flight_pools.clone());
                    async move {
                        let probed = capabilities::probe(&pools.read).await;
                        repository::set_capabilities(&pools.write, &id, &probed)
                            .await
                            .map_err(|error| error.to_string())
                    }
                })
                .await
        })
        .await
        .map_err(|error| AppError::internal(format!("the capability probe stopped: {error}")))?
        .map_err(AppError::internal)?;
        self.read(pools).await
    }

    /// Give this machine `name`; `None` or blank gives it its own name back.
    pub async fn rename(
        &self,
        pools: &MeshPools,
        name: Option<&str>,
    ) -> Result<NodeInfo, AppError> {
        let custom = validated_name(name)?;
        let local = self.local(&pools.write).await?.clone();
        let _guard = self.renames.lock().await;
        let (path, id, stored) = (self.node_file.clone(), local.id.clone(), custom.clone());
        tokio::task::spawn_blocking(move || identity::rename(&path, &id, stored))
            .await
            .map_err(|error| AppError::internal(format!("rename task failed: {error}")))??;
        let name = custom.unwrap_or(local.own_name);
        repository::set_name(&pools.write, &local.id, &name).await?;
        self.read(pools).await
    }

    async fn read(&self, pools: &MeshPools) -> Result<NodeInfo, AppError> {
        let id = &self.local(&pools.write).await?.id;
        repository::get_node(&pools.read, id)
            .await?
            .ok_or_else(|| AppError::internal(format!("this machine's row {id} is missing")))
    }
}

/// Trimmed; `None` when blank. Control characters and overlong names are
/// refused: the name shows on other machines' sidebars.
fn validated_name(name: Option<&str>) -> Result<Option<String>, AppError> {
    let Some(name) = name.map(str::trim).filter(|name| !name.is_empty()) else {
        return Ok(None);
    };
    if name.chars().any(char::is_control) {
        return Err(AppError::BadRequest(
            "a machine name cannot contain control characters".into(),
        ));
    }
    if name.chars().count() > MAX_NAME_CHARS {
        return Err(AppError::BadRequest(format!(
            "a machine name has at most {MAX_NAME_CHARS} characters"
        )));
    }
    Ok(Some(name.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn test_pools() -> MeshPools {
        let pool = crate::shared::test_query_plan::migrated_pool().await;
        MeshPools {
            write: pool.clone(),
            read: pool,
        }
    }

    fn mesh(dir: &tempfile::TempDir, headless: bool) -> MeshSelf {
        MeshSelf::builder()
            .node_file(dir.path().join("node.json"))
            .headless(headless)
            .cadencr_version("9.9.9".to_string())
            .build()
    }

    #[tokio::test]
    async fn the_self_row_follows_the_identity_file() {
        let dir = tempfile::tempdir().unwrap();
        let pool = test_pools().await;
        let node = mesh(&dir, true).read(&pool).await.unwrap();
        let identity = identity::load_or_create(&dir.path().join("node.json")).unwrap();
        assert_eq!(node.id, identity.id);
        assert!(node.is_self && node.headless);
        assert_eq!(node.os, std::env::consts::OS);
        assert_eq!(node.cadencr_version, "9.9.9");
        assert_eq!(node.name, host_name::detect().await);

        // Another process on the same data dir is the same machine.
        let again = mesh(&dir, false).read(&pool).await.unwrap();
        assert_eq!(again.id, node.id);
        assert!(!again.headless);
    }

    #[tokio::test]
    async fn a_rename_persists_and_a_blank_one_restores_the_own_name() {
        let dir = tempfile::tempdir().unwrap();
        let pool = test_pools().await;
        let mesh = mesh(&dir, false);
        let renamed = mesh.rename(&pool, Some("  Studio  ")).await.unwrap();
        assert_eq!(renamed.name, "Studio");
        let stored = identity::load_or_create(&dir.path().join("node.json")).unwrap();
        assert_eq!(stored.name.as_deref(), Some("Studio"));

        let restarted = super::MeshSelf::builder()
            .node_file(dir.path().join("node.json"))
            .headless(false)
            .cadencr_version("9.9.9".to_string())
            .build();
        assert_eq!(restarted.read(&pool).await.unwrap().name, "Studio");

        let restored = restarted.rename(&pool, Some(" ")).await.unwrap();
        assert_eq!(restored.name, host_name::detect().await);
        let stored = identity::load_or_create(&dir.path().join("node.json")).unwrap();
        assert_eq!(stored.name, None);
    }

    #[test]
    fn names_are_validated() {
        assert_eq!(validated_name(None).unwrap(), None);
        assert_eq!(validated_name(Some("  ")).unwrap(), None);
        assert_eq!(
            validated_name(Some(" Box ")).unwrap().as_deref(),
            Some("Box")
        );
        assert!(validated_name(Some("a\nb")).is_err());
        assert!(validated_name(Some(&"x".repeat(MAX_NAME_CHARS + 1))).is_err());
        assert!(validated_name(Some(&"é".repeat(MAX_NAME_CHARS))).is_ok());
    }
}
