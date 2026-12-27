//! Extending CadencR: the marketplace, custom tabs and pages, themes, and the
//! plugins that hold several of them.

// Every intentional discard of a fallible result is named (`shared::discard`)
// or carries an `#[expect]` with its reason; see `.claude/rules/error-handling.md`.
#![cfg_attr(
    not(test),
    deny(clippy::let_underscore_must_use, clippy::unused_result_ok)
)]

use cadencr_base::{error, shared};

// Unit tests link the provider table the service ships.
#[cfg(test)]
#[path = "../../service/src/assembly/mod.rs"]
mod assembly;

pub mod marketplace;
pub mod plugin_bundles;
pub mod plugin_tabs;
pub mod state;
pub mod themes;
