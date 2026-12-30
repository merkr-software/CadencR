//! Services supplied at registration. Only interactive sessions need a process
//! observer. Probes and naming launches keep the SDK's default lifetime.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use cadencr_agent_api::adapter::{ConversationHistorySource, RuntimeMcpServerConfig};
use codex_app_server_sdk_rs::ChildSession;

/// Authorization bound to one thread, after the host verifies ownership
/// and rules out names shadowed by native servers.
pub type McpApproval = Arc<dyn Fn(&str, &str, bool) -> bool + Send + Sync>;

pub(crate) type ApprovalFactory = fn(
    Option<&HashMap<String, RuntimeMcpServerConfig>>,
    &mut dyn Iterator<Item = &str>,
) -> McpApproval;

#[derive(Default)]
pub struct McpServerOptions {
    pub tool_timeout: Option<Duration>,
    pub approval_elicitation: bool,
    /// The tools of a server the host runs itself, for the thread config to
    /// list those [`McpApproval`] allows. Empty for every other server.
    pub tool_names: &'static [&'static str],
}

pub struct CodexHost {
    /// The rollouts Codex saves, for the host to import.
    pub conversation_history: Option<&'static dyn ConversationHistorySource>,
    pub child_session: fn() -> Option<ChildSession>,
    pub ssh_auth_sock_parent: fn() -> Option<PathBuf>,
    pub private_temp_dir: fn() -> Result<PathBuf, String>,
    pub mcp_server_options: fn(&str) -> McpServerOptions,
    pub mcp_approval: ApprovalFactory,
}
