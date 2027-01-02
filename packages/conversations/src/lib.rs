//! Conversations: what a message sets going and what comes of it. The turn of
//! an agent from prompt to result, its transcript, status, questions and
//! permissions, the queue behind it, and its resume after a restart. What the
//! rest of the service does of a turn is reached through
//! [`host::ConversationsHost`].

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

pub mod automatic_prompt;
pub mod blobs;
pub mod conversation_objects;
pub mod forge_conversations;
pub mod gate_registry;
pub mod goals;
pub mod host;
mod markdown_fences;
pub mod permission_bridge;
pub mod prompt_queue;
pub mod pull_request_text;
pub mod restart_continuations;
pub mod runtime_stream;
pub mod session_status;
pub mod sessions;
pub mod state;
#[cfg(any(test, feature = "test-support"))]
pub mod test_support;
pub mod ui_asks;
pub mod usage_stats;
pub mod visual_artifacts;
pub mod visual_frame;
pub mod ws_session;
