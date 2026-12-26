//! What plugins keep in memory while the service runs.

use sqlx::SqlitePool;
use tokio::sync::broadcast;

use crate::domain::git::state::GitState;
use crate::domain::plugin_tabs::activity::ActivityLog;
use crate::domain::plugin_tabs::backend::BackendSupervisor;
use crate::domain::plugin_tabs::grants::GrantStore;
use crate::domain::plugin_tabs::indicators::IndicatorEvents;
use crate::domain::plugin_tabs::presence::PresenceStore;
use crate::domain::plugin_tabs::processes::ProcessStore;
use crate::domain::plugin_tabs::PluginTabChangedEvent;
use crate::domain::themes::ThemesChangeEvent;
use cadencr_conversations::state::ConversationsState;
use cadencr_projects::state::ProjectsState;

/// Everything custom tabs, pages and themes work with; the service holds one.
/// Cheap to clone: pools, channels and `Arc`s.
#[derive(Clone)]
pub struct PluginsState {
    /// Read-only pool, shared with the whole service.
    pub read_pool: SqlitePool,
    /// Read-write pool: one connection, which serializes the service's writes.
    pub write_pool: SqlitePool,
    pub git: GitState,
    pub projects: ProjectsState,
    pub conversations: ConversationsState,
    /// The port tabs' native backends call the service back on.
    pub port: u16,
    /// Frontend dev server port, whose pages may open the plugin socket.
    pub frontend_port: u16,
    /// Broadcast when a user theme's `theme.json` changes on disk. Drives the
    /// live preview: the frontend re-fetches and re-injects the theme's tokens
    /// while the user edits the file.
    pub theme_events_tx: broadcast::Sender<ThemesChangeEvent>,
    /// Broadcast when a custom tab's `tab.json`, icon or `dist/` changes on
    /// disk. Drives live reload of open tab instances.
    pub tab_events_tx: broadcast::Sender<PluginTabChangedEvent>,
    /// Broadcast when a custom tab sets or clears its indicators.
    pub indicator_events_tx: IndicatorEvents,
    /// In-memory plugin tokens of live custom tab instances (never persisted).
    pub grants: GrantStore,
    /// The commands custom tabs ran, for their Activity dialog (memory only).
    pub activity: ActivityLog,
    /// Custom tabs' native backend processes.
    pub backends: BackendSupervisor,
    /// The commands custom pages keep running.
    pub page_processes: ProcessStore,
    /// Open custom tab instances (presence leases); a backend stops with its tab.
    pub presence: PresenceStore,
}

#[bon::bon]
impl PluginsState {
    /// A builder because the pools and the ports swap positionally.
    #[builder(finish_fn = build)]
    pub fn new(
        read_pool: SqlitePool,
        write_pool: SqlitePool,
        git: GitState,
        projects: ProjectsState,
        conversations: ConversationsState,
        port: u16,
        frontend_port: u16,
    ) -> Self {
        Self {
            read_pool,
            write_pool,
            git,
            projects,
            conversations,
            port,
            frontend_port,
            theme_events_tx: broadcast::channel(16).0,
            tab_events_tx: broadcast::channel(16).0,
            indicator_events_tx: broadcast::channel(64).0,
            grants: Default::default(),
            activity: Default::default(),
            backends: Default::default(),
            page_processes: Default::default(),
            presence: Default::default(),
        }
    }

    /// The state around one database, in a service where nothing else runs.
    #[cfg(test)]
    pub fn quiet(pool: SqlitePool) -> Self {
        let conversations =
            cadencr_conversations::state::ConversationsContext::quiet(pool.clone()).state;
        Self::builder()
            .read_pool(pool.clone())
            .write_pool(pool)
            .git(conversations.projects.git.clone())
            .projects(conversations.projects.clone())
            .conversations(conversations)
            .port(0)
            .frontend_port(1420)
            .build()
    }
}
