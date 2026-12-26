use std::future::Future;
use std::sync::Arc;

use rmcp::{
    handler::server::ServerHandler,
    model::{
        CallToolRequestParams, CallToolResponse, ErrorData, ListToolsResult,
        PaginatedRequestParams, ServerConfig, Tool,
    },
    service::{RequestContext, RoleServer},
};
use serde_json::json;

use crate::domain::agents::builtin_mcp::tool_names::WORKSPACE_TOOL_NAMES;
use crate::domain::mcp::context::McpContext;
use crate::domain::mcp::settings_tool::SettingsTool;
use crate::domain::mcp::tools::workspace::run_workspace_tool;

use super::server_info;
use super::tool_annotations::annotated_tool;
use super::workspace_conversation_schema;

pub struct WorkspaceServer {
    ctx: Arc<McpContext>,
}

impl WorkspaceServer {
    pub fn new(ctx: Arc<McpContext>) -> Self {
        Self { ctx }
    }
}

pub(super) fn tools() -> Vec<Tool> {
    WORKSPACE_TOOL_NAMES
        .into_iter()
        .map(|name| annotated_tool(name, tool_description(name), tool_schema(name)))
        .collect()
}

fn tool_description(name: &str) -> &'static str {
    if let Some(description) = workspace_conversation_schema::description(name) {
        return description;
    }
    match name {
        "workspace_list_projects" => "List CadencR projects (ids and paths).",
        "workspace_read_session" => "Read a CadencR session by id with project metadata.",
        "workspace_read_sessions" => {
            "Search CadencR sessions and messages across projects with filters."
        }
        "workspace_read_session_outcomes" => {
            "How several sessions of any project ended, in one call: status, turn state, last assistant text, later error."
        }
        "workspace_session_graph" => {
            "Read the spawn/reference/message graph between CadencR sessions."
        }
        "workspace_recent_activity" => "Read recent CadencR activity across projects.",
        "workspace_send_session_message" => {
            "Send a provenance-tracked message to a session in any CadencR project. It steers the active target turn by default."
        }
        "workspace_get_settings" => {
            super::settings_schema::get_description(SettingsTool::Workspace)
        }
        "workspace_update_settings" => {
            super::settings_schema::update_description(SettingsTool::Workspace)
        }
        _ => "Search CadencR workspace history.",
    }
}

fn tool_schema(name: &str) -> serde_json::Value {
    let schema = match name {
        "workspace_read_session" => json!({
            "type": "object",
            "properties": {
                "session_id": { "type": "number" },
                "query": { "type": "string" },
                "roles": { "type": "array", "items": { "type": "string" } },
                "message_types": { "type": "array", "items": { "type": "string" } },
                "after_message_id": { "type": "number" },
                "before_message_id": { "type": "number" },
                "include_metadata": { "type": "boolean" },
                "limit": { "type": "number" }
            },
            "required": ["session_id"]
        }),
        "workspace_read_sessions" => json!({
            "type": "object",
            "properties": {
                "query": { "type": "string" },
                "project_ids": { "type": "array", "items": { "type": "number" } },
                "roles": { "type": "array", "items": { "type": "string" } },
                "message_types": { "type": "array", "items": { "type": "string" } },
                "providers": { "type": "array", "items": { "type": "string" } },
                "models": { "type": "array", "items": { "type": "string" } },
                "statuses": { "type": "array", "items": { "type": "string" } },
                "tool_names": { "type": "array", "items": { "type": "string" } },
                "created_after": { "type": "string" },
                "created_before": { "type": "string" },
                "limit": { "type": "number" },
                "cursor": {
                    "type": "object",
                    "properties": {
                        "before_message_id": { "type": "number" }
                    }
                },
                "snippet_chars": { "type": "number" }
            }
        }),
        "workspace_read_session_outcomes" => super::outcomes_schema::schema(),
        "workspace_session_graph" => json!({
            "type": "object",
            "properties": {
                "session_id": { "type": "number" },
                "limit": { "type": "number" }
            }
        }),
        "workspace_recent_activity" => json!({
            "type": "object",
            "properties": {
                "limit": { "type": "number" },
                "snippet_chars": { "type": "number" }
            }
        }),
        "workspace_send_session_message" => super::send_message_schema::schema(
            "Target session id in any CadencR project, including a cross-project worker.",
        ),
        "workspace_get_settings" => super::settings_schema::get_schema(SettingsTool::Workspace),
        "workspace_update_settings" => {
            super::settings_schema::update_schema(SettingsTool::Workspace)
        }
        _ => workspace_conversation_schema::schema(name)
            .unwrap_or_else(|| json!({ "type": "object", "properties": {} })),
    };
    document_schema(name, schema)
}

fn document_schema(tool_name: &str, mut schema: serde_json::Value) -> serde_json::Value {
    let Some(properties) = schema["properties"].as_object_mut() else {
        return schema;
    };
    for (property, value) in properties {
        if value.get("description").is_none() {
            value["description"] =
                serde_json::Value::String(property_description(tool_name, property));
        }
    }
    schema
}

fn property_description(tool_name: &str, property: &str) -> String {
    match property {
        "session_id" => "Session id to read, or graph anchor.".into(),
        "query" => "Full-text search query.".into(),
        "roles" => "Message roles to keep, e.g. user, assistant, tool.".into(),
        "message_types" => "message_type values to keep, e.g. text, tool_call, tool_result.".into(),
        "after_message_id" => "Messages after this id.".into(),
        "before_message_id" => "Messages before this id.".into(),
        "include_metadata" => "Include provenance metadata.".into(),
        "limit" => "Maximum rows/messages (clamped).".into(),
        "project_ids" => "Only these project ids.".into(),
        "providers" => {
            "Only these provider ids, e.g. claude_code, codex_cli, cursor, opencode.".into()
        }
        "models" => "Only these model ids.".into(),
        "statuses" => "Only these session statuses, e.g. running, paused, completed.".into(),
        "tool_names" => "Only messages using these tools.".into(),
        "created_after" => "Messages created at or after this timestamp.".into(),
        "created_before" => "Messages created before this timestamp.".into(),
        "cursor" => "The previous page's next_cursor, unchanged.".into(),
        "snippet_chars" => "Maximum characters per result snippet.".into(),
        _ => format!("Input parameter `{property}` for {tool_name}."),
    }
}

impl ServerHandler for WorkspaceServer {
    fn get_info(&self) -> ServerConfig {
        server_info("cadencr-workspace")
    }

    fn supported_protocol_versions(
        &self,
    ) -> std::borrow::Cow<'static, [rmcp::model::ProtocolVersion]> {
        super::supported_protocol_versions()
    }

    fn list_tools(
        &self,
        _request: Option<PaginatedRequestParams>,
        _context: RequestContext<RoleServer>,
    ) -> impl Future<Output = Result<ListToolsResult, ErrorData>> + Send + '_ {
        std::future::ready(Ok(super::tool_list_result(&self.ctx, tools())))
    }

    async fn call_tool(
        &self,
        request: CallToolRequestParams,
        _context: RequestContext<RoleServer>,
    ) -> Result<CallToolResponse, ErrorData> {
        let args = super::normalize_tool_args(request.arguments);
        Ok(
            run_workspace_tool(request.name.as_ref(), args, self.ctx.clone())
                .await
                .into(),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::tools;

    #[test]
    fn workspace_read_sessions_schema_exposes_all_filter_inputs() {
        let tools = tools();
        let tool = tools
            .iter()
            .find(|tool| tool.name == "workspace_read_sessions")
            .expect("workspace_read_sessions tool");
        let schema = serde_json::to_value(&tool.input_schema).expect("schema json");

        assert_eq!(schema["properties"]["models"]["items"]["type"], "string");
        assert_eq!(
            schema["properties"]["tool_names"]["items"]["type"],
            "string"
        );
        assert_eq!(schema["properties"]["cursor"]["type"], "object");
        assert_eq!(
            schema["properties"]["cursor"]["properties"]["before_message_id"]["type"],
            "number"
        );
    }

    #[test]
    fn workspace_read_session_schema_exposes_pagination_and_filter_inputs() {
        let tools = tools();
        let tool = tools
            .iter()
            .find(|tool| tool.name == "workspace_read_session")
            .expect("workspace_read_session tool");
        let schema = serde_json::to_value(&tool.input_schema).expect("schema json");

        assert_eq!(schema["properties"]["query"]["type"], "string");
        assert_eq!(schema["properties"]["roles"]["items"]["type"], "string");
        assert_eq!(
            schema["properties"]["message_types"]["items"]["type"],
            "string"
        );
        assert_eq!(schema["properties"]["after_message_id"]["type"], "number");
        assert_eq!(schema["properties"]["before_message_id"]["type"], "number");
    }

    #[test]
    fn workspace_session_graph_schema_exposes_session_filter() {
        let tools = tools();
        let tool = tools
            .iter()
            .find(|tool| tool.name == "workspace_session_graph")
            .expect("workspace_session_graph tool");
        let schema = serde_json::to_value(&tool.input_schema).expect("schema json");

        assert_eq!(schema["properties"]["session_id"]["type"], "number");
        assert_eq!(schema["properties"]["limit"]["type"], "number");
    }

    #[test]
    fn workspace_recent_activity_schema_exposes_limit_inputs() {
        let tools = tools();
        let tool = tools
            .iter()
            .find(|tool| tool.name == "workspace_recent_activity")
            .expect("workspace_recent_activity tool");
        let schema = serde_json::to_value(&tool.input_schema).expect("schema json");

        assert_eq!(schema["properties"]["limit"]["type"], "number");
        assert_eq!(schema["properties"]["snippet_chars"]["type"], "number");
    }

    #[test]
    fn workspace_send_message_schema_supports_cross_project_follow_up_options() {
        let tools = tools();
        let tool = tools
            .iter()
            .find(|tool| tool.name == "workspace_send_session_message")
            .expect("workspace_send_session_message tool");
        let schema = serde_json::to_value(&tool.input_schema).expect("schema json");

        let required = schema["required"].as_array().expect("required fields");
        assert!(required.iter().any(|value| value == "target_session_id"));
        assert!(required.iter().any(|value| value == "message"));
        assert_eq!(
            schema["properties"]["delivery"]["default"],
            "steer_current_turn"
        );
        let reply_modes = schema["properties"]["reply"]["enum"]
            .as_array()
            .expect("reply modes");
        assert!(reply_modes.iter().any(|value| value == "on_turn_end"));
        assert!(schema["properties"]["target_session_id"]["description"]
            .as_str()
            .is_some_and(|description| description.contains("any CadencR project")));
        assert!(
            schema["properties"]["link_to_current_session"]["description"]
                .as_str()
                .is_some_and(|description| description.contains("messaged session link"))
        );
        assert!(tool
            .description
            .as_deref()
            .unwrap()
            .contains("any CadencR project"));
    }

    #[test]
    fn workspace_tool_schemas_document_every_input() {
        for tool in tools() {
            let schema = serde_json::to_value(&tool.input_schema).expect("schema json");
            let properties = schema["properties"].as_object().expect("properties");
            for (name, property) in properties {
                assert!(
                    property["description"]
                        .as_str()
                        .is_some_and(|value| !value.is_empty()),
                    "{}.{name} is missing a description",
                    tool.name
                );
            }
        }
    }
}
