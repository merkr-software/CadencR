//! The files of a project, open in an editor: reading, writing, searching and
//! previewing them, telling clients when they change, and the language servers
//! that read them along with the user.

// Every intentional discard of a fallible result is named (`shared::discard`)
// or carries an `#[expect]` with its reason; see `.claude/rules/error-handling.md`.
#![cfg_attr(
    not(test),
    deny(clippy::let_underscore_must_use, clippy::unused_result_ok)
)]

use cadencr_base::{error, shared};

pub mod editor;
pub mod lsp;
pub mod state;
