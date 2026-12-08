use std::path::PathBuf;

use crate::domain::agents::adapter::{RuntimeAccessMode, RuntimePermissionMode};
use crate::domain::mcp::trusted::CadencrMcpTrust;

pub(in crate::domain::agents::codex) struct CodexSessionOptions {
    pub(in crate::domain::agents::codex) model: Option<String>,
    pub(in crate::domain::agents::codex) effort: Option<String>,
    pub(in crate::domain::agents::codex) effective_model: Option<String>,
    pub(in crate::domain::agents::codex) effective_effort: Option<String>,
    pub(in crate::domain::agents::codex) summary: Option<String>,
    pub(in crate::domain::agents::codex) native_fast_mode: bool,
    pub(in crate::domain::agents::codex) fast_mode: Option<bool>,
    pub(in crate::domain::agents::codex) permission_mode: Option<RuntimePermissionMode>,
    pub(in crate::domain::agents::codex) access_mode: Option<RuntimeAccessMode>,
    pub(in crate::domain::agents::codex) cwd: PathBuf,
    pub(in crate::domain::agents::codex) context_window: Option<u64>,
    /// Which attached Cadencr servers have unambiguous identities.
    pub(in crate::domain::agents::codex) mcp_trust: CadencrMcpTrust,
    /// Values masked in the app-server's stderr when its death is reported.
    pub(in crate::domain::agents::codex) stderr_secrets: Vec<String>,
}
