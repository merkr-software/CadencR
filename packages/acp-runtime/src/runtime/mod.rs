//! ACP sessions, requests and lifecycle shared by all ACP adapters.

pub use cadencr_acp::runtime::{
    background_work, events_stream_blocks, permission_events, prompt_turn, provider_hooks,
    slash_command_snapshots, stream_events, thought_level, tool_input, tool_result_flatten,
};
mod apply_model_config;
pub mod capability_probe;
pub mod config_options;
mod detached_replies;
mod event_loop_config;
pub mod event_loop_state;
pub mod events;
pub mod events_config_option;
pub mod events_plan;
pub mod events_tool_call;
mod events_tool_call_background;
mod events_tool_call_input;
mod events_tool_call_metadata;
mod events_tool_call_name;
mod events_tool_call_parent;
mod events_tool_call_result;
pub(crate) mod events_tool_call_subagent;
pub mod events_tool_call_update;
mod events_tool_call_update_result;
pub mod fs;
pub mod lifecycle;
pub mod mcp;
pub mod mode_switch;
mod permission_options;
mod permission_tool_updates;
pub mod permissions;
mod permissions_dispatch;
mod permissions_refresh;
pub mod permissions_typed;
pub mod prompt_receipts;
mod prompt_reply;
mod prompt_settlement;
mod prompt_stall;
mod prompt_turn_lock;
pub mod replay;
pub mod schema_bridge;
#[cfg(test)]
mod server_request_event_loop_tests;
mod server_request_permission;
mod server_request_response;
pub mod server_requests;
pub mod session;
mod session_config;
pub mod session_permissions;
pub mod session_spawn;
#[cfg(test)]
mod session_spawn_integration_tests;
mod session_task;
mod spawn_initial_config;
mod spawn_initial_mode;
#[cfg(any(test, feature = "test-support"))]
pub mod standard_hooks;
mod terminal_enrich;
mod terminal_group;
mod terminal_io;
mod terminal_process;
pub mod terminal_registry;
mod terminal_sandbox;
#[cfg(any(test, feature = "test-support"))]
pub mod test_support;
mod trusted_mcp_permissions;
pub mod turn_lifecycle;
pub mod turn_result;
pub use session_spawn::{spawn_acp_runtime_session, AcpRuntimeSpawnArgs};

/// Service shutdown: stop the process group of every ACP terminal still
/// running, or left running by a command that exited.
pub async fn stop_all_terminals() {
    terminal_group::stop_all_live_groups(terminal_process::KILL_GRACE).await;
}
#[cfg(any(test, feature = "test-support"))]
pub use standard_hooks::StandardAcpHooks;
