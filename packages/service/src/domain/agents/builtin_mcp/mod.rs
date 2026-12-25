//! What an agent runtime knows about CadencR's own MCP servers: their names,
//! their tools, how one is launched, when an attached one is trusted, and
//! whether its connection is alive. The `mcp` domain serves the tools.

use std::time::Duration;

#[cfg(unix)]
pub(crate) mod connection;
pub mod tool_names;
pub mod trusted;

/// MCP server families that can be served.
///
/// `cadencr-browser` owns in-app Browser automation, `cadencr-project` the
/// tools scoped to one project, and `cadencr-workspace` those that reach
/// across projects.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AgentType {
    Browser,
    Project,
    Workspace,
}

impl AgentType {
    pub const ALL: &'static [AgentType] =
        &[AgentType::Browser, AgentType::Project, AgentType::Workspace];

    pub(crate) fn tool_names(self) -> &'static [&'static str] {
        match self {
            Self::Browser => &tool_names::BROWSER_TOOL_NAMES,
            Self::Project => &tool_names::PROJECT_TOOL_NAMES,
            Self::Workspace => &tool_names::WORKSPACE_TOOL_NAMES,
        }
    }

    pub(crate) fn owns_tool(self, tool: &str) -> bool {
        self.tool_names().contains(&tool)
    }

    /// Short identifier used in MCP server names (`cadencr-<short>`).
    pub fn short_name(self) -> &'static str {
        match self {
            Self::Browser => "browser",
            Self::Project => "project",
            Self::Workspace => "workspace",
        }
    }
}

impl std::str::FromStr for AgentType {
    type Err = String;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        AgentType::ALL
            .iter()
            .copied()
            .find(|t| t.short_name() == s)
            .ok_or_else(|| format!("Unknown agent type: {s}"))
    }
}

/// How Cadencr runs one of its own MCP servers: `<service> … mcp-serve
/// --agent-type <short name>` (the `mcp-serve` CLI command). Attaching a server
/// and recognizing an attached one both use these.
pub const MCP_SERVE_SUBCOMMAND: &str = "mcp-serve";
pub const AGENT_TYPE_FLAG: &str = "--agent-type";

/// Returns the MCP server name string for the given agent type.
pub fn mcp_server_name(agent_type: AgentType) -> String {
    format!("cadencr-{}", agent_type.short_name())
}

/// How long an interactive UI ask (`project_ask_ui`) waits for the user before
/// the agent gets `timeout`.
pub const UI_ASK_TIMEOUT: Duration = Duration::from_secs(30 * 60);

/// How long an agent CLI should let one call to the named server's tools run,
/// for a CLI that bounds MCP calls by default; `None` keeps its default.
/// `cadencr-project` holds `project_ask_ui` open until the user answers, and
/// the service ends that wait itself after [`UI_ASK_TIMEOUT`]: the CLI's bound
/// leaves a margin so the agent reads that outcome, not a transport timeout.
pub fn cadencr_mcp_tool_timeout(server_name: &str) -> Option<Duration> {
    (server_name == mcp_server_name(AgentType::Project))
        .then(|| UI_ASK_TIMEOUT + Duration::from_secs(60))
}

/// The tools of the named Cadencr server; empty for any other server.
pub fn cadencr_mcp_tool_names(server_name: &str) -> &'static [&'static str] {
    AgentType::ALL
        .iter()
        .find(|agent| mcp_server_name(**agent) == server_name)
        .map_or(&[], |agent| agent.tool_names())
}

/// Whether the named server runs any tool that requires the elicitation
/// approval flow. After the ws-feature removal no tools require approval
/// elicitation; this always returns `false` but is kept so callers in the
/// codex adapter don't have to be rewritten.
pub fn cadencr_mcp_uses_approval_elicitation(_server_name: &str) -> bool {
    false
}

#[cfg(test)]
mod tests {
    use super::{mcp_server_name, AgentType};
    use crate::domain::agents::adapter::cadencr_mcp_required_tools;

    #[test]
    fn mcp_server_name_uses_current_cadencr_prefix() {
        assert_eq!(mcp_server_name(AgentType::Browser), "cadencr-browser");
        assert_eq!(mcp_server_name(AgentType::Project), "cadencr-project");
        assert_eq!(mcp_server_name(AgentType::Workspace), "cadencr-workspace");
    }

    #[test]
    fn required_tools_match_each_cadencr_server_contract() {
        assert_eq!(
            cadencr_mcp_required_tools("cadencr-browser"),
            &[] as &[&str]
        );
        assert_eq!(
            cadencr_mcp_required_tools("cadencr-project"),
            &["project_spawn_session", "project_link_sessions"]
        );
        assert_eq!(
            cadencr_mcp_required_tools("cadencr-workspace"),
            &["workspace_list_projects", "workspace_send_session_message"]
        );
    }

    #[test]
    fn required_tools_rejects_legacy_prefix() {
        assert!(cadencr_mcp_required_tools("legacy-session").is_empty());
    }

    #[test]
    fn only_the_project_server_outlasts_an_interactive_ui_ask() {
        let project = super::cadencr_mcp_tool_timeout("cadencr-project").unwrap();
        assert!(project > super::UI_ASK_TIMEOUT);
        assert!(project.as_secs() >= 1800);
        for name in ["cadencr-browser", "cadencr-workspace", "custom"] {
            assert_eq!(super::cadencr_mcp_tool_timeout(name), None, "{name}");
        }
    }
}
