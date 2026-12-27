//! The MCP servers Cadencr gives its agents (project, workspace, browser). They
//! run in two processes:
//!
//! - the `mcp-serve` subprocess an agent launches: [`stdio`] starts one of the
//!   [`servers`], whose [`tools`] work with a [`McpContext`]. They read the
//!   database themselves and call the service through [`control_client`] for the
//!   rest. The browser tools never do: they drive the browser of the desktop app
//!   over its own bridge;
//! - the service: [`control`] has the routes those tools call and everything a
//!   session follows for another (replies, gates, merges), on this machine or
//!   another. They work with a [`state::McpControlContext`], and
//!   [`control_grant`] lets each subprocess in. [`state`] keeps what the service
//!   holds in memory, `desktop_browser` its own way to the desktop's bridge.
//!
//! The service runs a few [`tools`] itself: a conversation read for a paired
//! machine (`control::peer_read`) and the list of agent providers.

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

// `context`, `control_client`, `servers` and most of `tools` are public for the
// tests of `packages/service/tests/` alone, which run tools against a whole service.
mod archive_tool;
pub mod context;
pub mod control;
pub mod control_client;
pub mod control_grant;
mod desktop_browser;
mod loopback;
mod message_queries;
mod read_audit;
mod send_message_tool;
pub mod servers;
mod settings_tool;
mod spawn_arguments;
pub mod state;
pub mod stdio;
pub mod tools;

pub use context::McpContext;
