//! Shared ACP transport and adapter contracts.
//!
//! The official SDK handles stdio framing and request routing. The client
//! adds ordered runtime events, a best-effort probe stream, subprocess
//! supervision and bounded diagnostics. Adapters supply a command and hooks.
//! The application links the session engine separately.

#![cfg_attr(
    not(test),
    deny(clippy::let_underscore_must_use, clippy::unused_result_ok)
)]

pub mod client;
mod client_dispatch;
mod client_options;
mod client_spawn;
#[cfg(unix)]
pub mod connection;
pub mod error;
pub mod event_hub;
pub mod host;
pub mod incoming;
mod process_exit;
pub mod process_tree;
#[cfg(windows)]
mod process_tree_windows;
pub mod runtime;
pub mod types;
pub mod wire_transform;

pub use client::{AcpClient, AcpSpawnOptions, AcpStderrPolicy};
pub use error::AcpError;
pub use process_exit::AcpExit;
pub use process_tree::{AcpProcessTreeLimits, AcpProcessTreePolicy};
pub use types::{AcpClientInfo, AcpEvent};
