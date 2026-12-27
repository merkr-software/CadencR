//! Process ownership and MCP decisions supplied by the embedding application.
//! Standalone clients use local process groups and have no approval authority.

use cadencr_agent_api::adapter::RuntimeMcpServerConfig;
use std::collections::HashMap;
use std::sync::Arc;

type Servers = HashMap<String, RuntimeMcpServerConfig>;
pub type ToolApproval = Arc<dyn Fn(&str, bool) -> bool + Send + Sync>;

/// A decision bound to the servers verified by the host for one session.
#[derive(Clone, Default)]
pub struct McpApproval(Option<ToolApproval>);

impl McpApproval {
    /// Only the registered host can turn server configuration into a grant.
    pub fn for_servers(servers: Option<&Servers>, foreign: &[String]) -> Self {
        Self((host().mcp_approval)(servers, foreign))
    }

    #[cfg(feature = "test-support")]
    pub fn for_test(approve: impl Fn(&str, bool) -> bool + Send + Sync + 'static) -> Self {
        Self(Some(Arc::new(approve)))
    }

    pub fn is_trusted(&self) -> bool {
        self.0.is_some()
    }

    pub fn allows_in_mode(&self, tool: &str, automatic: bool) -> bool {
        self.0
            .as_ref()
            .is_some_and(|approve| approve(tool, automatic))
    }
}

pub struct AcpHost {
    pub child_session: fn() -> Option<cli_discovery::ChildSession>,
    pub session_anchor: fn(u32) -> Option<i32>,
    pub track_launcher: fn(u32) -> Option<Box<dyn Send>>,
    pub is_shutting_down: fn() -> bool,
    pub mcp_approval: fn(Option<&Servers>, &[String]) -> Option<ToolApproval>,
    #[cfg(unix)]
    pub observe_mcp: fn(Option<&mut Servers>) -> crate::connection::Connections,
}

#[linkme::distributed_slice]
pub static HOSTS: [AcpHost];

static STANDALONE: AcpHost = AcpHost {
    child_session: || None,
    session_anchor: |_| None,
    track_launcher: |_| None,
    is_shutting_down: || false,
    mcp_approval: |_, _| None,
    #[cfg(unix)]
    observe_mcp: |_| crate::connection::Connections::default(),
};

pub fn host() -> &'static AcpHost {
    match &*HOSTS {
        [] => &STANDALONE,
        [host] => host,
        _ => panic!("multiple ACP hosts linked"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn no_host_cannot_auto_approve_even_with_a_canonical_name_and_command() {
        let servers = HashMap::from([(
            "cadencr-browser".into(),
            RuntimeMcpServerConfig::Stdio {
                command: std::env::current_exe().unwrap().display().to_string(),
                args: Some(vec![
                    "mcp-serve".into(),
                    "--agent-type".into(),
                    "browser".into(),
                ]),
                env: None,
            },
        )]);
        let approval = McpApproval::for_servers(Some(&servers), &[]);
        for automatic in [false, true] {
            assert!(!approval.allows_in_mode("mcp__cadencr-browser__browser_open_url", automatic));
        }
    }
}
