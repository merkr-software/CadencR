//! The state tests build around one database pool.

use super::*;

impl AppState {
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
        let (plugin_indicator_events_tx, _) = broadcast::channel(64);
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
            goal_events_tx: broadcast::channel(64).0,
            quotas: Arc::default(),
            pty_manager: pty_manager.clone(),
            neovim_manager: NeovimManager::new(pty_manager, pool),
            settings_events_tx,
            theme_events_tx,
            plugin_tab_events_tx,
            plugin_indicator_events_tx,
            prompt_queue_events_tx,
            plugin_tab_grants: Default::default(),
            plugin_tab_activity: Default::default(),
            plugin_tab_backends: Default::default(),
            plugin_page_processes: Default::default(),
            plugin_tab_presence: Default::default(),
            alacritty_config_events_tx,
            remote_events_tx,
            storage_maintenance_events_tx,
            provider_updates,
            editor_watchers: Arc::default(),
            auth_token: "test-token".to_string(),
            mcp_control_secret: crate::domain::mcp::control_grant::test_mcp_control_secret()
                .to_string(),
            frontend_port: 1420,
            port: 0,
            custom_action_runs: Arc::new(CustomActionRunRegistry::new()),
            custom_action_events_tx,
            git_watcher: Arc::new(GitWatcherRegistry::new()),
            forge_status: Arc::new(ForgeStatusCache::default()),
            port_scan: Arc::new(PortScanCache::default()),
            resource_monitor: Arc::default(),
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
}
