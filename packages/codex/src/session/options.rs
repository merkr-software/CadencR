use std::path::PathBuf;

use crate::host::McpApproval;
use crate::prompt_suggestion::PromptSuggestions;
use cadencr_agent_api::adapter::{RuntimeAccessMode, RuntimePermissionMode};

pub(crate) struct CodexSessionOptions {
    pub(crate) host: &'static crate::CodexHost,
    pub(crate) model: Option<String>,
    pub(crate) effort: Option<String>,
    pub(crate) effective_model: Option<String>,
    pub(crate) effective_effort: Option<String>,
    pub(crate) summary: Option<String>,
    pub(crate) native_fast_mode: bool,
    pub(crate) fast_mode: Option<bool>,
    pub(crate) permission_mode: Option<RuntimePermissionMode>,
    pub(crate) access_mode: Option<RuntimeAccessMode>,
    pub(crate) cwd: PathBuf,
    pub(crate) context_window: Option<u64>,
    /// Which attached Cadencr servers have unambiguous identities.
    pub(crate) mcp_trust: McpApproval,
    /// Values masked in the app-server's stderr when its death is reported.
    pub(crate) stderr_secrets: Vec<String>,
    pub(crate) suggestions: PromptSuggestions,
}
