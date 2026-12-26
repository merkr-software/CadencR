use rmcp::model::Tool;

use crate::domain::agents::builtin_mcp::tool_names::PROJECT_TOOL_NAMES;
use crate::domain::mcp::settings_tool::SettingsTool;

use super::tool_annotations::annotated_tool;

pub(super) fn tools() -> Vec<Tool> {
    PROJECT_TOOL_NAMES.into_iter().map(project_tool).collect()
}

fn project_tool(name: &'static str) -> Tool {
    let (description, schema) = match name {
        "project_create_schedule"
        | "project_list_schedules"
        | "project_update_schedule"
        | "project_delete_schedule" => (
            super::project_schedule_schema::description(name),
            super::project_schedule_schema::schema(name),
        ),
        name if super::project_visual_schema::VISUAL_TOOL_NAMES.contains(&name) => (
            super::project_visual_schema::description(name),
            super::project_visual_schema::schema(name),
        ),
        super::project_goal_schema::GOAL_TOOL => (
            super::project_goal_schema::DESCRIPTION,
            super::project_goal_schema::schema(),
        ),
        super::project_review_schema::REVIEW_TOOL => (
            super::project_review_schema::description(),
            super::project_review_schema::schema(),
        ),
        "project_get_settings" => (
            super::settings_schema::get_description(SettingsTool::Project),
            super::settings_schema::get_schema(SettingsTool::Project),
        ),
        "project_update_settings" => (
            super::settings_schema::update_description(SettingsTool::Project),
            super::settings_schema::update_schema(SettingsTool::Project),
        ),
        _ => super::project_session_schema::schema(name),
    };
    let tool = annotated_tool(name, description, schema);
    if name == super::project_goal_schema::GOAL_TOOL {
        return tool.with_meta(super::project_goal_schema::always_loaded());
    }
    tool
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
    /// request: a new tool or a longer text must fit this budget. It holds
    /// 29 tools, the visual and cross-machine ones included. The annotations
    /// and metadata are left out: they are for the client, which does not send
    /// them on.
    #[test]
    fn project_catalog_stays_compact() {
        let size: usize = tools()
            .into_iter()
            .map(|mut tool| {
                tool.annotations = None;
                tool.meta = None;
                serde_json::to_string(&tool).unwrap().len()
            })
            .sum();
        assert!(size < 30_000, "project catalog grew to {size} bytes");
    }
    /// Each tool kept in sight costs every conversation its whole text.
    #[test]
    fn only_the_goal_tool_is_never_deferred() {
        let kept: Vec<_> = tools()
            .iter()
            .map(|tool| serde_json::to_value(tool).unwrap())
            .filter(|tool| tool["_meta"]["anthropic/alwaysLoad"] == true)
            .map(|tool| tool["name"].clone())
            .collect();
        assert_eq!(kept, ["project_set_goal"]);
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

    #[test]
    fn project_archive_session_mirrors_the_archive_dialog_options() {
        let tool = super::project_tool("project_archive_session");
        let schema = serde_json::to_value(&tool.input_schema).expect("schema json");

        assert_eq!(schema["required"], serde_json::json!(["session_id"]));
        for option in [
            "include_parent",
            "include_descendants",
            "kill_terminals",
            "close_browser_tabs",
            "remove_worktree",
            "remove_branch",
            "force_remove_worktree",
            "force_remove_branch",
        ] {
            assert_eq!(schema["properties"][option]["type"], "boolean", "{option}");
            assert_eq!(schema["properties"][option]["default"], false, "{option}");
        }
    }

    #[test]
    fn project_merge_session_takes_only_the_session() {
        let tool = super::project_tool("project_merge_session");
        let schema = serde_json::to_value(&tool.input_schema).expect("schema json");

        assert_eq!(schema["required"], serde_json::json!(["session_id"]));
        assert_eq!(schema["properties"]["session_id"]["type"], "number");
        assert!(tool.description.as_deref().unwrap().contains("conflict"));
    }
}
