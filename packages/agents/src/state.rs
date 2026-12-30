//! What the agents domain keeps in memory while the service runs.

use std::sync::Arc;

use sqlx::SqlitePool;

use super::updates::ProviderUpdateService;
use crate::imports::{jobs::ImportJobRegistry, SeenWorktrees};

/// Told that a provider's selected profile changed (`None`) or that the named
/// one was edited or deleted: it may now sign in with another account.
pub type AccountListener = Arc<dyn Fn(&str, Option<&str>) + Send + Sync>;

/// Everything the agents domain works with; the service holds one. Cheap to
/// clone: pools and `Arc`s.
#[derive(Clone)]
pub struct AgentsState {
    /// Read-only pool, shared with the whole service.
    pub read_pool: SqlitePool,
    /// Read-write pool: one connection, which serializes the service's writes.
    pub write_pool: SqlitePool,
    /// Cached provider version checks and background provider updates.
    pub provider_updates: ProviderUpdateService,
    /// In-flight import-conversation jobs (`POST /api/imports/...`), polled via
    /// `GET /api/imports/jobs/{id}`. Not persisted: a restart drops them, which
    /// is fine because already-imported sessions are skipped on re-run.
    pub import_jobs: ImportJobRegistry,
    /// Where the conversations last offered for import ran, to say that a
    /// worktree was removed since.
    pub import_worktrees: SeenWorktrees,
    on_account_change: AccountListener,
}

#[bon::bon]
impl AgentsState {
    /// A builder because the two pools swap positionally.
    #[builder(finish_fn = build)]
    pub fn new(
        read_pool: SqlitePool,
        write_pool: SqlitePool,
        on_account_change: AccountListener,
    ) -> Self {
        Self {
            read_pool,
            write_pool,
            provider_updates: ProviderUpdateService::default(),
            import_jobs: ImportJobRegistry::new(),
            import_worktrees: SeenWorktrees::default(),
            on_account_change,
        }
    }

    /// The provider's selected profile changed, or `edited` did.
    pub fn account_changed(&self, provider: &str, edited: Option<&str>) {
        (self.on_account_change)(provider, edited);
    }
}
