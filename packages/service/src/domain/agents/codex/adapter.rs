//! Compiled by the service façade and the host unit-test harness only.

use std::sync::Arc;

use super::{child_session, profiles};
use crate::domain::mcp::{servers, trusted::CadencrMcpTrust};
pub use cadencr_codex::CodexAdapter;
use cadencr_codex::{CodexHost, McpServerOptions};

pub(super) static HOST: CodexHost = CodexHost {
    child_session,
    ssh_auth_sock_parent: crate::shared::ssh_env::current_ssh_auth_sock_parent,
    private_temp_dir: crate::shared::private_temp::private_temp_dir,
    mcp_server_options: |name| McpServerOptions {
        tool_timeout: servers::cadencr_mcp_tool_timeout(name),
        approval_elicitation: servers::cadencr_mcp_uses_approval_elicitation(name),
    },
    mcp_approval: |injected, foreign| {
        let trust = CadencrMcpTrust::injected_in(injected).shadowed_by(foreign);
        Arc::new(move |server, tool, automatic| trust.allows(server, tool, automatic))
    },
};

pub(crate) fn adapter() -> CodexAdapter {
    CodexAdapter::new(&profiles::CodexProfiles, &HOST)
}
