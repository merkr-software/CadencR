//! Git, from the command line to the forges: repositories and worktrees, diffs,
//! branches, live status, pull requests, issues, and the snapshots taken before
//! a turn. It runs what its callers ask for; which worktree a conversation gets
//! is decided above it.

// Every intentional discard of a fallible result is named (`shared::discard`)
// or carries an `#[expect]` with its reason; see `.claude/rules/error-handling.md`.
#![cfg_attr(
    not(test),
    deny(clippy::let_underscore_must_use, clippy::unused_result_ok)
)]

use cadencr_base::{error, shared};

pub mod checkpoints;
pub mod commands;
pub mod feature_dir;
pub mod file_size;
pub mod forge;
pub mod git_status;
pub mod host;
pub mod linked_branches;
pub mod models;
pub mod mutation_guard;
pub mod openapi;
pub mod porcelain;
pub mod push_sessions;
pub mod refs;
pub mod repository;
pub mod routes;
pub mod service;
pub mod state;
pub mod watcher;
pub mod workflow_service;
pub mod worktree_context;
