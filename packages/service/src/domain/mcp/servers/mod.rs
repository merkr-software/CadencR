pub mod browser;
pub mod project;
mod project_archive_schema;
mod project_gate_schema;
mod project_merge_schema;
mod project_schedule_schema;
mod project_schema;
mod project_ui_schema;
mod send_message_schema;
mod settings_schema;
pub mod workspace;

use std::borrow::Cow;
use std::sync::Arc;
use std::time::Duration;

use rmcp::model::{
    CacheScope, Implementation, ListToolsResult, ProtocolVersion, ServerCapabilities, ServerConfig,
    Tool,
};

use self::{browser::BrowserServer, project::ProjectServer, workspace::WorkspaceServer};
use super::context::McpContext;

/// MCP server families that can be served.
///
/// `cadencr-browser` owns in-app Browser automation. Workspace/session tools
/// are intentionally not exposed here because they will move to a future
/// `cadencr-workspace` MCP server.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AgentType {
    Browser,
    Project,
    Workspace,
}

impl AgentType {
    pub const ALL: &'static [AgentType] =
        &[AgentType::Browser, AgentType::Project, AgentType::Workspace];

    pub(crate) fn owns_tool(self, tool: &str) -> bool {
        match self {
            Self::Browser => super::tools::browser::BROWSER_TOOL_NAMES.contains(&tool),
            Self::Project => project_schema::PROJECT_TOOL_NAMES.contains(&tool),
            Self::Workspace => workspace::WORKSPACE_TOOL_NAMES.contains(&tool),
        }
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

/// Names of tools that the agent must expose for the MCP server to be
/// considered healthy. Check the orchestration-critical tools so a client
/// cannot report a partially loaded server as connected.
pub fn cadencr_mcp_required_tools(server_name: &str) -> &'static [&'static str] {
    match server_name {
        "cadencr-project" => &["project_spawn_session", "project_link_sessions"],
        "cadencr-workspace" => &["workspace_list_projects", "workspace_send_session_message"],
        _ => &[],
    }
}

/// How long an agent CLI should let one call to the named server's tools run,
/// for a CLI that bounds MCP calls by default; `None` keeps its default.
/// `cadencr-project` holds `project_ask_ui` open until the user answers, and
/// the service ends that wait itself after `UI_ASK_TIMEOUT`: the CLI's bound
/// leaves a margin so the agent reads that outcome, not a transport timeout.
pub fn cadencr_mcp_tool_timeout(server_name: &str) -> Option<Duration> {
    (server_name == mcp_server_name(AgentType::Project))
        .then(|| crate::domain::ui_asks::UI_ASK_TIMEOUT + Duration::from_secs(60))
}

/// Whether the named server runs any tool that requires the elicitation
/// approval flow. After the ws-feature removal no tools require approval
/// elicitation; this always returns `false` but is kept so callers in the
/// codex adapter don't have to be rewritten.
pub fn cadencr_mcp_uses_approval_elicitation(_server_name: &str) -> bool {
    false
}

/// Whether a specific tool requires approval elicitation. Always `false`
/// in the post-cleanup world — see `cadencr_mcp_uses_approval_elicitation`.
#[allow(dead_code)]
pub fn cadencr_mcp_tool_requires_approval_elicitation(
    _server_name: &str,
    _tool_name: &str,
) -> bool {
    false
}

/// A type-erased MCP server wrapper.
pub enum McpServer {
    Browser(BrowserServer),
    Project(ProjectServer),
    Workspace(WorkspaceServer),
}

/// Create the MCP server for the given agent type.
pub fn create_mcp_server(agent_type: AgentType, ctx: Arc<McpContext>) -> McpServer {
    match agent_type {
        AgentType::Browser => McpServer::Browser(BrowserServer::new(ctx)),
        AgentType::Project => McpServer::Project(ProjectServer::new(ctx)),
        AgentType::Workspace => McpServer::Workspace(WorkspaceServer::new(ctx)),
    }
}

/// How Cadencr runs one of its own MCP servers: `<service> … mcp-serve
/// --agent-type <short name>` (the `mcp-serve` CLI command). Attaching a server
/// and recognizing an attached one both use these.
pub const MCP_SERVE_SUBCOMMAND: &str = "mcp-serve";
pub const AGENT_TYPE_FLAG: &str = "--agent-type";

/// Returns the MCP server name string for the given agent type.
#[allow(dead_code)]
pub fn mcp_server_name(agent_type: AgentType) -> String {
    format!("cadencr-{}", agent_type.short_name())
}

/// Keep the initialize fallback compatible with clients using the legacy lifecycle.
const DEFAULT_PROTOCOL_VERSION: ProtocolVersion = ProtocolVersion::V_2025_11_25;

/// Versions covered by our wire tests. Modern discovery avoids rmcp 3.1.1's
/// broken transition from a rejected discover probe to legacy initialize.
fn supported_protocol_versions() -> Cow<'static, [ProtocolVersion]> {
    const SUPPORTED: &[ProtocolVersion] = &[
        ProtocolVersion::V_2024_11_05,
        ProtocolVersion::V_2025_03_26,
        ProtocolVersion::V_2025_06_18,
        ProtocolVersion::V_2025_11_25,
        ProtocolVersion::V_2026_07_28,
    ];
    Cow::Borrowed(SUPPORTED)
}

/// rmcp's constructor omits SEP-2549 fields required by the modern protocol.
/// Keep catalogs private to the connection's scope and immediately revalidatable.
fn tool_list_result(_ctx: &McpContext, tools: Vec<Tool>) -> ListToolsResult {
    #[cfg(unix)]
    if let Some(reporter) = &_ctx.connection_reporter {
        reporter.tools_listed();
    }
    ListToolsResult::with_all_items(tools)
        .with_ttl_ms(0)
        .with_cache_scope(CacheScope::Private)
}

/// Normalize omitted MCP `tools/call` arguments (`None`) to an empty JSON object
/// so downstream handlers always receive an object payload.
fn normalize_tool_args(
    arguments: Option<serde_json::Map<String, serde_json::Value>>,
) -> serde_json::Value {
    arguments
        .map(serde_json::Value::Object)
        .unwrap_or_else(|| serde_json::json!({}))
}

/// Build the `initialize` result for the named Cadencr server: tools-only
/// capabilities, a legacy fallback version, and orchestration instructions
/// for `cadencr-project`.
fn server_info(name: &str) -> ServerConfig {
    let caps = ServerCapabilities::builder().enable_tools().build();
    let mut info = ServerConfig::new(caps).with_server_info(Implementation::new(name, "1.0.0"));
    info.protocol_version = DEFAULT_PROTOCOL_VERSION;
    if name == "cadencr-project" {
        return info.with_instructions(
            "CadencR project orchestration is reactive. Inter-agent messages, gates, and awaited replies steer active turns by default. After spawning with follow or requesting a reply, wait for automatically delivered <cadencr-gate> and <cadencr-reply> events; do not poll session tails, status, or pending gates. Queueing is opt-in through delivery=next_turn only.",
        );
    }
    info
}

#[cfg(test)]
mod tests {
    use super::{
        cadencr_mcp_required_tools, mcp_server_name, normalize_tool_args, server_info, AgentType,
    };
    use serde_json::json;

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
    fn only_the_project_server_outlasts_an_interactive_ui_ask() {
        let project = super::cadencr_mcp_tool_timeout("cadencr-project").unwrap();
        assert!(project > crate::domain::ui_asks::UI_ASK_TIMEOUT);
        assert!(project.as_secs() >= 1800);
        for name in ["cadencr-browser", "cadencr-workspace", "custom"] {
            assert_eq!(super::cadencr_mcp_tool_timeout(name), None, "{name}");
        }
    }

    #[test]
    fn required_tools_rejects_legacy_prefix() {
        assert!(cadencr_mcp_required_tools("legacy-session").is_empty());
    }

    #[test]
    fn negotiation_supports_modern_discovery_and_legacy_initialize() {
        let versions = super::supported_protocol_versions();
        assert!(versions.contains(&rmcp::model::ProtocolVersion::V_2026_07_28));
        assert!(versions.contains(&super::DEFAULT_PROTOCOL_VERSION));
        assert!(
            server_info("cadencr-project").protocol_version
                < rmcp::model::ProtocolVersion::V_2026_07_28
        );
    }

    #[test]
    fn project_server_instructions_define_reactive_delivery() {
        let instructions = server_info("cadencr-project").instructions.unwrap();
        assert!(instructions.contains("steer active turns by default"));
        assert!(instructions.contains("do not poll"));
        assert!(instructions.contains("delivery=next_turn"));
    }

    #[test]
    fn normalize_tool_args_defaults_none_to_empty_object() {
        assert_eq!(normalize_tool_args(None), json!({}));

        let mut map = serde_json::Map::new();
        map.insert("tab_id".to_string(), json!("t1"));
        assert_eq!(normalize_tool_args(Some(map)), json!({ "tab_id": "t1" }));
    }
}
