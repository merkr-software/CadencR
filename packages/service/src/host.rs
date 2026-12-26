//! HTTP, WebSocket, persistence and host-owned provider integrations.

// Every intentional discard of a fallible result is named (`shared::discard`)
// or carries an `#[expect]` with its reason; see `.claude/rules/error-handling.md`.
#![cfg_attr(
    not(test),
    deny(clippy::let_underscore_must_use, clippy::unused_result_ok)
)]

pub use cadencr_base::{error, shared, startup_lock};

pub mod api;
mod app_socket;
pub mod app_state;
pub mod config;
pub mod dev_clone;
pub mod dev_env;
pub mod domain;
pub mod remote;
pub mod shutdown;
pub mod startup;

// The host's unit-test harness has no service binary to supply the built-ins.
#[cfg(test)]
mod assembly;
