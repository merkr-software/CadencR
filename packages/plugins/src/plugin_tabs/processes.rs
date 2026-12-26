//! The commands a page keeps running (`docs/CUSTOM_TABS.md` §11.5): a tunnel
//! to a server, for example. `exec.start` leaves the process running while the
//! user works elsewhere and across reloads of the page, which finds it again
//! with `exec.list`.
//!
//! Cadencr owns the process, not the page. It holds a grant of its own, minted
//! under the page's consent and never given to anyone, so everything that
//! revokes the page (turned off, blocked, uninstalled, other permissions)
//! stops it too. It also stops with the service, from the page, and from the
//! list the user sees on the page's title bar.

pub mod models;
mod process;

use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Instant;

use axum::http::StatusCode;
use tokio::sync::{broadcast, watch};

use self::models::{PluginPageProcess, PluginPageProcessEnd, PluginPageProcessesChanged};
pub use self::process::CommandLine;
use self::process::{Changes, Process, STOP_DEADLINE};
use super::exec::{failed, refused, Failure};
use super::grants::{GrantRequest, GrantStore, Lifetime, Place};
use super::principal::{token_invalid, PluginPrincipal};
use crate::error::AppError;

/// Processes one page may keep running at once.
pub const MAX_RUNNING: usize = 8;
/// Ended processes still listed, per page.
pub const MAX_ENDED: usize = 20;

/// One page's processes.
#[derive(Default)]
struct PageProcesses {
    /// Newest first.
    list: VecDeque<Arc<Process>>,
    changed: watch::Sender<()>,
}

impl PageProcesses {
    /// Keep the [`MAX_ENDED`] that ended last: a tunnel open for days must not
    /// vanish the moment it drops because newer commands ended before it.
    fn forget_old(&mut self) {
        let mut ends: Vec<Instant> = self.list.iter().filter_map(|one| one.ended_at()).collect();
        if ends.len() <= MAX_ENDED {
            return;
        }
        ends.sort_unstable();
        let oldest_kept = ends[ends.len() - MAX_ENDED];
        self.list
            .retain(|one| one.ended_at().is_none_or(|end| end >= oldest_kept));
    }
}

#[derive(Default)]
struct Inner {
    by_plugin: HashMap<String, PageProcesses>,
    /// Set by [`ProcessStore::shutdown`]: nothing starts after it.
    closed: bool,
}

/// Every page's processes. Cheap to clone.
#[derive(Clone)]
pub struct ProcessStore {
    inner: Arc<Mutex<Inner>>,
    app: broadcast::Sender<PluginPageProcessesChanged>,
}

impl Default for ProcessStore {
    fn default() -> Self {
        Self {
            inner: Arc::default(),
            app: broadcast::channel(16).0,
        }
    }
}

impl ProcessStore {
    pub(super) fn start(
        &self,
        grants: &GrantStore,
        principal: &PluginPrincipal,
        line: CommandLine,
    ) -> Result<PluginPageProcess, Failure> {
        let mut inner = self.lock();
        if inner.closed {
            return Err(refused(AppError::coded(
                StatusCode::SERVICE_UNAVAILABLE,
                "PLUGIN_EXEC_FAILED",
                "Cadencr is quitting",
            )));
        }
        let page = inner
            .by_plugin
            .entry(principal.plugin_id.clone())
            .or_default();
        if page.list.iter().filter(|one| one.is_live()).count() >= MAX_RUNNING {
            return Err(refused(AppError::coded(
                StatusCode::TOO_MANY_REQUESTS,
                "PLUGIN_EXEC_BUSY",
                format!("at most {MAX_RUNNING} processes at a time; stop one first"),
            )));
        }
        let grant = grants
            .mint(
                GrantRequest::builder()
                    .plugin_id(principal.plugin_id.clone())
                    .place(Place::Page)
                    .scopes(Vec::new())
                    .permissions_hash(principal.permissions_hash.clone())
                    .lifetime(Lifetime::UntilRevoked)
                    .build(),
            )
            .grant;
        // The page may have been turned off since this request was authorized.
        // From here on, that revokes the new grant as well.
        if !grants.holds(&principal.grant_key) {
            grants.revoke_key(&grant.key);
            return Err(refused(token_invalid()));
        }
        let program = line.program.clone();
        let key = grant.key.clone();
        let changes = Changes {
            plugin_id: principal.plugin_id.clone(),
            app: self.app.clone(),
            page: page.changed.clone(),
        };
        let process =
            process::spawn(line, grant, grants.clone(), changes.clone()).map_err(|error| {
                grants.revoke_key(&key);
                failed(&program, error)
            })?;
        let started = process.snapshot();
        page.list.push_front(process);
        page.forget_old();
        drop(inner);
        changes.state();
        Ok(started)
    }

    /// Newest first, running and recently ended.
    pub fn list(&self, plugin_id: &str) -> Vec<PluginPageProcess> {
        let mut inner = self.lock();
        let Some(page) = inner.by_plugin.get_mut(plugin_id) else {
            return Vec::new();
        };
        page.forget_old();
        page.list.iter().map(|one| one.snapshot()).collect()
    }

    /// Stop process `id` and wait for its tree to be gone, so the port it held
    /// is free again. Stopping one that ended is not an error; 404
    /// `PLUGIN_PROCESS_NOT_FOUND` for one `plugin_id` does not have, 502
    /// `PLUGIN_EXEC_FAILED` when part of it survived.
    pub async fn stop(
        &self,
        plugin_id: &str,
        id: &str,
        reason: PluginPageProcessEnd,
    ) -> Result<(), AppError> {
        let process = self.find(plugin_id, id)?;
        if process.is_live() {
            process.request_stop(reason);
            if !wait_all(std::slice::from_ref(&process)).await {
                return Err(AppError::coded(
                    StatusCode::GATEWAY_TIMEOUT,
                    "PLUGIN_EXEC_TIMEOUT",
                    "the process has not stopped yet",
                ));
            }
        }
        if process.stop_failed() {
            return Err(AppError::coded(
                StatusCode::BAD_GATEWAY,
                "PLUGIN_EXEC_FAILED",
                "part of what the command started could not be stopped and may still run",
            ));
        }
        Ok(())
    }

    fn find(&self, plugin_id: &str, id: &str) -> Result<Arc<Process>, AppError> {
        self.lock()
            .by_plugin
            .get(plugin_id)
            .and_then(|page| page.list.iter().find(|one| one.id == id))
            .cloned()
            .ok_or_else(|| {
                AppError::coded(
                    StatusCode::NOT_FOUND,
                    "PLUGIN_PROCESS_NOT_FOUND",
                    "this page has no such process",
                )
            })
    }

    /// Cadencr is quitting: stop every process and wait, bounded, for each tree
    /// to be gone.
    pub async fn shutdown(&self) {
        let running: Vec<Arc<Process>> = {
            let mut inner = self.lock();
            inner.closed = true;
            let all = inner.by_plugin.values().flat_map(|page| &page.list);
            all.filter(|one| one.is_live()).cloned().collect()
        };
        for process in &running {
            process.request_stop(PluginPageProcessEnd::Quit);
        }
        if !wait_all(&running).await {
            tracing::error!(
                "page processes had not exited when Cadencr quit; the next start stops them"
            );
        }
    }

    pub fn subscribe(&self) -> broadcast::Receiver<PluginPageProcessesChanged> {
        self.app.subscribe()
    }

    /// Changes of `plugin_id`'s processes only, output included.
    pub(super) fn subscribe_page(&self, plugin_id: &str) -> watch::Receiver<()> {
        let mut inner = self.lock();
        let page = inner.by_plugin.entry(plugin_id.to_owned()).or_default();
        page.changed.subscribe()
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        // Each operation leaves whole lists behind it.
        self.inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

/// `false` when some had not exited by [`STOP_DEADLINE`].
async fn wait_all(processes: &[Arc<Process>]) -> bool {
    let exited = futures::future::join_all(processes.iter().map(|one| one.exited.cancelled()));
    tokio::time::timeout(STOP_DEADLINE, exited).await.is_ok()
}

#[cfg(all(test, unix))]
mod tests;
