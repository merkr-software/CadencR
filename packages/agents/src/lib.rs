//! Coding agents: the providers and how they are found, updated and extended,
//! the settings a prompt resolves to, the processes they run, what they know of
//! CadencR's own MCP servers, their sub-agents, and the conversations imported
//! from their history. Which conversation runs one is decided above.

// Every intentional discard of a fallible result is named (`shared::discard`)
// or carries an `#[expect]` with its reason; see `.claude/rules/error-handling.md`.
#![cfg_attr(
    not(test),
    deny(clippy::let_underscore_must_use, clippy::unused_result_ok)
)]

use cadencr_base::{error, shared};

// Unit tests link the provider table the service ships, which names this crate.
#[cfg(test)]
extern crate self as cadencr_agents;
#[cfg(test)]
#[path = "../../service/src/assembly/mod.rs"]
mod assembly;

pub mod acp;
pub mod adapter;
pub mod auth_probe;
pub mod builtin_mcp;
pub mod canonical;
pub(crate) use cadencr_agent_api::catalog_cache;
pub mod claude_code;
pub mod codex;
pub mod codex_profiles;
pub mod discovery;
pub mod extensions;
pub mod imports;
pub use cadencr_agent_api::mcp_wrapper;
pub mod opencode;
pub mod orchestration_skills;
pub mod permission_modes;
pub mod process_sessions;
mod profile_error;
pub mod provider_processes;
pub mod providers;
pub mod relocation;
pub use cadencr_agent_api::response_style;
pub mod runtime;
pub mod runtime_overrides;
pub mod selection;
pub mod state;
pub mod subagents;
mod thinking;
pub mod updates;

/// Time allowed to close runtimes and again to drain their streams.
pub use cadencr_agent_api::adapter::RUNTIME_SHUTDOWN_TIMEOUT;

pub use cadencr_agent_api::{config_migration, question_answers};
pub use discovery::apply_binary_overrides_from_settings;
pub use profile_error::{profile_read_error, profile_selection_error};
pub use providers::{
    default_provider_id, resolve_effective_provider, runtime_adapter, runtime_session_finished,
    shutdown_runtime_servers, spawn_runtime_startup_warmups,
};
pub use selection::{resolve_selection, ResolvedSelection, SelectionError, SelectionOrigin};
pub use thinking::target_thinking_effort;
