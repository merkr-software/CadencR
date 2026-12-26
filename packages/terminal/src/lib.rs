//! What a conversation runs on this machine next to its agent: terminals, the
//! built-in Neovim, the ports its processes listen on, and the CPU and memory
//! they use.

// Every intentional discard of a fallible result is named (`shared::discard`)
// or carries an `#[expect]` with its reason; see `.claude/rules/error-handling.md`.
#![cfg_attr(
    not(test),
    deny(clippy::let_underscore_must_use, clippy::unused_result_ok)
)]

use cadencr_base::{error, shared};

pub mod neovim;
pub mod ports;
pub mod resources;
pub mod state;
pub mod terminal;
