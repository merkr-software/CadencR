//! CPU and memory used by each conversation's own processes.
//!
//! An agent CLI, the MCP servers it starts, the builds and dev servers it runs
//! and the conversation's terminals all weigh on the machine with nothing in
//! the app telling which conversation they belong to. This domain lists them
//! per conversation, by the same process ancestry the listening ports use
//! ([`crate::ports`]). Nothing is measured unless a client asks.

mod attribution;
pub mod models;
pub(crate) mod monitor;
mod report;
mod repository;
pub mod routes;
mod service;
