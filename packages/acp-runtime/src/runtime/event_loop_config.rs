use super::events_stream_blocks::EventIndexer;
use super::permissions::PendingPermissions;
use super::prompt_receipts::PendingPromptReceipts;
use super::prompt_turn_lock::PromptTurnLock;
use super::provider_hooks::AcpProviderHooks;
use super::session_config::AcpSessionConfigState;
use super::session_permissions::SessionPermissions;
use super::terminal_registry::TerminalRegistry;
use cadencr_acp::host::McpApproval;
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};
use tokio::sync::RwLock;

#[derive(Clone)]
pub struct EventLoopConfig {
    pub session_id: Arc<RwLock<Option<String>>>,
    pub current_model: Arc<RwLock<Option<String>>>,
    pub current_effort: Arc<RwLock<Option<String>>>,
    pub current_mode: Arc<RwLock<String>>,
    pub session_config: AcpSessionConfigState,
    pub cwd: PathBuf,
    pub closing: Arc<AtomicBool>,
    pub pending_permissions: PendingPermissions,
    pub session_permissions: SessionPermissions,
    pub terminals: Arc<TerminalRegistry>,
    pub hooks: Arc<dyn AcpProviderHooks>,
    /// Shared streaming-block indexer. Owned jointly by the event loop (which
    /// mutates it on every `session/update`) and the prompt-turn path (which
    /// drains open blocks at `stop_reason` time — see W4).
    pub indexer: Arc<Mutex<EventIndexer>>,
    pub prompt_turn_lock: PromptTurnLock,
    /// Suppresses durable transcript replay from `session/load` until the
    /// first new prompt is dispatched.
    pub replay_suppression: Arc<AtomicBool>,
    /// Prompt client ids waiting for provider-side receipt confirmation.
    pub pending_prompt_receipts: Arc<PendingPromptReceipts>,
    /// Whether Cadencr's browser tools skip the permission prompt.
    pub browser_trust: McpApproval,
    pub attached_mcp: McpApproval,
    #[cfg(unix)]
    pub connected_mcp: cadencr_acp::connection::ConnectedServers,
}
