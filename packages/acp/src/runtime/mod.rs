//! ACP adapter contracts and shared stream state. Only the composition root
//! links the engine that owns sessions, event loops and terminal shutdown.

use super::{AcpClientInfo, AcpProcessTreePolicy, AcpStderrPolicy};
use cadencr_agent_api::adapter::{AgentRuntimeSession, RuntimeError, RuntimeSpawnConfig};
use futures::future::BoxFuture;
use provider_hooks::AcpProviderHooks;
use serde_json::Value;
use std::sync::Arc;

pub mod background_work;
pub mod events;
pub mod events_stream_blocks;
pub mod permission_events;
pub mod prompt_turn;
pub mod provider_hooks;
pub mod slash_command_snapshots;
pub mod stream_events;
pub mod terminal_output;
pub mod thought_level;
pub mod tool_input;
pub mod tool_result_flatten;
pub mod turn_lifecycle;

pub mod permissions {
    pub use super::permission_events::permission_raw_event;
}

/// Options for [`spawn_acp_runtime_session`].
pub struct AcpRuntimeSpawnArgs {
    pub command: tokio::process::Command,
    pub child_session: Option<cli_discovery::ChildSession>,
    pub spawn_guard: Option<Box<dyn Send + 'static>>,
    pub client_info: AcpClientInfo,
    pub stderr_policy: AcpStderrPolicy,
    pub process_tree_policy: AcpProcessTreePolicy,
    pub config: RuntimeSpawnConfig,
    pub initial_content: Value,
    /// Provider-resolved context window for the negotiated model.
    pub context_window: Option<u64>,
    pub hooks: Arc<dyn AcpProviderHooks>,
    /// Provider translation of the wire (see `acp::wire_transform`).
    pub wire_transform: Option<Arc<dyn crate::wire_transform::AcpWireTransform>>,
}

pub type SessionResult = Result<Box<dyn AgentRuntimeSession>, RuntimeError>;

pub struct AcpRuntime {
    pub spawn: fn(AcpRuntimeSpawnArgs) -> BoxFuture<'static, SessionResult>,
    pub stop_all_terminals: fn() -> BoxFuture<'static, ()>,
}

#[linkme::distributed_slice]
pub static RUNTIMES: [AcpRuntime];

fn runtime() -> &'static AcpRuntime {
    let [runtime] = &*RUNTIMES else {
        panic!("the service must link exactly one ACP runtime");
    };
    runtime
}

pub async fn spawn_acp_runtime_session(args: AcpRuntimeSpawnArgs) -> SessionResult {
    (runtime().spawn)(args).await
}

pub async fn stop_all_terminals() {
    (runtime().stop_all_terminals)().await
}
