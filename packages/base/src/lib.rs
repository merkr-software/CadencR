//! What every domain of the service builds on: the error type and its public
//! shape, the database and its migrations, the WebSocket envelope, Git and
//! process helpers, private files, logs, and the settings files with their allowlist. It knows no domain.

// Every intentional discard of a fallible result is named (`shared::discard`)
// or carries an `#[expect]` with its reason; see `.claude/rules/error-handling.md`.
#![cfg_attr(
    not(test),
    deny(clippy::let_underscore_must_use, clippy::unused_result_ok)
)]

pub mod error;
pub mod settings;
pub mod settings_allowlist;
pub mod settings_store;
pub mod shared;
pub mod startup_lock;
