//! What the git domain keeps in memory while the service runs.

use std::sync::Arc;

use sqlx::SqlitePool;
use tokio::sync::broadcast;

use super::forge::{
    ForgeActivityTracker, ForgeAuthStore, ForgeHttp, ForgeStatusCache, PrCreationFlights,
    PrStatusSnapshot,
};
use super::mutation_guard::GitMutationGuard;
use super::push_sessions::PushSessionRegistry;
use super::watcher::GitWatcherRegistry;

/// Everything git works with; the service holds one. Cheap to clone: pools, channels and `Arc`s.
#[derive(Clone)]
pub struct GitState {
    /// Read-only pool, shared with the whole service.
    pub read_pool: SqlitePool,
    /// Read-write pool: one connection, which serializes the service's writes.
    pub write_pool: SqlitePool,
    /// Per-worktree filesystem watchers driving real-time `git.status`
    /// envelopes. Refcounted by WS subscriptions; see `super::watcher`.
    pub git_watcher: Arc<GitWatcherRegistry>,
    /// Process-wide PR/MR detection cache, populated by the forge poller and
    /// read by both the sidebar bootstrap endpoint and on-demand PR routes.
    pub forge_status: Arc<ForgeStatusCache>,
    /// Shared conditional-GET/rate-limit transport for all forge adapters.
    pub forge_http: Arc<ForgeHttp>,
    /// Owner-only token-file access for forge authentication.
    pub forge_auth: Arc<ForgeAuthStore>,
    /// Proposals being opened: a second request for a branch joins the first.
    pub pr_creations: Arc<PrCreationFlights>,
    /// Global PR-status updates. Every app WebSocket subscribes once so the
    /// sidebar receives status for features whose Git pane was never opened.
    pub forge_events_tx: broadcast::Sender<PrStatusSnapshot>,
    /// Tracks focused/visible app sockets so background forge polling can pause.
    pub forge_activity: Arc<ForgeActivityTracker>,
    /// Single-flight owner for foreground Git mutations, keyed by canonical
    /// worktree path. Index, stash, and update-branch handlers share it.
    pub git_mutations: Arc<GitMutationGuard>,
    /// Active `git push` sessions keyed by feature_id. Lets the
    /// `POST /api/git/push-input` handler route user-typed bytes
    /// (passphrase, `yes`/`no`) into the push's PTY stdin while it's
    /// running. See `super::push_sessions`.
    pub push_sessions: Arc<PushSessionRegistry>,
}

#[bon::bon]
impl GitState {
    /// A builder because the two pools swap positionally.
    #[builder(finish_fn = build)]
    pub fn new(read_pool: SqlitePool, write_pool: SqlitePool) -> Self {
        Self {
            read_pool,
            write_pool,
            git_watcher: Arc::new(GitWatcherRegistry::new()),
            forge_status: Arc::default(),
            forge_http: Arc::default(),
            forge_auth: Arc::default(),
            pr_creations: Arc::default(),
            forge_events_tx: broadcast::channel(64).0,
            forge_activity: Arc::default(),
            git_mutations: Arc::new(GitMutationGuard::new()),
            push_sessions: Arc::new(PushSessionRegistry::new()),
        }
    }

    /// One pool for reads and writes, as tests use.
    #[cfg(test)]
    pub fn with_pool(pool: SqlitePool) -> Self {
        Self::builder()
            .read_pool(pool.clone())
            .write_pool(pool)
            .build()
    }
}
