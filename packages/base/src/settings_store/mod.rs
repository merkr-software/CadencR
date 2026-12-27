//! JSON-file-backed store for global (workspace) and project settings.
//!
//! Settings used to live in the SQLite `settings` / `project_settings` tables
//! (plus a few real columns on `projects`). They now live as flat JSON
//! key/value files under the settings dir (`~/.cadencr/settings/`) so they can
//! be inspected and edited by external scripts:
//!
//! - global  → `settings.json`
//! - project → `<sanitized-name>.settings.json`. The path derives only from the
//!   name, so it is stable across project create/delete. Project names are not
//!   unique, and that is intentional: same name = same configuration file.
//!
//! Design notes:
//! - Reads use a watcher-invalidated in-memory cache while the settings dir
//!   watcher is active, falling back to direct disk reads when no watcher is
//!   running (tests, `mcp-serve`).
//! - Writes are atomic (temp file + rename) offloaded to `spawn_blocking` under
//!   a process-wide async lock so concurrent read-modify-write calls can't lose
//!   updates or block Tokio worker threads.
//! - Runtime reads distinguish missing settings, read failures and malformed
//!   documents. The JSON editor preserves raw text and validation warnings.
//!
//! The SQLite tables are intentionally left intact as a backup — this module
//! stops reading/writing them but never drops them.

pub mod cache;
pub mod dir;
pub mod ephemeral;
pub mod file;
pub mod generation;
mod interface_language;
pub mod lock;
pub mod migrate;
pub mod paths;
pub mod registry;
pub mod renamed_keys;
pub mod store;
pub mod validate;
pub mod watcher;

pub use cache::read_document;
pub use dir::{global_dir, init};
pub use paths::name_is_shared;
pub use store::{
    global_get, global_list, global_map, global_modify_object, global_read, global_read_for_edit,
    global_read_object, global_set, global_set_if_current, global_set_many, global_snapshot,
    global_write_content, project_get, project_list, project_map, project_path,
    project_read_for_edit, project_rename, project_set, project_set_if_current, project_set_many,
    project_write_content,
};
pub use store::{global_inspect_document, global_update_document};

use std::sync::{LazyLock, OnceLock};

use serde::Serialize;
use tokio::sync::broadcast;
use tracing::{info, warn};
use utoipa::ToSchema;

use crate::shared::discard::IgnoreClosed;

/// One-time startup adjustments of the global settings file.
pub async fn tidy_global_at_startup() {
    // Per-device UI state (active tab, sidebar visibility, last-opened feature)
    // now lives in the frontend's localStorage.
    match ephemeral::prune_ephemeral_global().await {
        Ok(true) => info!("pruned legacy per-device UI keys from settings.json"),
        Ok(false) => {}
        Err(e) => warn!("failed to prune ephemeral settings keys: {e}"),
    }
    match renamed_keys::carry_renamed_global_keys().await {
        Ok(true) => info!("carried renamed workspace keys over in settings.json"),
        Ok(false) => {}
        Err(e) => warn!("failed to carry renamed settings keys: {e}"),
    }
    if let Err(error) = interface_language_preference().await {
        warn!("failed to initialize the interface language: {error}");
    }
}

pub async fn interface_language_preference() -> Result<Option<String>, crate::error::AppError> {
    interface_language::read(&paths::global_file(&dir::global_dir())).await
}

static GLOBAL_EDIT_LISTENER: OnceLock<fn()> = OnceLock::new();

/// Call `listener` when the global document was edited as a whole: by the JSON
/// editor or by another program. The first listener stays.
pub fn on_global_edit(listener: fn()) {
    if GLOBAL_EDIT_LISTENER.set(listener).is_err() {
        warn!("the global settings already have a listener");
    }
}

fn announce_global_edit() {
    if let Some(listener) = GLOBAL_EDIT_LISTENER.get() {
        listener();
    }
}

/// One workspace setting, as the API lists it.
#[derive(Debug, Serialize, ToSchema)]
pub struct Setting {
    pub key: String,
    pub value: Option<String>,
}

/// One project setting, as the API lists it.
#[derive(Debug, Serialize, ToSchema)]
pub struct ProjectSetting {
    pub key: String,
    pub value: Option<String>,
}

/// Which settings document a key/value lives in.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Scope {
    Workspace,
    Project,
}

impl Scope {
    /// Whether `key` is a known/allowed key for this scope. Reuses the HTTP
    /// allowlist so the "known key" set has a single source of truth.
    pub fn is_key_known(&self, key: &str) -> bool {
        match self {
            Scope::Workspace => crate::settings_allowlist::is_workspace_key_allowed(key),
            Scope::Project => crate::settings_allowlist::is_project_key_allowed(key),
        }
    }

    /// Whether the app keeps `key` for itself: valid in the file, never writable from outside.
    pub fn is_key_managed(&self, key: &str) -> bool {
        *self == Scope::Workspace
            && crate::settings_allowlist::WORKSPACE_MANAGED_KEYS.contains(&key)
    }

    /// Whether the app stopped using `key`: a file may still carry it, nothing writes it.
    pub fn is_key_retired(&self, key: &str) -> bool {
        *self == Scope::Workspace
            && crate::settings_allowlist::RETIRED_WORKSPACE_KEYS.contains(&key)
    }

    pub fn spec(&self, key: &str) -> Option<registry::SettingSpec> {
        match self {
            Scope::Workspace => registry::workspace_spec(key),
            Scope::Project => registry::project_spec(key),
        }
    }
}

/// A non-blocking warning surfaced to the user when a settings file contains a
/// key/value the app can't fully honor. `key` is empty for file-level problems
/// (e.g. the document isn't valid JSON).
#[derive(Clone, Debug, Serialize, ToSchema)]
pub struct SettingWarning {
    pub key: String,
    pub message: String,
}

impl SettingWarning {
    pub fn new(key: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            key: key.into(),
            message: message.into(),
        }
    }
}

/// Emitted when a settings file changes on disk (via our own writes or an
/// external editor), or when what clients read beside the settings does.
/// Broadcast to connected clients so the UI re-fetches.
#[derive(Clone, Debug, Serialize)]
pub struct SettingsChangeEvent {
    /// Changed file name, e.g. `settings.json` or `my-project.settings.json`,
    /// or the name given to [`announce_change`].
    pub file: String,
}

/// One feed for the process, like the settings themselves: their folder, their
/// cache and the watcher's registry are process-wide too.
static CHANGES: LazyLock<broadcast::Sender<SettingsChangeEvent>> =
    LazyLock::new(|| broadcast::channel(16).0);

/// Every change from now on: those the watcher sees, and those announced.
pub fn subscribe_changes() -> broadcast::Receiver<SettingsChangeEvent> {
    CHANGES.subscribe()
}

/// Tell clients to re-fetch after a change the watcher cannot see, named `what`.
pub fn announce_change(what: &str) {
    // No receivers is expected while no client is connected.
    CHANGES
        .send(SettingsChangeEvent { file: what.into() })
        .ignore_closed();
}
