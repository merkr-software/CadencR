mod browser;
mod outcomes_schema;
mod project;
mod project_archive_schema;
mod project_goal_schema;
mod project_merge_schema;
mod project_node_schema;
mod project_review_schema;
mod project_schedule_schema;
mod project_schema;
mod project_session_schema;
mod project_ui_schema;
mod project_visual_schema;
mod send_message_schema;
mod settings_schema;
mod tool_annotations;
mod workspace;
mod workspace_conversation_schema;

#[cfg(feature = "test-support")]
pub use project_session_schema::project_spawn_session_schema;

use std::borrow::Cow;
use std::sync::Arc;

use rmcp::model::{
    CacheScope, Implementation, ListToolsResult, ProtocolVersion, ServerCapabilities, ServerConfig,
    Tool,
};

use self::{browser::BrowserServer, project::ProjectServer, workspace::WorkspaceServer};
use super::context::McpContext;
use cadencr_agents::builtin_mcp::AgentType;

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
/// capabilities and a legacy fallback version. No server instructions: a
/// client such as Claude Code puts them in every model request, while the
/// reactive orchestration contract (wait for `<cadencr-gate>` and
/// `<cadencr-reply>`, never poll, `delivery=next_turn` to queue) already sits
/// in the descriptions of the tools that start it, which a deferring client
/// loads only when the agent uses them.
fn server_info(name: &str) -> ServerConfig {
    let caps = ServerCapabilities::builder().enable_tools().build();
    let mut info = ServerConfig::new(caps).with_server_info(Implementation::new(name, "1.0.0"));
    info.protocol_version = DEFAULT_PROTOCOL_VERSION;
    info
}

#[cfg(test)]
mod tests {
    use super::{normalize_tool_args, server_info, AgentType};
    use cadencr_agents::builtin_mcp::mcp_server_name;
    use serde_json::json;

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
    fn no_server_sends_instructions() {
        for agent in AgentType::ALL {
            let name = mcp_server_name(*agent);
            assert_eq!(server_info(&name).instructions, None, "{name}");
        }
    }

    #[test]
    fn normalize_tool_args_defaults_none_to_empty_object() {
        assert_eq!(normalize_tool_args(None), json!({}));

        let mut map = serde_json::Map::new();
        map.insert("tab_id".to_string(), json!("t1"));
        assert_eq!(normalize_tool_args(Some(map)), json!({ "tab_id": "t1" }));
    }
}
