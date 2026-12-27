//! Claude Code runtime behavior and translation between the agent API and the CLI SDK.

#![cfg_attr(
    not(test),
    deny(clippy::let_underscore_must_use, clippy::unused_result_ok)
)]

mod adapter_impl;
mod auto_mode;
mod background_agents;
mod branching;
mod catalog;
mod cli_model;
mod context_windows;
mod env_defaults;
mod events;
mod goal;
mod host;
mod jsonl_surgery;
mod model_alias;
mod post_plan_approval;
mod prompt_history;
mod prompt_receipts;
mod question_answers;
mod quota;
mod runtime_error;
mod scheduled_wakeup;
mod session;
mod slash_catalog;
mod spawn;
mod stop_escalation;
mod stream_recovery;
mod stream_stall;
mod subagents;
mod worktree_config;

use std::sync::{Arc, LazyLock, OnceLock, RwLock};

use cadencr_agent_api::adapter::{catalog::ModelCatalogEntry, RuntimeSlashCommand};
pub use claude_agent_sdk_rs::{claude_discovery_spec, set_binary_override};
pub use host::{ClaudeHost, McpApproval};
#[cfg(feature = "test-support")]
pub use session::{ClaudeCanUseToolAdapter, ClaudeCodeSession};

pub const PROVIDER_ID: &str = "claude_code";

pub struct ClaudeCodeAdapter {
    host: &'static ClaudeHost,
    // Startup tasks and registry lookups use the very same probe state.
    catalogs: LazyLock<Arc<Catalogs>>,
    /// Context windows learned from `result.modelUsage`, keyed by the CLI's
    /// model id. The CLI advertises no window in its catalog or `init`, so
    /// this is the only way a model's window is known before its first
    /// `result`. Loaded from disk on first use and written back whenever a
    /// window is learned, so it outlives the process (see `context_windows`).
    cached_context_windows: OnceLock<RwLock<context_windows::LearnedWindows>>,
}

impl ClaudeCodeAdapter {
    pub const fn new(host: &'static ClaudeHost) -> Self {
        Self {
            host,
            catalogs: LazyLock::new(Arc::default),
            cached_context_windows: OnceLock::new(),
        }
    }

    #[cfg(any(test, feature = "test-support"))]
    pub fn seed_models_for_tests(&self, models: Vec<ModelCatalogEntry>) {
        *self.catalogs.models_cell().write().expect("cache lock") = models;
    }
}

#[derive(Default)]
struct Catalogs {
    /// Process-lifetime cache of the model catalog. Pre-populated with a
    /// static fallback list of the historical aliases so the UI has
    /// something to show before the CLI probe completes; replaced with the
    /// live CLI-reported list on first successful probe.
    cached_models: OnceLock<RwLock<Vec<ModelCatalogEntry>>>,
    /// Tracks whether the cached list is already authoritative (live from
    /// the CLI). Unlike `OnceCell`, this lets failures be TTL-throttled and
    /// retried later — the UI would otherwise be stuck on fallback aliases
    /// until service restart. Never held while the CLI is probed.
    probe_state: tokio::sync::Mutex<ProbeState>,
    /// One model probe per profile env at a time: concurrent readers of the
    /// same profile wait for its answer instead of spawning their own CLI.
    model_probe_flights: cadencr_agent_api::keyed_locks::KeyedLocks<catalog::ModelProbeCacheKey>,
    /// Per profile env, the concrete model each catalog id resolves to, as the
    /// last successful probe of that profile reported it (see `cli_model`).
    resolved_models: cli_model::ResolvedModels,
    /// Cache of CLI built-in slash commands. Cwd-invariant, so one cache
    /// serves every session; per-cwd filesystem entries are scanned fresh.
    cached_slash_commands: tokio::sync::OnceCell<Vec<RuntimeSlashCommand>>,
}

#[derive(Default)]
struct ProbeState {
    live_key: Option<catalog::ModelProbeCacheKey>,
    failed_key: Option<catalog::ModelProbeCacheKey>,
    failed_at: Option<std::time::Instant>,
    failure_message: Option<String>,
}

#[cfg(test)]
mod test_support {
    use super::{ClaudeCodeAdapter, ModelCatalogEntry};

    pub(super) fn new_test_adapter() -> ClaudeCodeAdapter {
        ClaudeCodeAdapter::new(&super::host::test_host::HOST)
    }

    pub(super) fn model_with_auto(id: &str, supports_auto: Option<bool>) -> ModelCatalogEntry {
        ModelCatalogEntry {
            supports_auto_mode: supports_auto,
            ..ModelCatalogEntry::alias(id, id)
        }
    }
}
