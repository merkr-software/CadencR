//! Provider-specific extension points for the ACP runtime.

use std::path::Path;
use std::time::Duration;

use agent_client_protocol::schema::v1::SessionConfigOption;
use async_trait::async_trait;
use serde_json::Value;
use tokio::sync::{mpsc, watch};
use tokio::task::JoinHandle;

use crate::host::McpApproval;
use cadencr_agent_api::adapter::catalog::ProviderPromptCapabilities;
use cadencr_agent_api::adapter::{
    RuntimeAccessMode, RuntimeError, RuntimeEvent, RuntimeEventMetadata, RuntimeMcpServerStatus,
    RuntimePermissionMode, RuntimePermissionResponse, RuntimeSlashCommand, RuntimeUsage,
};

use super::events_stream_blocks::EventIndexer;
use super::tool_result_flatten::unwrap_text_block;
pub use super::tool_result_flatten::{flatten_tool_result_content_with, unwrap_nested_text_block};

/// Why the agent is waiting to call its model again; `None` once it is not.
pub type ProviderRetries = watch::Receiver<Option<String>>;

/// Outcome of a provider-side fallback permission response. See the doc on
/// `AcpProviderHooks::respond_permission_fallback`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PermissionFallbackOutcome {
    /// Provider does not recognise this request id; runtime should error.
    NotHandled,
    /// Provider handled the response. No session-scope caching needed
    /// (one-shot tools like AskUserQuestion).
    Handled,
    /// Provider handled the response. Runtime should record the decision
    /// in the session-scope permission cache under `(tool_name, tool_input)`
    /// so identical follow-up calls don't re-prompt.
    HandledWithCacheKey {
        tool_name: String,
        tool_input: Value,
    },
}

#[async_trait]
pub trait AcpProviderHooks: Send + Sync {
    /// Map a raw ACP `toolName` (often lowercase or aliased) onto the
    /// canonical Cadencr Pascal-case tool name.
    fn normalize_tool_name(&self, raw: &str) -> String;

    /// Provider-declared sub-agent carrier alias: when the raw ACP tool name
    /// is this provider's dispatch tool, classify it as the canonical
    /// `Agent` carrier for sub-agent tracking only. Permission dispatch
    /// keeps using `normalize_tool_name`, so each concrete tool retains its
    /// own permission identity.
    fn subagent_carrier_alias(&self, _raw_tool_name: &str) -> Option<String> {
        None
    }

    /// Convert provider fields to the input shape of the canonical tool.
    fn normalize_tool_input(&self, tool_name: &str, input: Value) -> Value;

    /// Flatten ACP tool content for display. The default joins text blocks.
    fn flatten_tool_result_content(&self, blocks: &[Value]) -> Value {
        flatten_tool_result_content_with(blocks, unwrap_text_block)
    }

    /// Map a Cadencr permission mode onto the provider's mode id.
    fn mode_for_permission_mode(&self, mode: RuntimePermissionMode) -> Option<String>;

    /// Provider config id for model changes over `session/set_config_option`.
    fn model_config_id(&self) -> Option<&str> {
        None
    }

    /// Require a preselected catalog model to exist in live ACP configuration
    /// and be confirmed before the first prompt. Built-ins retain their legacy
    /// fallbacks; code-backed installed providers opt into the strict contract.
    fn requires_verified_model_selection(&self) -> bool {
        false
    }

    /// Observe live session config options (retain aliases for later set_config_option).
    fn observe_session_config_options(&self, _options: &[SessionConfigOption]) {}

    /// Provider config id for thinking-effort over `session/set_config_option`.
    fn thinking_effort_config_id(&self) -> Option<String> {
        None
    }

    /// Fallback provider mode id when a session response omits `currentModeId`.
    fn default_mode_id(&self) -> Option<&'static str> {
        None
    }

    /// Provider-native user shell dispatch for ACP-backed runtimes. Generic
    /// ACP has no such method; adapters that advertise native support must
    /// bridge to a provider-specific side channel here.
    async fn run_user_shell_command(
        &self,
        _session_id: &str,
        _agent: &str,
        _command: &str,
    ) -> Result<(), RuntimeError> {
        Err(RuntimeError::new(
            "provider-native user shell commands are not supported by these ACP hooks",
        ))
    }

    /// Prompt text used for manual compaction, when the provider supports it.
    fn compact_prompt(&self) -> Option<String> {
        None
    }

    /// Id of the live mode-category config option, when the session exposes
    /// one: mode changes then go through `session/set_config_option` instead
    /// of `session/set_mode`.
    fn mode_config_id(&self) -> Option<String> {
        None
    }

    /// Inverse of [`Self::mode_for_permission_mode`], so agent-initiated mode
    /// switches can be reported in host terms. `None` leaves them local.
    fn permission_mode_for_mode_id(&self, _mode_id: &str) -> Option<RuntimePermissionMode> {
        None
    }

    /// `(config id, value)` that applies a host access mode through
    /// `session/set_config_option`; `None` when the provider maps none.
    fn access_mode_config(&self, _mode: &RuntimeAccessMode) -> Option<(String, String)> {
        None
    }

    /// The mode map bound to this ACP process, independent of later discoveries.
    fn session_capabilities(
        &self,
        _steering: bool,
    ) -> Option<cadencr_agent_api::adapter::RuntimeCapabilities> {
        None
    }

    /// Observe the `initialize` response's `promptCapabilities`.
    fn observe_prompt_capabilities(&self, _capabilities: ProviderPromptCapabilities) {}

    /// Refuse prompt blocks the agent cannot accept before they are sent, so
    /// an unsupported attachment fails visibly instead of being dropped.
    fn validate_prompt_blocks(&self, _blocks: &[Value]) -> Result<(), RuntimeError> {
        Ok(())
    }

    /// Provider-specific fallback for prompt-response usage. Generic ACP
    /// ignores `session/prompt` usage because the protocol shape is per-turn;
    /// providers may opt in when their response carries context occupancy.
    fn prompt_response_usage(&self, _response: &Value) -> Option<RuntimeUsage> {
        None
    }

    /// Installed ACP packages have no native health API for host-injected MCP servers.
    #[cfg(unix)]
    fn observe_attached_mcp_connections(&self) -> bool {
        false
    }

    /// Provider opt-in: refine the MCP server statuses negotiated at
    /// spawn. Generic ACP only knows the configured catalog, so providers
    /// with their own status mechanism can replace it here.
    async fn available_mcp_servers(
        &self,
        _cwd: &Path,
        configured: Vec<RuntimeMcpServerStatus>,
    ) -> Vec<RuntimeMcpServerStatus> {
        configured
    }

    /// Whether a provider's ACP sessions can be durably restored across a
    /// newly spawned subprocess via `session/resume` or legacy `session/load`.
    fn supports_durable_resume(&self) -> bool {
        false
    }

    /// Whether the ACP process and its immediate children are launchers whose
    /// own listeners should stay out of the conversation's port list.
    fn exclude_launcher_ports(&self) -> bool {
        false
    }

    /// Runs before `session/resume` or `session/load` restores `session_id`
    /// in `cwd`. A provider whose sessions keep the folder they were created
    /// in moves a session whose folder moved, so it resumes in `cwd`.
    async fn before_session_resume(
        &self,
        _session_id: &str,
        _cwd: &Path,
    ) -> Result<(), RuntimeError> {
        Ok(())
    }

    /// How long Stop waits for `session/prompt` to settle after
    /// `session/cancel` before terminating the agent process.
    fn cancel_grace(&self) -> Duration {
        super::turn_lifecycle::DEFAULT_CANCEL_GRACE
    }

    /// Observe handshake-owned ACP durable-resume support. Installed provider
    /// adapters use this to avoid persisting unusable IDs while still allowing
    /// a stored ID to be probed after the host process restarts.
    fn observe_durable_resume_capability(&self, _supported: bool) {}

    /// Provider-specific hook for `AskUserQuestion`-style tool calls. Returns
    /// `Some(event)` to short-circuit the normal `tool_call` start mapping.
    fn tool_call_start_override(
        &self,
        _tool_call_id: &str,
        _tool_name: &str,
        _tool_input: &Value,
        _metadata: &RuntimeEventMetadata,
        _parent_tool_use_id: Option<&str>,
        _indexer: &mut EventIndexer,
    ) -> Option<RuntimeEvent> {
        None
    }

    /// Override updates, for example when only the update contains the question.
    fn tool_call_update_override(
        &self,
        _tool_call_id: &str,
        _body: &Value,
        _status: &str,
        _metadata: &RuntimeEventMetadata,
        _parent_tool_use_id: Option<&str>,
        _indexer: &mut EventIndexer,
    ) -> Option<RuntimeEvent> {
        None
    }

    /// Handle a response without a pending ACP request, such as a question
    /// delivered over a second transport. Only a returned cache key enables
    /// reuse of the decision for matching calls in this session.
    async fn respond_permission_fallback(
        &self,
        _response: RuntimePermissionResponse,
    ) -> Result<PermissionFallbackOutcome, RuntimeError> {
        Ok(PermissionFallbackOutcome::NotHandled)
    }

    /// Suppress raw output if the adapter supplies a rendered result.
    fn suppresses_raw_output(&self, _tool_name: &str) -> bool {
        false
    }

    /// Append events to a completed or failed tool call. Each event supplies
    /// its own parent tool id.
    /// Sub-agent signal events (`RuntimeEvent::subagent_signal`) are folded
    /// into the call's terminal event after the generic carrier patch, so a
    /// provider's status/metadata wins (see `events_tool_call_subagent`).
    fn synthesize_tool_call_completion(
        &self,
        _tool_call_id: &str,
        _tool_name: &str,
        _body: &Value,
        _status: &str,
        _metadata: &RuntimeEventMetadata,
        _indexer: &mut EventIndexer,
    ) -> Vec<RuntimeEvent> {
        Vec::new()
    }

    /// Forward events outside ACP to the session. The runtime aborts the
    /// returned task on close. The host checks the inventory before granting
    /// any automatic approvals.
    fn start_side_channel(
        &self,
        _session_id: &str,
        _cwd: &Path,
        _context_window: Option<u64>,
        _browser_trust: McpApproval,
        _tx: mpsc::Sender<Result<RuntimeEvent, RuntimeError>>,
    ) -> Option<JoinHandle<()>> {
        None
    }

    /// Provider opt-in: why the agent waits to call its model again, for one
    /// that retries without a word on the ACP wire. Shown as a degraded stream
    /// while a prompt is outstanding, until the agent's next event.
    fn provider_retries(&self) -> Option<ProviderRetries> {
        None
    }

    /// Remove `session_id`, which this runtime opened with `session/new` and
    /// closes without ever having sent it a prompt (a prewarmed conversation
    /// nobody used), from the agent's history. Called while the agent process
    /// still runs, after `session/close`. Default: the agent keeps no such
    /// session, so there is nothing to remove.
    async fn discard_unprompted_session(&self, _session_id: &str) -> Result<(), RuntimeError> {
        Ok(())
    }

    /// Complete inventory of foreign MCP servers that can shadow an attached
    /// server. Return None if the inventory or tool identity is uncertain.
    /// The host alone decides which attached tools may skip a permission.
    async fn foreign_mcp_servers(&self, _cwd: &Path) -> Option<Vec<String>> {
        None
    }

    /// Record the resolved name even when an override replaces the start event.
    fn record_tool_call_start(&self, _tool_call_id: &str, _tool_name: &str) {}

    /// Observe metadata after name resolution, e.g. to correlate child sessions.
    fn observe_tool_call_update(&self, _tool_call_id: &str, _tool_name: &str, _body: &Value) {}

    /// Provider opt-in: persist the latest slash-command catalog the
    /// agent pushed via ACP `available_commands_update`, scoped to the
    /// session's `cwd`. The synchronous WS `commands.get` request the
    /// FE makes before/between turns reads this back through the
    /// adapter's `runtime_slash_commands(cwd)`, so the picker reflects
    /// what the live ACP session actually advertises (built-ins +
    /// project-local) instead of duplicating discovery via HTTP.
    async fn record_available_commands(&self, _cwd: &Path, _commands: Vec<RuntimeSlashCommand>) {}
}
