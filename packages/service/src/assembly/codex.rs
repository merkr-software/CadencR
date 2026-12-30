//! Compiled with the provider table, never by the agents crate itself.

use std::sync::Arc;

use cadencr_agents::builtin_mcp::{self, trusted::CadencrMcpTrust};
use cadencr_agents::codex::{child_session, profiles};
use cadencr_agents::imports::CodexHistory;
pub use cadencr_codex::CodexAdapter;
use cadencr_codex::{CodexHost, McpServerOptions};

pub(crate) static HOST: CodexHost = CodexHost {
    conversation_history: Some(&CodexHistory),
    child_session,
    ssh_auth_sock_parent: cadencr_base::shared::ssh_env::current_ssh_auth_sock_parent,
    private_temp_dir: cadencr_base::shared::private_temp::private_temp_dir,
    mcp_server_options: |name| McpServerOptions {
        tool_timeout: builtin_mcp::cadencr_mcp_tool_timeout(name),
        approval_elicitation: builtin_mcp::cadencr_mcp_uses_approval_elicitation(name),
        tool_names: builtin_mcp::cadencr_mcp_tool_names(name),
    },
    mcp_approval: |injected, foreign| {
        let trust = CadencrMcpTrust::injected_in(injected).shadowed_by(foreign);
        Arc::new(move |server, tool, automatic| trust.allows(server, tool, automatic))
    },
};

pub(crate) fn adapter() -> CodexAdapter {
    CodexAdapter::new(&profiles::CodexProfiles, &HOST)
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use cadencr_agents::adapter::RuntimeMcpServerConfig;

    use super::{builtin_mcp, HOST};

    /// Every Cadencr server as the prompt pipeline attaches it. Built here:
    /// this file also compiles in the façade, without the host's test support.
    fn attached_servers() -> HashMap<String, RuntimeMcpServerConfig> {
        let command = std::env::current_exe().expect("test binary path");
        builtin_mcp::AgentType::ALL
            .iter()
            .map(|agent| {
                let args = [
                    builtin_mcp::MCP_SERVE_SUBCOMMAND,
                    builtin_mcp::AGENT_TYPE_FLAG,
                    agent.short_name(),
                ];
                let config = RuntimeMcpServerConfig::Stdio {
                    command: command.to_string_lossy().into_owned(),
                    args: Some(args.map(String::from).to_vec()),
                    env: None,
                };
                (builtin_mcp::mcp_server_name(*agent), config)
            })
            .collect()
    }

    /// The tools of each attached server that a thread is opened with approved.
    fn approved(foreign: &[&str], automatic: bool) -> Vec<&'static str> {
        let servers = attached_servers();
        let trust = (HOST.mcp_approval)(Some(&servers), &mut foreign.iter().copied());
        servers
            .keys()
            .flat_map(|server| {
                let tools = (HOST.mcp_server_options)(server).tool_names;
                assert!(!tools.is_empty(), "{server}");
                tools
                    .iter()
                    .copied()
                    .filter(|tool| trust(server, tool, automatic))
                    .collect::<Vec<_>>()
            })
            .collect()
    }

    const ALWAYS: [&str; 4] = [
        "browser_open_url",
        "project_ask_ui",
        "project_visual_create",
        "project_visual_read",
    ];
    const AUTOMATIC: [&str; 3] = [
        "project_spawn_session",
        "project_list_sessions",
        "workspace_read_session",
    ];
    const NEVER: [&str; 5] = [
        "project_respond_gate",
        "project_update_settings",
        "workspace_update_settings",
        "browser_evaluate",
        "browser_open_external_url",
    ];

    #[test]
    fn the_host_lists_its_tools_for_the_trust_policy_to_approve() {
        let automatic = approved(&[], true);
        let default = approved(&[], false);
        for tool in ALWAYS {
            assert!(
                automatic.contains(&tool) && default.contains(&tool),
                "{tool}"
            );
        }
        for tool in AUTOMATIC {
            assert!(automatic.contains(&tool), "{tool}");
            assert!(!default.contains(&tool), "{tool}");
        }
        for tool in NEVER {
            assert!(
                !automatic.contains(&tool) && !default.contains(&tool),
                "{tool}"
            );
        }
        assert!((HOST.mcp_server_options)("custom").tool_names.is_empty());
    }

    #[test]
    fn a_shadowed_server_has_no_approved_tool() {
        let approved = approved(&["cadencr_project"], true);
        assert!(!approved.iter().any(|tool| tool.starts_with("project_")));
        assert!(approved.contains(&"workspace_read_session"));
    }
}
