//! Importing the conversations a provider's own CLI saved on this machine.
//!
//! The HTTP surface is [`routes`]. A provider takes part by returning a
//! `ConversationHistorySource` from its adapter: listing, importing and
//! syncing (`refresh`) know no provider. The sources of the built-in ones
//! are here, lent to their adapters by the service.

mod block_extract;
pub mod claude_code_jsonl;
mod codex_rollout;
pub use claude_code_jsonl::ClaudeCodeHistory;
pub use codex_rollout::{
    codex_sessions_dir, list_rollout_files as list_codex_rollout_files, CodexHistory,
};
pub mod jobs;
mod listing;
pub use listing::SeenWorktrees;
mod locations;
pub mod models;
mod opencode_paths;
pub use opencode_paths::opencode_data_dir;
mod opencode_sqlite;
pub use opencode_sqlite::OpenCodeHistory;
mod persistence;
pub mod refresh;
mod refresh_diff;
pub mod routes;
pub mod service;
pub mod types;
