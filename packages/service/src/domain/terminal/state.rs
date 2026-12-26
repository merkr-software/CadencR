//! What terminals, the built-in Neovim and the readings of conversations'
//! processes keep in memory while the service runs.

use std::sync::Arc;

use sqlx::SqlitePool;
use tokio::sync::broadcast;

use super::alacritty_config::AlacrittyConfigChangedEvent;
use super::service::PtyManager;
use crate::domain::neovim::NeovimManager;
use crate::domain::ports::cache::PortScanCache;
use crate::domain::resources::monitor::ResourceMonitor;
use cadencr_conversations::state::ConversationsState;
use cadencr_conversations::ws_session::handler::ActiveTurnRegistry;

/// Everything the terminal domain works with; the service holds one.
/// Cheap to clone: a pool, a channel and `Arc`s.
#[derive(Clone)]
pub struct TerminalState {
    /// Read-only pool, shared with the whole service: this domain writes no row.
    pub(crate) read_pool: SqlitePool,
    /// Every PTY of the service: the terminals and the built-in Neovim.
    pub pty_manager: PtyManager,
    /// One Neovim per conversation that opened it, running in `pty_manager`.
    pub neovim_manager: NeovimManager,
    /// Broadcast when `alacritty.toml` changes on disk. Drives the frontend
    /// to re-fetch `GET /api/terminal/alacritty-config` live.
    pub alacritty_config_events_tx: broadcast::Sender<AlacrittyConfigChangedEvent>,
    /// The running agents, whose processes hold ports and use CPU and memory
    /// for their conversation.
    pub(crate) active_turns: Arc<ActiveTurnRegistry>,
    /// Last machine-wide listening-port scan, shared so concurrent sidebar
    /// pollers coalesce onto one `lsof` sweep.
    pub(crate) port_scan: Arc<PortScanCache>,
    /// Last CPU and memory measurement of the conversations' processes, which
    /// the next one is compared with. Shared so every client reads one report.
    pub(crate) resource_monitor: Arc<ResourceMonitor>,
}

impl TerminalState {
    /// Terminals next to these conversations: the same database, and the agents
    /// they run.
    pub fn new(conversations: &ConversationsState) -> Self {
        let read_pool = conversations.read_pool.clone();
        let pty_manager = PtyManager::new();
        Self {
            neovim_manager: NeovimManager::new(pty_manager.clone(), read_pool.clone()),
            pty_manager,
            read_pool,
            alacritty_config_events_tx: broadcast::channel(16).0,
            active_turns: conversations.active_turns.clone(),
            port_scan: Arc::default(),
            resource_monitor: Arc::default(),
        }
    }

    /// The state around one database, in a service where nothing else runs.
    #[cfg(test)]
    pub fn quiet(pool: SqlitePool) -> Self {
        Self::new(&cadencr_conversations::state::ConversationsContext::quiet(pool).state)
    }
}
