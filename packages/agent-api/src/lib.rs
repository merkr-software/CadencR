//! Contracts and shared defaults for the host and agent runtime adapters.

#![cfg_attr(
    not(test),
    deny(clippy::let_underscore_must_use, clippy::unused_result_ok)
)]

pub mod adapter;
pub mod catalog_cache;
pub mod cli_stderr;
pub mod config_migration;
pub mod discard;
pub mod frontmatter;
pub mod history;
pub mod keyed_locks;
pub mod mcp_wrapper;
pub mod question_answers;
pub mod response_style;
pub mod singleflight;
