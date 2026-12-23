//! Streaming Claude CLI query module.
//!
//! Public surface: [`Query`], [`TurnState`], [`query`], [`query_idle`],
//! [`PreToolUse`],
//! [`supported_commands`], [`supported_models`],
//! [`supported_models_with_env`].
//!
//! Layout:
//! - [`turn_state`] — [`TurnState`] enum (turn/UI state machine)
//! - [`wire`] — control-protocol parsers + shared `write_to_stdin`
//! - [`query_struct`] — the [`Query`] handle, lifecycle + accessors
//! - [`control_commands`] — `set_*` methods and the control request
//!   round-trip helper
//! - [`reader`] — background CLI-stdout reader loop
//! - [`permission_dispatch`] — spawned task that runs `can_use_tool`
//! - [`stale_task_turns`] — the empty turn a resumed CLI runs for a lost task
//! - [`hooks`] — host hooks declared in `initialize` (`PreToolUse`)
//! - [`spawn`] — top-level [`query`] / [`query_idle`] constructors
//! - [`metadata`] — one-shot `supported_commands` / `supported_models`

mod control_commands;
mod hooks;
mod interrupt;
mod mcp_status;
mod metadata;
mod permission_dispatch;
mod permission_requests;
mod query_struct;
mod reader;
mod reader_task;
mod spawn;
mod stale_task_turns;
mod turn_state;
mod wire;

#[cfg(test)]
mod test_support;

pub use hooks::PreToolUse;
pub use interrupt::InterruptTimeouts;
pub use metadata::{
    account_usage, supported_commands, supported_models, supported_models_with_env,
};
pub use query_struct::Query;
pub use spawn::{query, query_idle};
pub use turn_state::TurnState;
