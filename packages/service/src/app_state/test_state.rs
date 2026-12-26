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
        let storage_maintenance_events_tx = StorageMaintenanceBroadcaster::new(16);
        let git = GitState::builder()
            .read_pool(pool.clone())
            .write_pool(pool.clone())
            .build();
        let projects = ProjectsState::builder()
            .read_pool(pool.clone())
            .write_pool(pool.clone())
            .git(git.clone())
            .build();
        let conversations = ConversationsState::builder()
            .read_pool(pool.clone())
            .write_pool(pool.clone())
            .db_path(
                std::env::temp_dir()
                    .join("cadencr-test.db")
                    .to_string_lossy()
                    .into_owned(),
            )
            .projects(projects.clone())
            .build();
        let node = Arc::new(
            crate::domain::mesh::MeshSelf::builder()
                .node_file(
                    std::env::temp_dir()
                        .join(format!("cadencr-test-node-{}.json", uuid::Uuid::new_v4())),
                )
                .headless(false)
                .cadencr_version(env!("CARGO_PKG_VERSION").to_string())
                .build(),
        );
        let remote = Arc::new(RemoteController::new(RemoteConfig {
            renderer_dir: None,
            remote_port: 0,
            data_dir: std::env::temp_dir().join("cadencr-remote-test"),
        }));
        let mesh = MeshState::builder()
            .read_pool(pool.clone())
            .write_pool(pool.clone())
            .projects(projects.clone())
            .conversations(conversations.clone())
            .node(node)
            .remote(remote)
            .build();
        let plugins = PluginsState::builder()
            .read_pool(pool.clone())
            .write_pool(pool.clone())
            .projects(projects.clone())
            .conversations(conversations.clone())
            .port(0)
            .frontend_port(1420)
            .build();
        let schedules = SchedulesState::builder()
            .read_pool(pool.clone())
            .write_pool(pool.clone())
            .build();
        Self {
            read_pool: pool.clone(),
            write_pool: pool.clone(),
            browser_bridge: Arc::new(RwLock::new(None)),
            terminal: TerminalState::new(&conversations),
            storage_maintenance_events_tx,
            agents: AgentsState::builder()
                .read_pool(pool.clone())
                .write_pool(pool.clone())
                .on_account_change(schedules.quotas.account_listener())
                .build(),
            editor: EditorState::new(pool.clone()),
            auth_token: "test-token".to_string(),
            mcp_control_secret: crate::domain::mcp::control_grant::test_mcp_control_secret()
                .to_string(),
            frontend_port: 1420,
            port: 0,
            conversations,
            projects,
            git,
            mesh,
            plugins,
            schedules,
            push: Arc::new(PushNotifier::ephemeral()),
        }
    }

    /// The port this service answers on: `AppState` checks it against the
    /// `Host` header, plugins hand it to their backends.
    #[allow(dead_code)]
    pub fn set_port(&mut self, port: u16) {
        self.port = port;
        self.plugins.port = port;
    }
}
