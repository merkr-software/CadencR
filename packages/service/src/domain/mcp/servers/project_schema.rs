use rmcp::model::Tool;
use serde_json::{json, Value};

use crate::domain::agents::providers::{provider_alias_metadata, valid_provider_ids};
use crate::domain::mcp::settings_tool::SettingsTool;

use super::project_node_schema::on_any_machine;

pub(super) const PROJECT_TOOL_NAMES: [&str; 26] = [
    "project_list_sessions",
    "project_read_session",
    "project_read_session_tail",
    "project_get_session_status",
    "project_get_worktree_status",
    "project_find_related_sessions",
    "project_compare_sessions",
    "project_link_sessions",
    "project_list_agent_providers",
    "project_spawn_session",
    "project_send_session_message",
    "project_list_pending_gates",
    "project_respond_gate",
    "project_create_schedule",
    "project_list_schedules",
    "project_update_schedule",
    "project_delete_schedule",
    "project_archive_session",
    "project_merge_session",
    "project_get_settings",
    "project_update_settings",
    "project_get_ui_catalog",
    "project_ask_ui",
    "project_visual_create",
    "project_visual_edit",
    "project_visual_read",
];

pub(super) fn tools() -> Vec<Tool> {
    PROJECT_TOOL_NAMES.into_iter().map(project_tool).collect()
}

fn project_tool(name: &'static str) -> Tool {
    let (description, schema) =
        delegated_project_tool(name).unwrap_or_else(|| core_project_tool(name));
    let obj: serde_json::Map<String, Value> =
        serde_json::from_value(schema).expect("schema must be an object");
    Tool::new(name, description, obj)
}

fn core_project_tool(name: &'static str) -> (&'static str, Value) {
    match name {
        "project_list_sessions" => (
            "List recent sessions in this project. Check it before spawning to avoid duplicate work.",
            list_sessions_schema(),
        ),
        "project_read_session" => (
            "Read a session of this project, paginated and filtered. With node + session_uuid instead of session_id: a session on another machine of the mesh.",
            read_session_schema(),
        ),
        "project_read_session_tail" => (
            "Recovery/debug read after a cursor. Followed gates and awaited replies arrive automatically: never poll a child's tail.",
            read_session_tail_schema(),
        ),
        "project_get_session_status" => (
            "Recovery snapshot of one session's status (or another machine's, with node). Followed events arrive automatically: never poll status to wait for a child.",
            on_any_machine(required_session_schema(), "session_id", "session_uuid"),
        ),
        "project_get_worktree_status" => (
            "Worktree path, branch, and dirty-file ownership of sessions in this project.",
            get_worktree_status_schema(),
        ),
        "project_find_related_sessions" => (
            "Search this project's session history for related work before spawning or editing.",
            find_related_sessions_schema(),
        ),
        "project_compare_sessions" => (
            "Compare two sessions of this project and their worktree status.",
            compare_sessions_schema(),
        ),
        "project_link_sessions" => (
            "Record an explicit relationship between two sessions of this project.",
            link_sessions_schema(),
        ),
        "project_list_agent_providers" => (
            "List canonical provider ids, models, and each model's thinking levels for project_spawn_session. A long catalog lists only its default model unless provider or query asks for more.",
            list_agent_providers_schema(),
        ),
        "project_spawn_session" => (
            "Create a CadencR session, in your own project unless project_id or project_path selects another (see workspace_list_projects). With follow, the child's <cadencr-gate> and <cadencr-reply> events steer your current turn: do not poll status, tails, or pending gates.",
            spawn_session_schema(),
        ),
        "project_send_session_message" => (
            "Send a provenance-tracked message to another session of this project (or another machine's, with node). It steers the active target turn by default.",
            on_any_machine(
                super::send_message_schema::schema(
                    "Current-project session id receiving the follow-up message.",
                ),
                "target_session_id",
                "target_session_uuid",
            ),
        ),
        "project_list_pending_gates" => (
            "Recovery only, after a missed or stale notification: list a linked child's pending gates. A live <cadencr-gate> already holds the request id, kind, options, and payload; never poll this tool.",
            on_any_machine(required_session_schema(), "session_id", "session_uuid"),
        ),
        "project_respond_gate" => (
            "Answer a linked child's gate with the session id, request id, kind, and payload of its automatically delivered <cadencr-gate>. A gate with from-node: answer with node + session_uuid.",
            on_any_machine(respond_gate_schema(), "session_id", "session_uuid"),
        ),
        _ => unreachable!("unknown project tool {name}"),
    }
}

fn delegated_project_tool(name: &'static str) -> Option<(&'static str, Value)> {
    Some(match name {
        "project_create_schedule"
        | "project_list_schedules"
        | "project_update_schedule"
        | "project_delete_schedule" => (
            super::project_schedule_schema::description(name),
            super::project_schedule_schema::schema(name),
        ),
        "project_archive_session" => (
            super::project_archive_schema::DESCRIPTION,
            super::project_archive_schema::schema(),
        ),
        "project_merge_session" => (
            super::project_merge_schema::DESCRIPTION,
            super::project_merge_schema::schema(),
        ),
        "project_get_ui_catalog" | "project_ask_ui" => (
            super::project_ui_schema::description(name),
            super::project_ui_schema::schema(name),
        ),
        name if super::project_visual_schema::VISUAL_TOOL_NAMES.contains(&name) => (
            super::project_visual_schema::description(name),
            super::project_visual_schema::schema(name),
        ),
        "project_get_settings" => (
            super::settings_schema::get_description(SettingsTool::Project),
            super::settings_schema::get_schema(SettingsTool::Project),
        ),
        "project_update_settings" => (
            super::settings_schema::update_description(SettingsTool::Project),
            super::settings_schema::update_schema(SettingsTool::Project),
        ),
        _ => return None,
    })
}

fn session_id_property() -> Value {
    json!({ "type": "number", "description": "Session id in this project." })
}

fn limit_property() -> Value {
    json!({ "type": "number", "description": "Maximum rows/messages (clamped)." })
}

fn include_tool_details_property() -> Value {
    json!({ "type": "boolean", "description": "Include full tool payloads (can be large)." })
}

fn include_metadata_property() -> Value {
    json!({ "type": "boolean", "description": "Include provenance metadata." })
}

fn after_message_id_property() -> Value {
    json!({ "type": "number", "description": "Messages after this id. Recovery/debug only for followed children; do not poll." })
}

fn list_sessions_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "limit": limit_property(),
            "cursor": {
                "type": "object",
                "properties": {
                    "before_session_id": { "type": "number" },
                    "before_started_at": { "type": "string" }
                },
                "description": "The previous page's next_cursor, unchanged."
            }
        }
    })
}

fn read_session_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "session_id": session_id_property(),
            "roles": { "type": "array", "items": { "type": "string" }, "description": "Message roles to keep, e.g. user, assistant, tool." },
            "message_types": { "type": "array", "items": { "type": "string" }, "description": "message_type values to keep, e.g. text, tool_call, tool_result." },
            "after_message_id": after_message_id_property(),
            "before_message_id": { "type": "number", "description": "Messages before this id." },
            "limit": limit_property(),
            "include_tool_details": include_tool_details_property(),
            "include_metadata": include_metadata_property(),
            "query": { "type": "string", "description": "Full-text search query." },
            "node": { "type": "string", "description": "Id of another machine of the mesh the session runs on (with session_uuid, instead of session_id); this machine's id is refused." },
            "session_uuid": { "type": "string", "description": "The session's cross-machine uuid, with node." }
        }
    })
}

fn read_session_tail_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "session_id": session_id_property(),
            "after_message_id": after_message_id_property(),
            "limit": limit_property(),
            "include_tool_details": include_tool_details_property(),
            "include_metadata": include_metadata_property()
        },
        "required": ["session_id"]
    })
}

fn required_session_schema() -> Value {
    json!({
        "type": "object",
        "properties": { "session_id": session_id_property() },
        "required": ["session_id"]
    })
}

fn get_worktree_status_schema() -> Value {
    json!({
        "type": "object",
        "properties": { "session_id": session_id_property() }
    })
}

fn find_related_sessions_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "query": { "type": "string", "description": "Full-text search query." },
            "limit": limit_property(),
            "snippet_chars": { "type": "number", "description": "Maximum characters per result snippet." }
        },
        "required": ["query"]
    })
}

fn compare_sessions_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "left_session_id": session_id_property(),
            "right_session_id": session_id_property()
        },
        "required": ["left_session_id", "right_session_id"]
    })
}

fn link_sessions_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "target_session_id": session_id_property(),
            "node": { "type": "string", "description": "Machine id of the mesh the target session runs on (with target_session_uuid, instead of target_session_id)." },
            "target_session_uuid": { "type": "string", "description": "The target session's cross-machine uuid, with node. Only spawned and handoff links." },
            "link_type": {
                "type": "string",
                "enum": ["spawned", "messaged", "referenced", "handoff"],
                "description": "Relationship to record."
            },
            "note": { "type": "string", "description": "Short provenance note: why this link or session exists." }
        }
    })
}

fn list_agent_providers_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "provider": { "type": "string", "description": "Provider id or alias: list only it, with its whole model catalog." },
            "query": { "type": "string", "description": "Case-insensitive text: list only models whose id or label contains it (long results are cut; add provider for all)." }
        }
    })
}

fn respond_gate_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "session_id": session_id_property(),
            "request_id": { "type": "string", "description": "Request id from the <cadencr-gate>." },
            "decision": {
                "oneOf": [
                    {"type":"object","properties":{"type":{"const":"permission"},"action":{"type":"string","enum":["allow_once","allow_always","deny"]},"message":{"type":"string"}},"required":["type","action"]},
                    {"type":"object","properties":{"type":{"const":"plan"},"action":{"type":"string","enum":["approve","request_changes","reject"]},"message":{"type":"string"}},"required":["type","action"]},
                    {"type":"object","properties":{"type":{"const":"question"},"answers":{"oneOf":[{"type":"object"},{"type":"array"},{"type":"string"}]}},"required":["type","answers"]}
                ],
                "description": "Answer matching the gate kind: permission, plan, or question."
            }
        },
        "required": ["session_id", "request_id", "decision"]
    })
}

fn spawn_session_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "title": { "type": "string", "description": "Session title." },
            "initial_message": { "type": "string", "description": "First user message. Pass it as structured argument data; serialize complete arguments safely instead of interpolating this message into source code." },
            "project_id": { "type": "number", "description": "Target project id from workspace_list_projects; omit for your own project." },
            "project_path": { "type": "string", "description": "Alternative to project_id: a registered project root path exactly as workspace_list_projects shows it. If both are given they must agree." },
            "node": { "type": "string", "description": "Machine id of the mesh to run the session on; omit for this machine. Push the branch first: another machine gets only what origin has. Followed like a local child; follow.merge, profile and permission_mode \"inherit\" are refused." },
            "provider": { "type": "string", "enum": valid_provider_ids(), "description": "Canonical provider id; common aliases are normalized." },
            "model": { "type": "string", "description": model_description() },
            "thinking_level": { "type": "string", "description": "One of the target provider/model pair's thinking_levels from project_list_agent_providers. Omitted: the last selection for that provider/model, else its default_thinking_level (a configuration profile keeps its own level)." },
            "permission_mode": { "type": "string", "description": "Omit for the provider default; \"inherit\" copies your own mode (same provider only)." },
            "codex_permission_mode": { "type": "string", "description": "Legacy access mode: default, autoReview, or fullAccess." },
            "source_note": { "type": "string", "description": "Short provenance note: why this link or session exists." },
            "branch": {
                "type": "object",
                "properties": {
                    "mode": { "type": "string", "enum": ["none", "new_project_branch", "new_worktree", "reuse_worktree", "pushed_branch"], "description": "Prefer new_worktree for independent implementation tasks. With node naming another machine: pushed_branch, new_worktree or none." },
                    "base": { "type": "string", "description": "Base branch for new_worktree/new_project_branch, usually main." },
                    "reuse_branch": { "type": "string", "description": "Existing branch for reuse_worktree, or the pushed branch for pushed_branch." }
                },
                "description": "Worktree/branch of the new session."
            },
            "follow": {
                "type": "object",
                "properties": {
                    "gates": { "type": "boolean", "default": true, "description": "Steer the child's permission, plan, and question gates to you as <cadencr-gate>." },
                    "completion": { "type": "boolean", "default": true, "description": "One <cadencr-reply> with the child's texts for the initial request, once background work and scheduled wakes settle. A new prompt or the 2 h limit can end it early as status=waiting." },
                    "merge": { "type": "boolean", "default": false, "description": "Needs branch {mode:new_worktree, base}. CadencR adds worker rules and your task to initial_message, merges the child's branch into base when it ends, and sends one <cadencr-reply> once all such children settled." }
                },
                "description": "Reactive subscription; do not poll. Without follow, only gates are followed. A deliberate child stop is not a failure: completion stays armed for a later resumed result."
            },
            "link_to_current_session": { "type": "boolean", "description": "Legacy alias of follow.gates, read only without follow." },
            "await_result": { "type": "boolean", "default": false, "description": "Legacy alias of follow.completion, read only without follow." }
        },
        "required": ["title"]
    })
}

fn model_description() -> String {
    let guidance = valid_provider_ids()
        .into_iter()
        .filter_map(|provider_id| provider_alias_metadata(&provider_id))
        .map(|metadata| format!("{}: {}", metadata.provider_id, metadata.model_guidance))
        .collect::<Vec<_>>()
        .join(" ");
    format!("Provider-specific model id. {guidance} Call project_list_agent_providers when unsure.")
}

#[cfg(test)]
mod tests {
    use super::tools;

    #[test]
    fn project_spawn_session_schema_exposes_branch_options() {
        let tools = tools();
        let tool = tools
            .iter()
            .find(|tool| tool.name == "project_spawn_session")
            .expect("project_spawn_session tool");
        let schema = serde_json::to_value(&tool.input_schema).expect("schema json");

        assert_eq!(schema["properties"]["branch"]["type"], "object");
        assert_eq!(
            schema["properties"]["branch"]["properties"]["mode"]["enum"][2],
            "new_worktree"
        );
        assert_eq!(
            schema["properties"]["branch"]["properties"]["reuse_branch"]["type"],
            "string"
        );
        assert_eq!(schema["properties"]["follow"]["type"], "object");
        assert_eq!(
            schema["properties"]["follow"]["properties"]["completion"]["default"],
            true
        );
    }
    #[test]
    fn project_tool_schemas_document_every_input() {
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
    #[test]
    fn project_spawn_session_schema_exposes_cross_project_targeting() {
        let tools = tools();
        let tool = tools
            .iter()
            .find(|tool| tool.name == "project_spawn_session")
            .expect("project_spawn_session tool");
        let schema = serde_json::to_value(&tool.input_schema).expect("schema json");

        assert_eq!(schema["properties"]["project_id"]["type"], "number");
        assert_eq!(schema["properties"]["project_path"]["type"], "string");
        // Keep the advertised schema flat so MCP clients generate concrete
        // arguments instead of an opaque union. The control endpoint falls
        // back to the caller's own project when no selector is present.
        assert!(schema.get("anyOf").is_none());
        assert_eq!(schema["required"][0], "title");
        // The tool description says it once; the schema does not repeat it.
        assert!(schema.get("description").is_none());
        assert!(tool
            .description
            .as_deref()
            .unwrap()
            .contains("project_id or project_path"));
        assert!(schema["properties"]["project_id"]["description"]
            .as_str()
            .unwrap()
            .contains("workspace_list_projects"));
        assert!(schema["properties"]["initial_message"]["description"]
            .as_str()
            .unwrap()
            .contains("instead of interpolating this message into source code"));
    }
    #[test]
    fn project_spawn_schema_guides_provider_and_model_values() {
        let tools = tools();
        let tool = tools
            .iter()
            .find(|tool| tool.name == "project_spawn_session")
            .expect("project_spawn_session tool");
        let schema = serde_json::to_value(&tool.input_schema).expect("schema json");

        assert_eq!(schema["properties"]["provider"]["enum"][0], "claude_code");
        // The enum lists the canonical ids; the description does not repeat them.
        assert!(schema["properties"]["provider"]["enum"]
            .as_array()
            .unwrap()
            .contains(&serde_json::json!("codex_cli")));
        assert!(!schema["properties"]["provider"]["description"]
            .as_str()
            .unwrap()
            .is_empty());
        assert!(schema["properties"]["model"]["description"]
            .as_str()
            .unwrap()
            .contains("project_list_agent_providers"));
        assert_eq!(schema["properties"]["thinking_level"]["type"], "string");
        let thinking_description = schema["properties"]["thinking_level"]["description"]
            .as_str()
            .unwrap();
        assert!(thinking_description.contains("thinking_levels"));
        assert!(thinking_description.contains("target provider/model pair"));
        assert!(thinking_description.contains("default_thinking_level"));
    }
    #[test]
    fn project_create_schedule_is_advertised_with_its_rule_and_condition() {
        let tools = tools();
        let tool = tools
            .iter()
            .find(|tool| tool.name == "project_create_schedule")
            .expect("project_create_schedule tool");
        let schema = serde_json::to_value(&tool.input_schema).expect("schema json");
        assert_eq!(
            schema["required"],
            serde_json::json!(["prompt", "recurrence"])
        );
        assert_eq!(
            schema["properties"]["recurrence"]["properties"]["kind"]["enum"][1],
            "interval"
        );
        assert_eq!(schema["properties"]["condition"]["required"][0], "command");
        assert!(tool
            .description
            .as_deref()
            .unwrap()
            .contains("non-zero exit"));
    }
    #[test]
    fn schedule_management_tools_take_a_schedule_id_and_a_flat_patch() {
        let tools = tools();
        let schema = |name: &str| {
            let tool = tools.iter().find(|tool| tool.name == name).expect(name);
            serde_json::to_value(&tool.input_schema).expect("schema json")
        };
        let update = schema("project_update_schedule");
        assert_eq!(update["required"], serde_json::json!(["schedule_id"]));
        assert_eq!(update["properties"]["enabled"]["type"], "boolean");
        assert_eq!(update["properties"]["remove_condition"]["type"], "boolean");
        assert_eq!(
            update["properties"]["recurrence"]["properties"]["kind"]["enum"][0],
            "once"
        );
        assert_eq!(
            schema("project_delete_schedule")["required"],
            serde_json::json!(["schedule_id"])
        );
        assert!(schema("project_list_schedules")["properties"]
            .as_object()
            .unwrap()
            .is_empty());
    }
    /// Clients such as OpenCode send the whole catalog with every model
    /// request: a new tool or a longer text must fit this budget.
    #[test]
    fn project_catalog_stays_compact() {
        let size: usize = tools()
            .iter()
            .map(|tool| serde_json::to_string(tool).unwrap().len())
            .sum();
        assert!(size < 25_000, "project catalog grew to {size} bytes");
    }
    #[test]
    fn project_provider_discovery_tool_is_advertised() {
        assert!(tools()
            .iter()
            .any(|tool| tool.name == "project_list_agent_providers"));
    }
    #[test]
    fn inter_agent_delivery_defaults_to_reactive_steering() {
        let tools = tools();
        let send = tools
            .iter()
            .find(|tool| tool.name == "project_send_session_message")
            .unwrap();
        let schema = serde_json::to_value(&send.input_schema).unwrap();
        assert_eq!(
            schema["properties"]["delivery"]["default"],
            "steer_current_turn"
        );
        assert_eq!(schema["properties"]["delivery"]["enum"][1], "next_turn");
        let send_description = send.description.as_deref().unwrap();
        assert!(send_description.contains("steers the active target turn"));
        let property = |name: &str| schema["properties"][name]["description"].as_str().unwrap();
        assert!(property("delivery").contains("next_turn is the only queueing mode"));
        assert!(property("reply").contains("never poll"));
        // The server sends no instructions: the tool that starts orchestration
        // names the events to wait for.
        let spawn = tools
            .iter()
            .find(|tool| tool.name == "project_spawn_session")
            .unwrap();
        let spawn_description = spawn.description.as_deref().unwrap();
        for phrase in ["<cadencr-gate>", "<cadencr-reply>", "do not poll"] {
            assert!(spawn_description.contains(phrase), "spawn lacks {phrase}");
        }
        let spawn_schema = serde_json::to_value(&spawn.input_schema).unwrap();
        let follow = &spawn_schema["properties"]["follow"];
        assert!(follow["description"]
            .as_str()
            .unwrap()
            .contains("do not poll"));
        assert!(follow["properties"]["merge"]["description"]
            .as_str()
            .unwrap()
            .contains("<cadencr-reply>"));

        for name in [
            "project_read_session_tail",
            "project_get_session_status",
            "project_list_pending_gates",
        ] {
            let tool = tools.iter().find(|tool| tool.name == name).unwrap();
            let description = tool.description.as_deref().unwrap();
            assert!(description.contains("poll") || description.contains("Poll"));
        }
    }
    #[test]
    fn project_read_search_link_and_compare_schemas_keep_expected_inputs() {
        let tools = tools();
        let schema_for = |name: &str| {
            let tool = tools.iter().find(|tool| tool.name == name).expect(name);
            serde_json::to_value(&tool.input_schema).expect("schema json")
        };

        let list = schema_for("project_list_sessions");
        assert_eq!(list["properties"]["cursor"]["type"], "object");
        assert_eq!(
            list["properties"]["cursor"]["properties"]["before_started_at"]["type"],
            "string"
        );
        let search = schema_for("project_find_related_sessions");
        assert_eq!(search["properties"]["query"]["type"], "string");
        assert_eq!(search["properties"]["snippet_chars"]["type"], "number");
        assert_eq!(search["required"][0], "query");
        let tail = schema_for("project_read_session_tail");
        assert_eq!(tail["properties"]["session_id"]["type"], "number");
        assert_eq!(tail["properties"]["after_message_id"]["type"], "number");
        assert_eq!(
            tail["properties"]["include_tool_details"]["type"],
            "boolean"
        );
        assert_eq!(tail["required"][0], "session_id");
        let link = schema_for("project_link_sessions");
        assert_eq!(link["properties"]["target_session_id"]["type"], "number");
        assert_eq!(link["properties"]["link_type"]["enum"][2], "referenced");
        // A local target by id, or one on another machine by node + uuid.
        assert!(link.get("required").is_none());
        assert_eq!(link["properties"]["target_session_uuid"]["type"], "string");
        let read = schema_for("project_read_session");
        assert!(read.get("required").is_none());
        assert_eq!(read["properties"]["node"]["type"], "string");
        assert_eq!(read["properties"]["session_uuid"]["type"], "string");
        let spawn = schema_for("project_spawn_session");
        assert_eq!(spawn["properties"]["node"]["type"], "string");
        assert_eq!(
            spawn["properties"]["branch"]["properties"]["mode"]["enum"][4],
            "pushed_branch"
        );
        let worktree = schema_for("project_get_worktree_status");
        assert_eq!(worktree["properties"]["session_id"]["type"], "number");

        let compare = schema_for("project_compare_sessions");
        assert_eq!(compare["properties"]["left_session_id"]["type"], "number");
        assert_eq!(compare["properties"]["right_session_id"]["type"], "number");
        assert_eq!(compare["required"][0], "left_session_id");
        assert_eq!(compare["required"][1], "right_session_id");
    }
}
