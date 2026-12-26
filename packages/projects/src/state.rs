//! What the projects domain keeps in memory while the service runs.

use std::ops::Deref;
use std::sync::Arc;

use axum::extract::FromRef;
use sqlx::SqlitePool;
use tokio::sync::broadcast;

use super::host::ProjectsHost;
use crate::custom_actions::events::CustomActionEventSender;
use crate::custom_actions::run_registry::CustomActionRunRegistry;
use crate::feature_events::FeatureEventBroadcaster;
use crate::features::run_registry::FeatureRunRegistry;
use crate::projects::clone::jobs::CloneJobRegistry;
use crate::projects::origin::OriginRefresher;
use crate::workflow::worktree::WorktreeSetupRegistry;
use cadencr_git::state::GitState;

/// Everything projects and conversations work with; the service holds one.
/// Cheap to clone: pools, channels and `Arc`s.
#[derive(Clone)]
pub struct ProjectsState {
    /// Read-only pool, shared with the whole service.
    pub read_pool: SqlitePool,
    /// Read-write pool: one connection, which serializes the service's writes.
    pub write_pool: SqlitePool,
    pub git: GitState,
    /// Global feature-lifecycle broadcast (create/delete/archive). Every
    /// connected client subscribes once so a conversation created on one
    /// device shows up on the others without a manual refresh.
    pub feature_events_tx: FeatureEventBroadcaster,
    /// In-flight custom-action runs keyed by `run_id`, so a `cancel` request can
    /// interrupt a running command (Ctrl-C) even after the triggering UI closes.
    pub custom_action_runs: Arc<CustomActionRunRegistry>,
    /// Broadcast when an action or one of its runs changes (bare hint).
    pub custom_action_events_tx: CustomActionEventSender,
    /// In-flight worktree setup commands and recovery claims, keyed by feature.
    /// Active permits order reconnect replay against terminal setup events.
    pub worktree_setup_runs: WorktreeSetupRegistry,
    /// The archive cleanup running for a conversation (`features::archive_cleanup`).
    /// Unarchiving cancels it between two steps.
    pub archive_cleanup_runs: Arc<FeatureRunRegistry>,
    /// The folder change running for a project (`projects::relocation`),
    /// keyed by project id: one at a time per project.
    pub project_relocations: Arc<FeatureRunRegistry>,
    /// In-flight and recent `POST /api/projects/clone` jobs.
    pub clone_jobs: CloneJobRegistry,
    /// Shares the origin refresh passes that `by-origin` and clone lookups
    /// start on a miss.
    pub project_origins: OriginRefresher,
}

#[bon::bon]
impl ProjectsState {
    /// A builder because the two pools swap positionally.
    #[builder(finish_fn = build)]
    pub fn new(read_pool: SqlitePool, write_pool: SqlitePool, git: GitState) -> Self {
        Self {
            read_pool,
            write_pool,
            git,
            feature_events_tx: FeatureEventBroadcaster::new(broadcast::channel(64).0),
            custom_action_runs: Arc::new(CustomActionRunRegistry::new()),
            custom_action_events_tx: broadcast::channel(64).0,
            worktree_setup_runs: WorktreeSetupRegistry::new(),
            archive_cleanup_runs: Arc::new(FeatureRunRegistry::new()),
            project_relocations: Arc::new(FeatureRunRegistry::new()),
            clone_jobs: CloneJobRegistry::new(),
            project_origins: OriginRefresher::new(),
        }
    }
}

/// The state, with the service around it: for what has effects beyond projects
/// and conversations. Made on demand: the service holds the state, so a state
/// holding the service would keep both alive for ever.
#[derive(Clone)]
pub struct ProjectsContext {
    pub state: ProjectsState,
    pub host: Arc<dyn ProjectsHost>,
}

impl ProjectsContext {
    pub fn new(state: ProjectsState, host: Arc<dyn ProjectsHost>) -> Self {
        Self { state, host }
    }

    /// The state around one database, in a service where nothing else runs.
    #[cfg(any(test, feature = "test-support"))]
    pub fn quiet(pool: SqlitePool) -> Self {
        let git = GitState::builder()
            .read_pool(pool.clone())
            .write_pool(pool.clone())
            .build();
        let state = ProjectsState::builder()
            .read_pool(pool.clone())
            .write_pool(pool)
            .git(git)
            .build();
        Self::new(state, Arc::new(super::host::test_support::QuietHost))
    }
}

impl Deref for ProjectsContext {
    type Target = ProjectsState;

    fn deref(&self) -> &ProjectsState {
        &self.state
    }
}

impl FromRef<ProjectsContext> for ProjectsState {
    fn from_ref(context: &ProjectsContext) -> Self {
        context.state.clone()
    }
}
