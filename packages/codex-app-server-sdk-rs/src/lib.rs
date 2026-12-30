pub mod client;
mod client_diagnostics;
mod client_io;
mod client_launch;
mod client_mcp;
mod client_sample;
mod client_state;
mod client_threads;
mod commands;
pub mod discovery;
pub mod error;
mod event_queue;
mod parse;
mod protocol;
pub mod types;

pub use cli_discovery::ChildSession;
pub use client::{AppServerSpawnOptions, CodexAppServerClient};
pub use client_sample::ThreadSample;
pub use discovery::{codex_discovery_spec, set_binary_override};
pub use error::{RpcErrorKind, SdkError};
pub use event_queue::AppServerEventReceiver;
pub use types::{
    AppServerClientInfo, AppServerEvent, AppServerExit, CodexCommand, CodexCommandKind,
    CodexMcpServerStatus, CodexModel, CodexServiceTier, ThreadHandle, ThreadSnapshot, ThreadTurn,
    TurnHandle, CONTEXT_USAGE_BASELINE_TOKENS,
};
