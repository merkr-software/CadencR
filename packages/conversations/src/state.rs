//! What the conversations domain keeps in memory while the service runs.

use std::ops::Deref;
use std::sync::Arc;

use axum::extract::FromRef;
use sqlx::SqlitePool;
use tokio::sync::broadcast;

use super::host::ConversationsHost;
use crate::gate_registry::GateRegistry;
use crate::goals::models::GoalChangedEvent;
use crate::prompt_queue::PromptQueueChangedEvent;
use crate::session_status::SessionStatusBroadcaster;
use crate::ui_asks::UiAskRegistry;
use crate::ws_session::handler::ActiveTurnRegistry;
use crate::ws_session::persistence_health::SessionPersistenceHealth;
use crate::ws_session::runtime::registry::SessionRuntimeRegistry;
use crate::ws_session::sender_registry::WsFeatureSenderRegistry;
use crate::ws_session::user_shell_runs::UserShellRunRegistry;
use cadencr_projects::features::run_registry::FeatureRunRegistry;
use cadencr_projects::state::ProjectsState;

/// Everything a conversation works with; the service holds one.
/// Cheap to clone: pools, channels and `Arc`s.
#[derive(Clone)]
pub struct ConversationsState {
    /// Read-only pool, shared with the whole service.
    pub read_pool: SqlitePool,
    /// Read-write pool: one connection, which serializes the service's writes.
    pub write_pool: SqlitePool,
    /// SQLite database path used by Cadencr-owned MCP stdio subprocesses.
    pub db_path: String,
    pub projects: ProjectsState,
    /// Single source of truth for live agent status changes (per-session,
    /// 3-value enum). Every status mutation goes through this broadcaster;
    /// it stamps a monotonic `seq` on every event so the frontend can
    /// reject out-of-order updates and stale snapshots. See
    /// `session_status` for the wire format and rules.
    pub session_status_tx: SessionStatusBroadcaster,
    /// A session's goal changed: its state, its figures, or it is gone.
    pub goal_events_tx: broadcast::Sender<GoalChangedEvent>,
    /// Broadcast when a session's queued-prompt list changes (bare ping).
    pub prompt_queue_events_tx: broadcast::Sender<PromptQueueChangedEvent>,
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
    /// Process-global pending gate registry. Both human WebSocket responses and
    /// MCP parent responses atomically claim the same entry, so first answer wins.
    pub pending_gates: Arc<GateRegistry>,
    /// Interactive UI asks agents wait on (`project_ask_ui`), in memory only.
    pub ui_asks: Arc<UiAskRegistry>,
    /// Authoritative live runtime cell for each persisted session.
    pub session_runtimes: Arc<SessionRuntimeRegistry>,
    /// Active explicit auto-rename requests keyed by feature_id. Prevents
    /// duplicate model runs racing to update the same title.
    pub auto_name_runs: Arc<FeatureRunRegistry>,
}

#[bon::bon]
impl ConversationsState {
    /// A builder because the two pools swap positionally.
    #[builder(finish_fn = build)]
    pub fn new(
        read_pool: SqlitePool,
        write_pool: SqlitePool,
        db_path: String,
        projects: ProjectsState,
    ) -> Self {
        Self {
            read_pool,
            write_pool,
            db_path,
            projects,
            session_status_tx: SessionStatusBroadcaster::new(broadcast::channel(64).0),
            goal_events_tx: broadcast::channel(64).0,
            prompt_queue_events_tx: broadcast::channel(32).0,
            ws_feature_senders: WsFeatureSenderRegistry::new(),
            active_turns: Arc::new(ActiveTurnRegistry::new()),
            persistence_health: Arc::new(SessionPersistenceHealth::default()),
            user_shell_runs: Arc::new(UserShellRunRegistry::new()),
            pending_gates: Arc::new(GateRegistry::new()),
            ui_asks: Arc::new(UiAskRegistry::new()),
            session_runtimes: Arc::new(SessionRuntimeRegistry::new()),
            auto_name_runs: Arc::new(FeatureRunRegistry::new()),
        }
    }
}

/// The state, with the service around it. Made on demand: the service holds the
/// state, so a state holding the service would keep both alive for ever.
#[derive(Clone)]
pub struct ConversationsContext {
    pub state: ConversationsState,
    pub host: Arc<dyn ConversationsHost>,
}

impl ConversationsContext {
    pub fn new(state: ConversationsState, host: Arc<dyn ConversationsHost>) -> Self {
        Self { state, host }
    }

    /// The state around one database, in a service where nothing else runs.
    #[cfg(any(test, feature = "test-support"))]
    pub fn quiet(pool: SqlitePool) -> Self {
        Self::hosted_by(super::host::test_support::QuietHost::default(), pool)
    }

    /// The same, with somebody waiting for every answer, and the host to ask
    /// what it was told.
    #[cfg(any(test, feature = "test-support"))]
    pub fn watched(pool: SqlitePool) -> (Self, super::host::test_support::QuietHost) {
        let host = super::host::test_support::QuietHost::awaiting_replies();
        (Self::hosted_by(host.clone(), pool), host)
    }

    #[cfg(any(test, feature = "test-support"))]
    fn hosted_by(host: super::host::test_support::QuietHost, pool: SqlitePool) -> Self {
        let projects = cadencr_projects::state::ProjectsContext::quiet(pool.clone()).state;
        let state = ConversationsState::builder()
            .read_pool(pool.clone())
            .write_pool(pool)
            .db_path(":memory:".to_string())
            .projects(projects)
            .build();
        Self::new(state, Arc::new(host))
    }
}

impl Deref for ConversationsContext {
    type Target = ConversationsState;

    fn deref(&self) -> &ConversationsState {
        &self.state
    }
}

impl FromRef<ConversationsContext> for ConversationsState {
    fn from_ref(context: &ConversationsContext) -> Self {
        context.state.clone()
    }
}
