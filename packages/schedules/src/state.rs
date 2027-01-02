//! What schedules and usage limits keep in memory while the service runs.

use std::ops::Deref;
use std::sync::Arc;

use axum::extract::FromRef;
use sqlx::SqlitePool;
use tokio::sync::broadcast;

use crate::pr_autopilot::PrAutopilots;
use crate::quotas::book::QuotaBook;
use crate::schedules::models::ScheduleRanEvent;
use cadencr_conversations::state::ConversationsContext;
use cadencr_mesh::state::MeshContext;
use cadencr_projects::state::ProjectsContext;

/// What schedules and usage limits own; the service holds one.
/// Cheap to clone: pools, a channel and an `Arc`.
#[derive(Clone)]
pub struct SchedulesState {
    /// Read-only pool, shared with the whole service.
    pub read_pool: SqlitePool,
    /// Read-write pool: one connection, which serializes the service's writes.
    pub write_pool: SqlitePool,
    /// Global "a schedule ran" broadcast. Subscribed once per client: a
    /// schedule fires on the server's clock, into a conversation nobody need
    /// have open, so nothing else tells the sidebar its rules moved.
    pub events_tx: broadcast::Sender<ScheduleRanEvent>,
    /// Usage limits of the user's provider accounts, as last read.
    pub quotas: Arc<QuotaBook>,
    /// The engine that looks after pull requests, and who listens to it.
    pub pr_autopilots: Arc<PrAutopilots>,
}

#[bon::bon]
impl SchedulesState {
    /// A builder because the two pools swap positionally.
    #[builder(finish_fn = build)]
    pub fn new(read_pool: SqlitePool, write_pool: SqlitePool) -> Self {
        Self {
            read_pool,
            write_pool,
            events_tx: broadcast::channel(64).0,
            quotas: Arc::default(),
            pr_autopilots: Arc::default(),
        }
    }

    /// The state around one database.
    #[cfg(any(test, feature = "test-support"))]
    pub fn quiet(pool: SqlitePool) -> Self {
        Self::builder()
            .read_pool(pool.clone())
            .write_pool(pool)
            .build()
    }
}

/// The state, with the domains a run goes through, each with the service
/// around it. Made on demand: the service holds the state, so a state holding
/// the service would keep both alive for ever.
#[derive(Clone)]
pub struct SchedulesContext {
    pub state: SchedulesState,
    /// Where a run creates its conversation, or runs its action.
    pub projects: ProjectsContext,
    /// Where a run delivers its prompt.
    pub conversations: ConversationsContext,
    /// Where a run for another machine is placed and queued.
    pub mesh: MeshContext,
}

impl SchedulesContext {
    /// The state around one database, in a service where nothing else runs.
    #[cfg(any(test, feature = "test-support"))]
    pub fn quiet(pool: SqlitePool) -> Self {
        use cadencr_conversations::host::test_support::QuietHost as QuietConversations;
        use cadencr_projects::host::test_support::QuietHost as QuietProjects;

        let mesh = MeshContext::quiet(pool.clone());
        Self {
            state: SchedulesState::quiet(pool),
            projects: ProjectsContext::new(mesh.projects.clone(), Arc::new(QuietProjects)),
            conversations: ConversationsContext::new(
                mesh.conversations.clone(),
                Arc::new(QuietConversations::default()),
            ),
            mesh,
        }
    }
}

impl Deref for SchedulesContext {
    type Target = SchedulesState;

    fn deref(&self) -> &SchedulesState {
        &self.state
    }
}

impl FromRef<SchedulesContext> for SchedulesState {
    fn from_ref(context: &SchedulesContext) -> Self {
        context.state.clone()
    }
}
