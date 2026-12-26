use std::sync::{Arc, RwLock};

use reqwest::Url;
use sqlx::SqlitePool;
use tokio::sync::broadcast;

use crate::domain::agents::state::AgentsState;
use crate::domain::editor::watcher::EditorWatchers;
use crate::domain::git::state::GitState;
use crate::domain::lsp::lifecycle::CrashTracker;
use crate::domain::lsp::LspRegistry;
use crate::domain::maintenance::StorageMaintenanceBroadcaster;
use crate::domain::mcp::loopback::is_loopback_host;
use crate::domain::mesh::state::MeshState;
use crate::domain::neovim::NeovimManager;
use crate::domain::ports::cache::PortScanCache;
use crate::domain::push::PushNotifier;
use crate::domain::remote::{RemoteConfig, RemoteController};
use crate::domain::resources::monitor::ResourceMonitor;
use crate::domain::schedules::state::SchedulesState;
use crate::domain::terminal::service::PtyManager;
use cadencr_conversations::state::ConversationsState;
use cadencr_plugins::state::PluginsState;
use cadencr_projects::state::ProjectsState;

mod browser_bridge;
mod conversations_host;
mod mesh_host;
mod projects_host;
mod schedules;
mod test_state;

pub use browser_bridge::BrowserBridgeConfig;

#[derive(Clone)]
pub struct AppState {
    /// Read-only pool (max 4 connections, query_only pragma)
    pub read_pool: SqlitePool,
    /// Read-write pool (max 1 connection, serializes writes)
    pub write_pool: SqlitePool,
    /// Loopback desktop Browser bridge credentials used by Cadencr Browser MCP
    /// subprocesses. In packaged builds this is also supplied via env at
    /// service spawn; dev runs register it after the independently-started
    /// service is reachable.
    pub browser_bridge: Arc<RwLock<Option<BrowserBridgeConfig>>>,
    /// PTY lifecycle manager for terminal sessions.
    pub pty_manager: PtyManager,
    /// Neovim RPC manager (stub — RPC surface removed; awaiting PTY migration).
    pub neovim_manager: NeovimManager,
    /// Broadcast when a settings JSON file changes on disk (our own writes or an
    /// external editor). Drives the frontend to re-fetch settings live.
    pub settings_events_tx: broadcast::Sender<crate::domain::settings_store::SettingsChangeEvent>,
    /// Broadcast when `alacritty.toml` changes on disk. Drives the frontend
    /// to re-fetch `GET /api/terminal/alacritty-config` live.
    pub alacritty_config_events_tx:
        broadcast::Sender<crate::domain::terminal::alacritty_config::AlacrittyConfigChangedEvent>,
    /// User-visible lifecycle for first-run optimization and later cleanup.
    /// Every app client subscribes so long-running work has explicit progress.
    pub storage_maintenance_events_tx: StorageMaintenanceBroadcaster,
    /// What the agents domain keeps in memory: provider updates, import jobs.
    pub agents: AgentsState,
    /// Per-client editor file-watcher subscriptions.
    pub editor_watchers: Arc<EditorWatchers>,
    /// Per-launch bearer token required on every HTTP request (via the
    /// `X-Cadencr-Token` header) and WebSocket upgrade (via the
    /// `cadencr-token.<tok>` `Sec-WebSocket-Protocol` entry).
    pub auth_token: String,
    /// Per-launch secret that signs the control grants of Cadencr-owned MCP
    /// subprocesses (`domain::mcp::control_grant`). Never handed to a child:
    /// each subprocess gets a token bound to its feature, session and server.
    pub mcp_control_secret: String,
    /// Frontend dev server port used for WebSocket origin allowlisting.
    pub frontend_port: u16,
    /// Listener port, pinned against the `Host` header for DNS-rebinding defense.
    pub port: u16,
    /// What the projects domain keeps in memory: conversation events, running
    /// actions, setups, cleanups, moves and clones.
    pub projects: ProjectsState,
    /// What conversations keep in memory: statuses, turns, live runtimes,
    /// viewers, open requests.
    pub conversations: ConversationsState,
    /// What git keeps in memory: watchers, forge caches, running pushes.
    pub git: GitState,
    /// Last machine-wide listening-port scan, shared so concurrent sidebar
    /// pollers coalesce onto one `lsof` sweep.
    pub port_scan: Arc<PortScanCache>,
    /// Last CPU and memory measurement of the conversations' processes, which
    /// the next one is compared with. Shared so every client reads one report.
    pub resource_monitor: Arc<ResourceMonitor>,
    /// Pending LSP session reservations. The renderer POSTs
    /// `/api/lsp/sessions` to reserve, then upgrades
    /// `/api/lsp/sessions/{id}/connect`; this map is the bridge between the
    /// two requests. See `domain::lsp`.
    pub lsp_sessions: Arc<LspRegistry>,
    /// Per-`(workspace, language)` crash backoff. Stops a misconfigured
    /// language server from being relaunched on every WS reconnect. See
    /// `domain::lsp::lifecycle`.
    pub lsp_crashes: Arc<CrashTracker>,
    /// What this machine keeps in memory towards other machines and devices:
    /// its identity and links, the remote-access listener.
    pub mesh: MeshState,
    /// What plugins keep in memory: open tabs and their grants, what they run,
    /// theme and tab changes.
    pub plugins: PluginsState,
    /// What schedules keep in memory: the news of their runs, and the usage
    /// limits that pause conversations until a reset.
    pub schedules: SchedulesState,
    /// Web Push (VAPID) keypair + client for PWA/remote background notifications.
    /// Shared by the subscription endpoints and the push dispatcher. See
    /// `domain::push`.
    pub push: Arc<PushNotifier>,
    /// Fallback ANSI palette used when no `alacritty.toml` exists or fails to
    /// parse. Mirrors the Cadencr Dark theme's xterm palette (copied from
    /// `packages/desktop/src/lib/themes/cadencr-dark.ts` lines 32-39) so the
    /// terminal has consistent defaults whether or not the user has a config
    /// file. The durable fix would be for the frontend to send its palette
    /// with the request — right now the two will drift.
    pub fallback_palette: crate::domain::terminal::alacritty_config::AnsiPalette,
}

#[bon::bon]
impl AppState {
    /// Production constructor used by `main`. Creates the broadcast channels and
    /// every shared registry. Kept next to the struct (mirroring `with_pool`) so
    /// the entrypoint stays lean (a builder: pools and ports swap positionally).
    #[builder(finish_fn = build)]
    pub fn for_server(
        read_pool: SqlitePool,
        write_pool: SqlitePool,
        db_path: String,
        auth_token: String,
        frontend_port: u16,
        port: u16,
        remote: Arc<RemoteController>,
        remote_data_dir: &std::path::Path,
        node: Arc<crate::domain::mesh::MeshSelf>,
    ) -> Self {
        let (settings_events_tx, _) = broadcast::channel(16);
        let (alacritty_config_events_tx, _) = broadcast::channel(16);
        let storage_maintenance_events_tx = StorageMaintenanceBroadcaster::new(16);
        // VAPID keys live next to the other remote secrets. Failure here is
        // non-fatal — fall back to an ephemeral key so the loopback server still
        // boots; push just won't survive a restart until the file is writable.
        let push = Arc::new(
            PushNotifier::load_or_generate(remote_data_dir).unwrap_or_else(|err| {
                tracing::warn!(%err, "VAPID key load/generate failed; using ephemeral key");
                PushNotifier::ephemeral()
            }),
        );
        let pty_manager = PtyManager::new();
        let git = GitState::builder()
            .read_pool(read_pool.clone())
            .write_pool(write_pool.clone())
            .build();
        let projects = ProjectsState::builder()
            .read_pool(read_pool.clone())
            .write_pool(write_pool.clone())
            .git(git.clone())
            .build();
        let conversations = ConversationsState::builder()
            .read_pool(read_pool.clone())
            .write_pool(write_pool.clone())
            .db_path(db_path)
            .projects(projects.clone())
            .build();
        let mesh = MeshState::builder()
            .read_pool(read_pool.clone())
            .write_pool(write_pool.clone())
            .projects(projects.clone())
            .conversations(conversations.clone())
            .node(node)
            .remote(remote)
            .build();
        let plugins = PluginsState::builder()
            .read_pool(read_pool.clone())
            .write_pool(write_pool.clone())
            .projects(projects.clone())
            .conversations(conversations.clone())
            .port(port)
            .frontend_port(frontend_port)
            .build();
        let schedules = SchedulesState::builder()
            .read_pool(read_pool.clone())
            .write_pool(write_pool.clone())
            .build();
        Self {
            read_pool: read_pool.clone(),
            write_pool: write_pool.clone(),
            browser_bridge: Arc::new(RwLock::new(BrowserBridgeConfig::from_env())),
            pty_manager: pty_manager.clone(),
            neovim_manager: NeovimManager::new(pty_manager, read_pool.clone()),
            settings_events_tx,
            alacritty_config_events_tx,
            storage_maintenance_events_tx,
            agents: AgentsState::builder()
                .read_pool(read_pool.clone())
                .write_pool(write_pool.clone())
                .on_account_change(schedules.quotas.account_listener())
                .build(),
            editor_watchers: Arc::default(),
            auth_token,
            mcp_control_secret: uuid::Uuid::new_v4().to_string(),
            frontend_port,
            port,
            conversations,
            projects,
            git,
            port_scan: Arc::new(PortScanCache::default()),
            resource_monitor: Arc::default(),
            lsp_sessions: LspRegistry::new(),
            lsp_crashes: CrashTracker::new(),
            mesh,
            plugins,
            schedules,
            push,
            fallback_palette: crate::domain::terminal::alacritty_config::AnsiPalette {
                black: Some("#1a1b1d".to_string()),
                red: Some("#ec707b".to_string()),
                green: Some("#8bcf67".to_string()),
                yellow: Some("#e2b64d".to_string()),
                blue: Some("#6d9bec".to_string()),
                magenta: Some("#de7ca7".to_string()),
                cyan: Some("#52bfd0".to_string()),
                white: Some("#c6c8cc".to_string()),
            },
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The service `main` starts, its files in `dir`.
    async fn server(dir: &std::path::Path) -> AppState {
        let pool = SqlitePool::connect("sqlite::memory:").await.unwrap();
        AppState::for_server()
            .read_pool(pool.clone())
            .write_pool(pool)
            .db_path(dir.join("test.db").to_string_lossy().into_owned())
            .auth_token("test-token".to_string())
            .frontend_port(1420)
            .port(5005)
            .remote(Arc::new(RemoteController::new(RemoteConfig {
                renderer_dir: None,
                remote_port: 0,
                data_dir: dir.to_path_buf(),
            })))
            .remote_data_dir(dir)
            .node(Arc::new(
                crate::domain::mesh::MeshSelf::builder()
                    .node_file(dir.join("node.json"))
                    .headless(false)
                    .cadencr_version(env!("CARGO_PKG_VERSION").to_string())
                    .build(),
            ))
            .build()
    }

    /// Two `u16`s: swapped, tab backends would call the renderer, and its
    /// pages could not open the plugin socket.
    #[tokio::test]
    async fn the_server_ports_reach_the_plugins_each_in_its_place() {
        let dir = tempfile::tempdir().unwrap();
        let state = server(dir.path()).await;
        assert_eq!((state.port, state.plugins.port), (5005, 5005));
        assert_eq!(
            (state.frontend_port, state.plugins.frontend_port),
            (1420, 1420)
        );
    }

    /// The agents domain does not know the usage limits it makes stale: the
    /// service links the two, in both of its constructors.
    #[tokio::test]
    async fn a_profile_changed_in_the_agents_domain_is_announced() {
        let dir = tempfile::tempdir().unwrap();
        let pool = SqlitePool::connect_lazy("sqlite::memory:").unwrap();
        for state in [server(dir.path()).await, AppState::with_pool(pool)] {
            let mut changes = state.schedules.quotas.subscribe();
            state.agents.account_changed("fake", Some("work"));
            assert_eq!(
                changes.try_recv().unwrap().provider.as_deref(),
                Some("fake")
            );
        }
    }
}
