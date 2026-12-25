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
pub(crate) use cadencr_agent_api::mcp_wrapper;
pub mod opencode;
pub mod orchestration_skills;
pub mod permission_modes;
pub(crate) mod process_sessions;
mod profile_error;
pub(crate) mod provider_processes;
pub mod providers;
pub mod relocation;
pub use cadencr_agent_api::response_style;
pub mod runtime;
pub(crate) mod runtime_overrides;
pub mod selection;
pub mod state;
mod thinking;
pub mod updates;

/// Time allowed to close runtimes and again to drain their streams.
pub(crate) use cadencr_agent_api::adapter::RUNTIME_SHUTDOWN_TIMEOUT;

pub use cadencr_agent_api::{config_migration, question_answers};
pub use discovery::apply_binary_overrides_from_settings;
pub(crate) use profile_error::{profile_read_error, profile_selection_error};
pub use providers::{
    default_provider_id, resolve_effective_provider, runtime_adapter, runtime_session_finished,
    shutdown_runtime_servers, spawn_runtime_startup_warmups,
};
pub use selection::{resolve_selection, ResolvedSelection, SelectionError, SelectionOrigin};
pub use thinking::target_thinking_effort;
