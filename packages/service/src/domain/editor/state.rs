//! What the editor and its language servers keep in memory while the service
//! runs.

use std::sync::Arc;

use sqlx::SqlitePool;

use super::watcher::EditorWatchers;
use crate::domain::lsp::lifecycle::CrashTracker;
use crate::domain::lsp::LspRegistry;

/// Everything the editor and the language servers work with; the service holds
/// one. Cheap to clone: a pool and `Arc`s.
#[derive(Clone)]
pub struct EditorState {
    /// Read-only pool, shared with the whole service: the editor looks up where
    /// a project is, and writes files only.
    pub read_pool: SqlitePool,
    /// Per-client editor file-watcher subscriptions.
    pub watchers: Arc<EditorWatchers>,
    /// Pending LSP session reservations. The renderer POSTs
    /// `/api/lsp/sessions` to reserve, then upgrades
    /// `/api/lsp/sessions/{id}/connect`; this map is the bridge between the
    /// two requests.
    pub lsp_sessions: Arc<LspRegistry>,
    /// Per-`(workspace, language)` crash backoff. Stops a misconfigured
    /// language server from being relaunched on every WS reconnect.
    pub lsp_crashes: Arc<CrashTracker>,
}

impl EditorState {
    pub fn new(read_pool: SqlitePool) -> Self {
        Self {
            read_pool,
            watchers: Arc::default(),
            lsp_sessions: LspRegistry::new(),
            lsp_crashes: CrashTracker::new(),
        }
    }
}
