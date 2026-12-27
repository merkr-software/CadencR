//! The server around the domains: its HTTP routers and app socket, the
//! [`AppState`](app_state::AppState) that joins the domains' states and answers
//! what they ask of one another, startup and shutdown, and three domains of its
//! own (maintenance, push notifications, telemetry). [`domain`] re-exports the
//! others from their crates.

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
pub mod shutdown;
pub mod startup;

// The host's unit-test harness has no service binary to supply the built-ins.
#[cfg(test)]
mod assembly;
