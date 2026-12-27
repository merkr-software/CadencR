//! Projects and their conversations, as records and folders: creating, moving
//! and cloning a project, its settings and its publication; a conversation's
//! life from creation to archive, with its worktree, layout, comments and
//! custom actions; and search over them. What an agent says in one belongs to
//! the domains above, reached through [`host::ProjectsHost`].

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

pub mod custom_actions;
pub mod diff_comments;
pub mod feature_events;
pub mod feature_layouts;
pub mod features;
pub mod host;
pub mod projects;
pub mod search;
pub mod state;
pub mod workflow;
pub mod workspace;
