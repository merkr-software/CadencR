use std::sync::{Arc, RwLock};

use reqwest::Url;
use sqlx::SqlitePool;
use tokio::sync::broadcast;

use crate::domain::custom_actions::run_registry::CustomActionRunRegistry;
use crate::domain::editor::watcher::EditorWatchers;
use crate::domain::feature_events::FeatureEventBroadcaster;
use crate::domain::features::run_registry::FeatureRunRegistry;
use crate::domain::gate_registry::GateRegistry;
use crate::domain::git::forge::{
    ForgeActivityTracker, ForgeAuthStore, ForgeHttp, ForgeStatusCache, PrStatusSnapshot,
};
use crate::domain::git::mutation_guard::GitMutationGuard;
use crate::domain::git::push_sessions::PushSessionRegistry;
use crate::domain::git::watcher::GitWatcherRegistry;
use crate::domain::imports::jobs::ImportJobRegistry;
use crate::domain::lsp::lifecycle::CrashTracker;
use crate::domain::lsp::LspRegistry;
use crate::domain::maintenance::StorageMaintenanceBroadcaster;
use crate::domain::mcp::loopback::is_loopback_host;
use crate::domain::neovim::NeovimManager;
use crate::domain::ports::cache::PortScanCache;
use crate::domain::push::PushNotifier;
use crate::domain::schedules::models::ScheduleRanEvent;
use crate::domain::session_status::SessionStatusBroadcaster;
use crate::domain::terminal::service::PtyManager;
use crate::domain::ui_asks::UiAskRegistry;
use crate::domain::workflow::worktree::WorktreeSetupRegistry;
use crate::domain::ws_session::persistence_health::SessionPersistenceHealth;
use crate::domain::ws_session::runtime::{turns::ActiveTurnRegistry, SessionRuntimeRegistry};
use crate::domain::ws_session::sender_registry::WsFeatureSenderRegistry;
use crate::domain::ws_session::user_shell_runs::UserShellRunRegistry;
use crate::remote::{RemoteConfig, RemoteController};

pub const BROWSER_BRIDGE_URL_ENV: &str = "CADENCR_BROWSER_BRIDGE_URL";
pub const BROWSER_BRIDGE_TOKEN_ENV: &str = "CADENCR_BROWSER_BRIDGE_TOKEN";

#[derive(Clone, Debug)]
pub struct BrowserBridgeConfig {
    pub url: String,
    pub token: String,
}

impl BrowserBridgeConfig {
    pub fn from_raw(url: &str, token: &str) -> Result<Self, String> {
        let parsed =
            Url::parse(url.trim()).map_err(|_| "Browser bridge URL is invalid".to_string())?;
        if parsed.scheme() != "http" || !is_loopback_host(parsed.host_str()) {
            return Err("Browser bridge URL must be an HTTP loopback URL".to_string());
        }
        let token = token.trim().to_string();
        if token.is_empty() {
            return Err("Browser bridge token is required".to_string());
        }
        Ok(Self {
            url: parsed.to_string(),
            token,
        })
    }

    pub fn from_env() -> Option<Self> {
        let url = std::env::var(BROWSER_BRIDGE_URL_ENV).ok()?;
        let token = std::env::var(BROWSER_BRIDGE_TOKEN_ENV).ok()?;
        // The messages name the problem, never the token.
        Self::from_raw(&url, &token)
            .inspect_err(|error| {
                tracing::warn!(%error, "ignoring the browser bridge configured in the environment");
            })
            .ok()
    }

    pub fn as_env(&self) -> [(String, String); 2] {
        [
            (BROWSER_BRIDGE_URL_ENV.to_string(), self.url.clone()),
            (BROWSER_BRIDGE_TOKEN_ENV.to_string(), self.token.clone()),
        ]
    }
}

#[derive(Clone)]
pub struct AppState {
    /// Read-only pool (max 4 connections, query_only pragma)
    pub read_pool: SqlitePool,
    /// Read-write pool (max 1 connection, serializes writes)
    pub write_pool: SqlitePool,
    /// SQLite database path used by Cadencr-owned MCP stdio subprocesses.
    pub db_path: String,
    /// Loopback desktop Browser bridge credentials used by Cadencr Browser MCP
    /// subprocesses. In packaged builds this is also supplied via env at
    /// service spawn; dev runs register it after the independently-started
    /// service is reachable.
    pub browser_bridge: Arc<RwLock<Option<BrowserBridgeConfig>>>,
    /// Maximum number of parallel agents. Defaults to 3.
    /// Overridden by CADENCR_MAX_PARALLEL env var.
    #[allow(dead_code)]
    pub max_parallel_agents: usize,
    /// Agent timeout in minutes. Defaults to 30.
    /// Overridden by CADENCR_AGENT_TIMEOUT_MINUTES env var.
    #[allow(dead_code)]
    pub agent_timeout_minutes: u64,
    /// Single source of truth for live agent status changes (per-session,
    /// 3-value enum). Every status mutation goes through this broadcaster;
    /// it stamps a monotonic `seq` on every event so the frontend can
    /// reject out-of-order updates and stale snapshots. See
    /// `domain::session_status` for the wire format and rules.
    pub session_status_tx: SessionStatusBroadcaster,
    /// Global feature-lifecycle broadcast (create/delete/archive). Every
    /// connected client subscribes once so a conversation created on one
    /// device shows up on the others without a manual refresh.
    pub feature_events_tx: FeatureEventBroadcaster,
    /// Global "a schedule ran" broadcast. Subscribed once per client: a
    /// schedule fires on the server's clock, into a conversation nobody need
    /// have open, so nothing else tells the sidebar its rules moved.
    pub schedule_events_tx: broadcast::Sender<ScheduleRanEvent>,
    /// PTY lifecycle manager for terminal sessions.
    pub pty_manager: PtyManager,
    /// Neovim RPC manager (stub — RPC surface removed; awaiting PTY migration).
    pub neovim_manager: NeovimManager,
    /// Broadcast when a settings JSON file changes on disk (our own writes or an
    /// external editor). Drives the frontend to re-fetch settings live.
    pub settings_events_tx: broadcast::Sender<crate::domain::settings_store::SettingsChangeEvent>,
    /// Broadcast when a user theme's `theme.json` changes on disk. Drives the
    /// live preview: the frontend re-fetches and re-injects the theme's tokens
    /// while the user edits the file.
    pub theme_events_tx: broadcast::Sender<crate::domain::themes::ThemesChangeEvent>,
    /// Broadcast when a custom tab's `tab.json`, icon or `dist/` changes on
    /// disk. Drives live reload of open tab instances.
    pub plugin_tab_events_tx: broadcast::Sender<crate::domain::plugin_tabs::PluginTabChangedEvent>,
    /// Broadcast when a session's queued-prompt list changes (bare ping).
    pub prompt_queue_events_tx:
        broadcast::Sender<crate::domain::prompt_queue::PromptQueueChangedEvent>,
    /// In-memory plugin tokens of live custom tab instances (never persisted).
    pub plugin_tab_grants: crate::domain::plugin_tabs::grants::GrantStore,
    /// The commands custom tabs ran, for their Activity dialog (memory only).
    pub plugin_tab_activity: crate::domain::plugin_tabs::activity::ActivityLog,
    /// Custom tabs' native backend processes.
    pub plugin_tab_backends: crate::domain::plugin_tabs::backend::BackendSupervisor,
    /// Open custom tab instances (presence leases); a backend stops with its tab.
    pub plugin_tab_presence: crate::domain::plugin_tabs::presence::PresenceStore,
    /// Broadcast when `alacritty.toml` changes on disk. Drives the frontend
    /// to re-fetch `GET /api/terminal/alacritty-config` live.
    pub alacritty_config_events_tx:
        broadcast::Sender<crate::domain::terminal::alacritty_config::AlacrittyConfigChangedEvent>,
    /// Broadcast when a remote device opens its first live socket. Subscribed
    /// host clients turn this into a "device connected" toast. Emitted once per
    /// device-connection (deduped at the live-session registry), not per socket.
    pub remote_events_tx: broadcast::Sender<crate::domain::remote::models::RemoteConnectedEvent>,
    /// User-visible lifecycle for first-run optimization and later cleanup.
    /// Every app client subscribes so long-running work has explicit progress.
    pub storage_maintenance_events_tx: StorageMaintenanceBroadcaster,
    /// Cached provider version checks and background provider updates.
    pub provider_updates: crate::domain::agents::updates::ProviderUpdateService,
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
    /// In-flight custom-action runs keyed by `run_id`, so a `cancel` request can
    /// interrupt a running command (Ctrl-C) even after the triggering UI closes.
    pub custom_action_runs: Arc<CustomActionRunRegistry>,
    /// Broadcast when an action or one of its runs changes (bare hint).
    pub custom_action_events_tx: crate::domain::custom_actions::events::CustomActionEventSender,
    /// Per-worktree filesystem watchers driving real-time `git.status`
    /// envelopes. Refcounted by WS subscriptions; see `domain::git::watcher`.
    pub git_watcher: Arc<GitWatcherRegistry>,
    /// Process-wide PR/MR detection cache, populated by the forge poller and
    /// read by both the sidebar bootstrap endpoint and on-demand PR routes.
    pub forge_status: Arc<ForgeStatusCache>,
    /// Last machine-wide listening-port scan, shared so concurrent sidebar
    /// pollers coalesce onto one `lsof` sweep.
    pub port_scan: Arc<PortScanCache>,
    /// Shared conditional-GET/rate-limit transport for all forge adapters.
    pub forge_http: Arc<ForgeHttp>,
    /// Owner-only token-file access for forge authentication.
    pub forge_auth: Arc<ForgeAuthStore>,
    /// Global PR-status updates. Every app WebSocket subscribes once so the
    /// sidebar receives status for features whose Git pane was never opened.
    pub forge_events_tx: broadcast::Sender<PrStatusSnapshot>,
    /// Tracks focused/visible app sockets so background forge polling can pause.
    pub forge_activity: Arc<ForgeActivityTracker>,
    /// Single-flight owner for foreground Git mutations, keyed by canonical
    /// worktree path. Index, stash, and update-branch handlers share it.
    #[allow(dead_code)] // Phase 0 ownership boundary; mutation handlers arrive later.
    pub git_mutations: Arc<GitMutationGuard>,
    /// Active `git push` sessions keyed by feature_id. Lets the
    /// `POST /api/git/push-input` handler route user-typed bytes
    /// (passphrase, `yes`/`no`) into the push's PTY stdin while it's
    /// running. See `domain::git::push_sessions`.
    pub push_sessions: Arc<PushSessionRegistry>,
    /// Maps feature_id → active WS senders. Lets HTTP handlers push WS
    /// envelopes (e.g. auto-naming events) without holding a socket ref.
    pub ws_feature_senders: WsFeatureSenderRegistry,
    /// Logical turn generation and interruption identity for each runtime.
    /// Resolves the service-owned cell for cross-client controls.
    pub active_turns: Arc<ActiveTurnRegistry>,
    /// Latest transcript durability transitions, shared by all viewers.
    pub persistence_health: Arc<SessionPersistenceHealth>,
    /// In-flight Cadencr-managed `!` commands, keyed by agent session.
    pub user_shell_runs: Arc<UserShellRunRegistry>,
    /// In-flight worktree setup commands and recovery claims, keyed by feature.
    /// Active permits order reconnect replay against terminal setup events.
    pub worktree_setup_runs: WorktreeSetupRegistry,
    /// Process-global pending gate registry. Both human WebSocket responses and
    /// MCP parent responses atomically claim the same entry, so first answer wins.
    pub pending_gates: Arc<GateRegistry>,
    /// Interactive UI asks agents wait on (`project_ask_ui`), in memory only.
    pub ui_asks: Arc<UiAskRegistry>,
    /// Authoritative live runtime cell for each persisted session.
    pub(crate) session_runtimes: Arc<SessionRuntimeRegistry>,
    /// Active explicit auto-rename requests keyed by feature_id. Prevents
    /// duplicate model runs racing to update the same title.
    pub auto_name_runs: Arc<FeatureRunRegistry>,
    /// The archive cleanup running for a conversation (`features::archive_cleanup`).
    /// Unarchiving cancels it between two steps.
    pub archive_cleanup_runs: Arc<FeatureRunRegistry>,
    /// The folder change running for a project (`projects::relocation`),
    /// keyed by project id: one at a time per project.
    pub project_relocations: Arc<FeatureRunRegistry>,
    /// Pending LSP session reservations. The renderer POSTs
    /// `/api/lsp/sessions` to reserve, then upgrades
    /// `/api/lsp/sessions/{id}/connect`; this map is the bridge between the
    /// two requests. See `domain::lsp`.
    pub lsp_sessions: Arc<LspRegistry>,
    /// Per-`(workspace, language)` crash backoff. Stops a misconfigured
    /// language server from being relaunched on every WS reconnect. See
    /// `domain::lsp::lifecycle`.
    pub lsp_crashes: Arc<CrashTracker>,
    /// In-flight import-conversation jobs (`POST /api/imports/...`).
    /// Polled by the frontend via `GET /api/imports/jobs/{id}`. Not
    /// persisted: a service restart drops jobs, which is fine because
    /// already-imported sessions are skipped on re-run.
    pub import_jobs: ImportJobRegistry,
    /// In-flight and recent `POST /api/projects/clone` jobs.
    pub clone_jobs: crate::domain::projects::clone::jobs::CloneJobRegistry,
    /// Shares the origin refresh passes that `by-origin` and clone lookups
    /// start on a miss.
    pub project_origins: crate::domain::projects::origin::OriginRefresher,
    /// Lifecycle owner for the optional remote-access TLS listener. Shared
    /// (`Arc`) and interior-mutable; the loopback server is unaffected.
    pub remote: Arc<RemoteController>,
    /// This machine as a mesh node: identity, row and capabilities.
    pub mesh: Arc<crate::domain::mesh::MeshSelf>,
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
    /// Read max_parallel_agents from CADENCR_MAX_PARALLEL env var, defaulting to 3.
    pub fn max_parallel_from_env() -> usize {
        std::env::var("CADENCR_MAX_PARALLEL")
            .ok()
            .and_then(|v| v.parse::<usize>().ok())
            .unwrap_or(3)
    }

    /// Read agent_timeout_minutes from CADENCR_AGENT_TIMEOUT_MINUTES env var, defaulting to 30.
    pub fn agent_timeout_minutes_from_env() -> u64 {
        std::env::var("CADENCR_AGENT_TIMEOUT_MINUTES")
            .ok()
            .and_then(|v| v.parse::<u64>().ok())
            .unwrap_or(30)
    }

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
        mesh: Arc<crate::domain::mesh::MeshSelf>,
    ) -> Self {
        let (session_status_tx, _) = broadcast::channel(64);
        let (feature_events_tx, _) = broadcast::channel(64);
        let (schedule_events_tx, _) = broadcast::channel(64);
        let (settings_events_tx, _) = broadcast::channel(16);
        let (theme_events_tx, _) = broadcast::channel(16);
        let (plugin_tab_events_tx, _) = broadcast::channel(16);
        let (prompt_queue_events_tx, _) = broadcast::channel(32);
        let (custom_action_events_tx, _) = broadcast::channel(64);
        let (alacritty_config_events_tx, _) = broadcast::channel(16);
        let (remote_events_tx, _) = broadcast::channel(16);
        let storage_maintenance_events_tx = StorageMaintenanceBroadcaster::new(16);
        let (forge_events_tx, _) = broadcast::channel(64);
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
        let provider_updates =
            crate::domain::agents::updates::ProviderUpdateService::new(read_pool.clone());
        Self {
            read_pool: read_pool.clone(),
            write_pool,
            db_path,
            browser_bridge: Arc::new(RwLock::new(BrowserBridgeConfig::from_env())),
            max_parallel_agents: Self::max_parallel_from_env(),
            agent_timeout_minutes: Self::agent_timeout_minutes_from_env(),
            session_status_tx: SessionStatusBroadcaster::new(session_status_tx),
            feature_events_tx: FeatureEventBroadcaster::new(feature_events_tx),
            schedule_events_tx,
            pty_manager: pty_manager.clone(),
            neovim_manager: NeovimManager::new(pty_manager, read_pool),
            settings_events_tx,
            theme_events_tx,
            plugin_tab_events_tx,
            prompt_queue_events_tx,
            plugin_tab_grants: Default::default(),
            plugin_tab_activity: Default::default(),
            plugin_tab_backends: Default::default(),
            plugin_tab_presence: Default::default(),
            alacritty_config_events_tx,
            remote_events_tx,
            storage_maintenance_events_tx,
            provider_updates,
            editor_watchers: Arc::default(),
            auth_token,
            mcp_control_secret: uuid::Uuid::new_v4().to_string(),
            frontend_port,
            port,
            custom_action_runs: Arc::new(CustomActionRunRegistry::new()),
            custom_action_events_tx,
            git_watcher: Arc::new(GitWatcherRegistry::new()),
            forge_status: Arc::new(ForgeStatusCache::default()),
            port_scan: Arc::new(PortScanCache::default()),
            forge_http: Arc::new(ForgeHttp::default()),
            forge_auth: Arc::new(ForgeAuthStore::default()),
            forge_events_tx,
            forge_activity: Arc::new(ForgeActivityTracker::default()),
            git_mutations: Arc::new(GitMutationGuard::new()),
            push_sessions: Arc::new(PushSessionRegistry::new()),
            ws_feature_senders: WsFeatureSenderRegistry::new(),
            active_turns: Arc::new(ActiveTurnRegistry::new()),
            persistence_health: Arc::new(SessionPersistenceHealth::default()),
            user_shell_runs: Arc::new(UserShellRunRegistry::new()),
            worktree_setup_runs: WorktreeSetupRegistry::new(),
            pending_gates: Arc::new(GateRegistry::new()),
            ui_asks: Arc::new(UiAskRegistry::new()),
            session_runtimes: Arc::new(SessionRuntimeRegistry::new()),
            auto_name_runs: Arc::new(FeatureRunRegistry::new()),
            archive_cleanup_runs: Arc::new(FeatureRunRegistry::new()),
            project_relocations: Arc::new(FeatureRunRegistry::new()),
            lsp_sessions: LspRegistry::new(),
            lsp_crashes: CrashTracker::new(),
            import_jobs: ImportJobRegistry::new(),
            clone_jobs: crate::domain::projects::clone::jobs::CloneJobRegistry::new(),
            project_origins: crate::domain::projects::origin::OriginRefresher::new(),
            remote,
            mesh,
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

    /// Create an AppState for tests with a shared pool and default config.
    /// Intentionally not behind `#[cfg(test)]` so integration tests under
    /// `tests/` (which compile the crate as a library, *without* `cfg(test)`)
    /// can build it too. Production code never calls this — the
    /// `#[allow(dead_code)]` keeps the bin target's `-D dead-code` lint happy.
    #[allow(dead_code)]
    pub fn with_pool(pool: SqlitePool) -> Self {
        let (session_status_tx, _) = broadcast::channel(64);
        let (feature_events_tx, _) = broadcast::channel(64);
        let (schedule_events_tx, _) = broadcast::channel(64);
        let (settings_events_tx, _) = broadcast::channel(16);
        let (theme_events_tx, _) = broadcast::channel(16);
        let (plugin_tab_events_tx, _) = broadcast::channel(16);
        let (prompt_queue_events_tx, _) = broadcast::channel(32);
        let (custom_action_events_tx, _) = broadcast::channel(64);
        let (alacritty_config_events_tx, _) = broadcast::channel(16);
        let (remote_events_tx, _) = broadcast::channel(16);
        let storage_maintenance_events_tx = StorageMaintenanceBroadcaster::new(16);
        let (forge_events_tx, _) = broadcast::channel(64);
        let pty_manager = PtyManager::new();
        let provider_updates =
            crate::domain::agents::updates::ProviderUpdateService::new(pool.clone());
        Self {
            read_pool: pool.clone(),
            write_pool: pool.clone(),
            db_path: std::env::temp_dir()
                .join("cadencr-test.db")
                .to_string_lossy()
                .into_owned(),
            browser_bridge: Arc::new(RwLock::new(None)),
            max_parallel_agents: 3,
            agent_timeout_minutes: 30,
            session_status_tx: SessionStatusBroadcaster::new(session_status_tx),
            feature_events_tx: FeatureEventBroadcaster::new(feature_events_tx),
            schedule_events_tx,
            pty_manager: pty_manager.clone(),
            neovim_manager: NeovimManager::new(pty_manager, pool),
            settings_events_tx,
            theme_events_tx,
            plugin_tab_events_tx,
            prompt_queue_events_tx,
            plugin_tab_grants: Default::default(),
            plugin_tab_activity: Default::default(),
            plugin_tab_backends: Default::default(),
            plugin_tab_presence: Default::default(),
            alacritty_config_events_tx,
            remote_events_tx,
            storage_maintenance_events_tx,
            provider_updates,
            editor_watchers: Arc::default(),
            auth_token: "test-token".to_string(),
            mcp_control_secret: crate::domain::mcp::control_grant::TEST_MCP_CONTROL_SECRET
                .to_string(),
            frontend_port: 1420,
            port: 0,
            custom_action_runs: Arc::new(CustomActionRunRegistry::new()),
            custom_action_events_tx,
            git_watcher: Arc::new(GitWatcherRegistry::new()),
            forge_status: Arc::new(ForgeStatusCache::default()),
            port_scan: Arc::new(PortScanCache::default()),
            forge_http: Arc::new(ForgeHttp::default()),
            forge_auth: Arc::new(ForgeAuthStore::default()),
            forge_events_tx,
            forge_activity: Arc::new(ForgeActivityTracker::default()),
            git_mutations: Arc::new(GitMutationGuard::new()),
            push_sessions: Arc::new(PushSessionRegistry::new()),
            ws_feature_senders: WsFeatureSenderRegistry::new(),
            active_turns: Arc::new(ActiveTurnRegistry::new()),
            persistence_health: Arc::new(SessionPersistenceHealth::default()),
            user_shell_runs: Arc::new(UserShellRunRegistry::new()),
            worktree_setup_runs: WorktreeSetupRegistry::new(),
            pending_gates: Arc::new(GateRegistry::new()),
            ui_asks: Arc::new(UiAskRegistry::new()),
            session_runtimes: Arc::new(SessionRuntimeRegistry::new()),
            auto_name_runs: Arc::new(FeatureRunRegistry::new()),
            archive_cleanup_runs: Arc::new(FeatureRunRegistry::new()),
            project_relocations: Arc::new(FeatureRunRegistry::new()),
            lsp_sessions: LspRegistry::new(),
            lsp_crashes: CrashTracker::new(),
            import_jobs: ImportJobRegistry::new(),
            clone_jobs: crate::domain::projects::clone::jobs::CloneJobRegistry::new(),
            project_origins: crate::domain::projects::origin::OriginRefresher::new(),
            remote: Arc::new(RemoteController::new(RemoteConfig {
                renderer_dir: None,
                remote_port: 0,
                data_dir: std::env::temp_dir().join("cadencr-remote-test"),
            })),
            mesh: Arc::new(
                crate::domain::mesh::MeshSelf::builder()
                    .node_file(
                        std::env::temp_dir()
                            .join(format!("cadencr-test-node-{}.json", uuid::Uuid::new_v4())),
                    )
                    .headless(false)
                    .cadencr_version(env!("CARGO_PKG_VERSION").to_string())
                    .build(),
            ),
            push: Arc::new(PushNotifier::ephemeral()),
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

    pub fn set_browser_bridge(&self, config: BrowserBridgeConfig) -> Result<(), String> {
        let mut bridge = self
            .browser_bridge
            .write()
            .map_err(|_| "Browser bridge config lock is poisoned".to_string())?;
        *bridge = Some(config);
        Ok(())
    }

    pub fn browser_bridge_config(&self) -> Result<Option<BrowserBridgeConfig>, String> {
        self.browser_bridge
            .read()
            .map_err(|_| "Browser bridge config lock is poisoned".to_string())
            .map(|bridge| bridge.clone())
    }
}
