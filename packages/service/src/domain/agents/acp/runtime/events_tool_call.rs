use super::events_stream_blocks::EventIndexer;
use super::events_tool_call_background::observe_background_launch;
use super::events_tool_call_input::derive_input_from_content;
use super::events_tool_call_metadata::{enrich_tool_input, is_empty_value, raw_input_value};
use super::events_tool_call_name::resolve_tool_start;
use super::events_tool_call_parent::parent_tool_use_id;
use super::provider_hooks::AcpProviderHooks;
use super::stream_events::stream_start_event;
use crate::domain::agents::adapter::{
    is_subagent_tool_name, RuntimeContentBlock, RuntimeEvent, RuntimeEventKind,
    RuntimeEventMetadata,
};
use serde_json::Value;
pub struct MappedUpdate {
    pub events: Vec<RuntimeEvent>,
}
pub fn map_tool_call_start(
    body: &Value,
    indexer: &mut EventIndexer,
    metadata: RuntimeEventMetadata,
    hooks: &dyn AcpProviderHooks,
) -> MappedUpdate {
    let Some(tool_call_id) = body
        .get("toolCallId")
        .or_else(|| body.get("toolUseId"))
        .and_then(Value::as_str)
    else {
        return MappedUpdate {
            events: vec![other_event(metadata)],
        };
    };
    let (tool_name, unwrapped_input) = resolve_tool_start(body, hooks);
    // Only the stream block uses the canonical carrier name. Provider hooks
    // and tool calls indexed for later updates keep the provider's tool name.
    let carrier_alias = if is_subagent_tool_name(&tool_name) {
        None
    } else {
        hooks.subagent_carrier_alias(&tool_name)
    };
    let raw = match unwrapped_input {
        Some(structured_input) => structured_input,
        None => raw_input_value(body)
            .cloned()
            .or_else(|| {
                derive_input_from_content(carrier_alias.as_deref().unwrap_or(&tool_name), body)
            })
            .unwrap_or(Value::Null),
    };
    let is_empty_raw = is_empty_value(&raw);
    if tool_name == "TodoWrite" && indexer.has_plan_todowrite_emitted() && is_empty_raw {
        indexer.suppress_tool_call(tool_call_id);
        return MappedUpdate { events: vec![] };
    }
    indexer.record_tool_name(tool_call_id, &tool_name);
    observe_background_launch(tool_call_id, body, indexer);
    hooks.record_tool_call_start(tool_call_id, &tool_name);
    let input = enrich_tool_input(body, hooks.normalize_tool_input(&tool_name, raw));
    if !is_empty_value(&input) {
        indexer.record_tool_input(tool_call_id, input.clone());
    }
    let parent = parent_tool_use_id(body);
    if let Some(parent_id) = parent {
        indexer.record_tool_parent(tool_call_id, parent_id);
    }
    if let Some(event) =
        hooks.tool_call_start_override(tool_call_id, &tool_name, &input, &metadata, parent, indexer)
    {
        return MappedUpdate {
            events: vec![event],
        };
    }
    if tool_name == "AskUserQuestion" {
        return MappedUpdate { events: vec![] };
    }
    let index = indexer.index_for_tool(tool_call_id);
    let block = RuntimeContentBlock::ToolUse {
        id: tool_call_id.to_string(),
        name: carrier_alias.unwrap_or(tool_name),
        input,
    };
    let event = stream_start_event(
        metadata.session_id.as_deref().unwrap_or(""),
        index,
        block,
        parent,
    );
    MappedUpdate {
        events: vec![event],
    }
}
pub fn other_event(metadata: RuntimeEventMetadata) -> RuntimeEvent {
    RuntimeEvent::new(metadata, RuntimeEventKind::Other)
}
#[cfg(test)]
mod tests {
    use super::map_tool_call_start;
    use crate::domain::agents::acp::runtime::events_stream_blocks::EventIndexer;
    use crate::domain::agents::acp::runtime::events_tool_call_update::map_tool_call_update;
    use crate::domain::agents::acp::runtime::provider_hooks::AcpProviderHooks;
    use crate::domain::agents::adapter::{
        RuntimeContentBlock, RuntimeEventMetadata, RuntimePermissionMode, RuntimeStreamEvent,
        RuntimeSubagentStatus,
    };
    use crate::domain::subagents::tracker::SubagentTracker;
    use serde_json::{json, Value};
    struct PlainHooks;
    #[async_trait::async_trait]
    impl AcpProviderHooks for PlainHooks {
        fn normalize_tool_name(&self, raw: &str) -> String {
            raw.to_string()
        }
        fn subagent_carrier_alias(&self, raw: &str) -> Option<String> {
            (raw == "agents.spawn").then(|| "Agent".to_string())
        }
        fn normalize_tool_input(&self, _tool_name: &str, input: Value) -> Value {
            input
        }
        fn flatten_tool_result_content(&self, blocks: &[Value]) -> Value {
            let texts: Option<Vec<String>> = blocks
                .iter()
                .map(|b| {
                    b.get("type").and_then(Value::as_str).and_then(|kind| {
                        if kind == "text" {
                            b.get("text").and_then(Value::as_str).map(ToOwned::to_owned)
                        } else {
                            None
                        }
                    })
                })
                .collect();
            if let Some(texts) = texts {
                if !texts.is_empty() {
                    return Value::String(texts.join("\n"));
                }
            }
            json!(blocks)
        }
        fn mode_for_permission_mode(&self, _: RuntimePermissionMode) -> Option<String> {
            None
        }
    }
    fn metadata() -> RuntimeEventMetadata {
        RuntimeEventMetadata {
            raw: json!({}),
            ..RuntimeEventMetadata::default()
        }
    }
    #[test]
    fn declared_carrier_launches_with_initial_input_and_settles_without_result() {
        let mut indexer = EventIndexer::default();
        let mut tracker = SubagentTracker::default();
        let started = map_tool_call_start(
            &json!({
                "toolCallId": "spawn-1",
                "parentToolCallId": "parent-1",
                "name": "agents.spawn",
                "kind": "other",
                "rawInput": { "prompt": "Inspect the logs", "agent_type": "reviewer" }
            }),
            &mut indexer,
            metadata(),
            &PlainHooks,
        );
        let changes = tracker.observe(&started.events[0]);
        assert_eq!(changes.len(), 1);
        let launch = &changes[0];
        assert_eq!(launch.tool_use_id, "spawn-1");
        assert_eq!(launch.parent_tool_use_id.as_deref(), Some("parent-1"));
        assert_eq!(launch.patch.status, Some(RuntimeSubagentStatus::Running));
        assert_eq!(launch.patch.prompt.as_deref(), Some("Inspect the logs"));
        assert_eq!(launch.patch.agent_type.as_deref(), Some("reviewer"));
        assert_eq!(indexer.tool_name_for("spawn-1"), Some("agents.spawn"));

        let completed = map_tool_call_update(
            &json!({ "toolCallId": "spawn-1", "status": "completed" }),
            &mut indexer,
            metadata(),
            &PlainHooks,
        );
        let changes = tracker.observe(&completed.events[0]);
        assert_eq!(changes.len(), 1);
        assert_eq!(changes[0].tool_use_id, "spawn-1");
        assert_eq!(
            changes[0].patch.status,
            Some(RuntimeSubagentStatus::Completed)
        );
        assert!(tracker.live_tool_use_ids().is_empty());
    }

    #[test]
    fn execute_kind_maps_cursor_command_title_to_bash_tool_use() {
        let mut idx = EventIndexer::default();
        let result = map_tool_call_start(
            &json!({
                "toolCallId": "t-1",
                "title": "`pnpm lint`",
                "kind": "execute",
                "locations": [{ "path": "/repo/package.json" }],
                "rawInput": { "command": "pnpm lint" }
            }),
            &mut idx,
            metadata(),
            &PlainHooks,
        );
        assert_eq!(result.events.len(), 1);
        match result.events[0].stream_event().unwrap() {
            RuntimeStreamEvent::ContentBlockStart {
                block: RuntimeContentBlock::ToolUse { id, name, input },
                ..
            } => {
                assert_eq!(id, "t-1");
                assert_eq!(name, "Bash");
                assert_eq!(input["command"], "pnpm lint");
                assert_eq!(input["description"], "`pnpm lint`");
                assert_eq!(input["path"], "/repo/package.json");
            }
            other => panic!("unexpected variant: {other:?}"),
        }
    }
    #[test]
    fn read_without_raw_input_preserves_title_and_location() {
        let mut idx = EventIndexer::default();
        let result = map_tool_call_start(
            &json!({
                "toolCallId": "read-1",
                "title": "Read the Cursor adapter",
                "kind": "read",
                "locations": [{ "path": "/repo/cursor/adapter.rs", "line": 12 }]
            }),
            &mut idx,
            metadata(),
            &PlainHooks,
        );

        match result.events[0].stream_event().unwrap() {
            RuntimeStreamEvent::ContentBlockStart {
                block: RuntimeContentBlock::ToolUse { name, input, .. },
                ..
            } => {
                assert_eq!(name, "Read");
                assert_eq!(input["description"], "Read the Cursor adapter");
                assert_eq!(input["path"], "/repo/cursor/adapter.rs");
                assert_eq!(input["locations"][0]["line"], 12);
            }
            other => panic!("unexpected variant: {other:?}"),
        }
    }
    #[test]
    fn start_raw_envelope_is_claude_shaped_for_frontend_dispatch() {
        let mut idx = EventIndexer::default();
        let result = map_tool_call_start(
            &json!({
                "toolCallId": "call_abc",
                "title": "bash",
                "rawInput": {
                    "command": "ls",
                    "description": "list",
                    "timeout": 120000,
                    "workdir": "/tmp",
                },
            }),
            &mut idx,
            metadata(),
            &PlainHooks,
        );
        let raw = result.events[0].raw_json();
        assert_eq!(raw["type"], "stream_event");
        assert_eq!(raw["event"]["type"], "content_block_start");
        assert_eq!(raw["event"]["content_block"]["type"], "tool_use");
        assert_eq!(raw["event"]["content_block"]["name"], "bash");
        assert_eq!(raw["event"]["content_block"]["input"]["command"], "ls");
    }
    #[test]
    fn start_without_tool_call_id_falls_back_to_other() {
        let mut idx = EventIndexer::default();
        let result = map_tool_call_start(
            &json!({ "toolName": "Bash" }),
            &mut idx,
            metadata(),
            &PlainHooks,
        );
        assert_eq!(result.events.len(), 1);
        assert!(result.events[0].stream_event().is_none());
    }
    #[test]
    fn start_preserves_parent_tool_use_id_from_nested_acp_call() {
        let mut idx = EventIndexer::default();
        let result = map_tool_call_start(
            &json!({
                "toolCallId": "child-1",
                "parentToolCallId": "parent-1",
                "toolName": "Bash",
                "toolInput": {}
            }),
            &mut idx,
            metadata(),
            &PlainHooks,
        );
        assert_eq!(result.events[0].parent_tool_use_id(), Some("parent-1"));
        assert_eq!(
            result.events[0].raw_json()["parent_tool_use_id"],
            "parent-1"
        );
    }
    #[test]
    fn pending_first_sight_emits_content_block_start_only() {
        let mut idx = EventIndexer::default();
        let result = map_tool_call_start(
            &json!({
                "toolCallId": "t-pending",
                "toolName": "Bash",
                "status": "pending",
                "toolInput": { "command": "echo hi" }
            }),
            &mut idx,
            metadata(),
            &PlainHooks,
        );
        assert_eq!(result.events.len(), 1);
        assert!(matches!(
            result.events[0].stream_event(),
            Some(RuntimeStreamEvent::ContentBlockStart { .. })
        ));
    }
    #[test]
    fn start_routes_raw_input_through_normalize_hook() {
        let mut idx = EventIndexer::default();
        let result = map_tool_call_start(
            &json!({
                "toolCallId": "t-raw",
                "toolName": "Bash",
                "rawInput": { "foo": 1, "nested": { "bar": [1, 2] } }
            }),
            &mut idx,
            metadata(),
            &PlainHooks,
        );
        match result.events[0].stream_event().unwrap() {
            RuntimeStreamEvent::ContentBlockStart {
                block: RuntimeContentBlock::ToolUse { input, .. },
                ..
            } => {
                assert_eq!(input["foo"], 1);
                assert_eq!(input["nested"]["bar"][0], 1);
                assert_eq!(input["nested"]["bar"][1], 2);
            }
            other => panic!("unexpected variant: {other:?}"),
        }
    }
    #[test]
    fn start_falls_back_to_tool_input_when_raw_input_empty() {
        let mut idx = EventIndexer::default();
        let result = map_tool_call_start(
            &json!({
                "toolCallId": "t-bash",
                "toolName": "Bash",
                "rawInput": {},
                "toolInput": { "command": "ls -la" }
            }),
            &mut idx,
            metadata(),
            &PlainHooks,
        );
        match result.events[0].stream_event().unwrap() {
            RuntimeStreamEvent::ContentBlockStart {
                block: RuntimeContentBlock::ToolUse { input, .. },
                ..
            } => {
                assert_eq!(input["command"], "ls -la");
            }
            other => panic!("unexpected variant: {other:?}"),
        }
    }
    #[test]
    fn start_does_not_propagate_sub_agent_session_id_as_parent() {
        let mut idx = EventIndexer::default();
        let result = map_tool_call_start(
            &json!({
                "toolCallId": "child-sas",
                "subAgentSessionId": "sub-session-9",
                "toolName": "Bash",
                "toolInput": {}
            }),
            &mut idx,
            metadata(),
            &PlainHooks,
        );
        assert!(result.events[0].parent_tool_use_id().is_none());
    }
    #[test]
    fn nested_chain_sets_child_parent_to_parent_tool_use_id() {
        let mut idx = EventIndexer::default();
        let parent_start = map_tool_call_start(
            &json!({
                "toolCallId": "task-parent",
                "toolName": "Task",
                "toolInput": { "prompt": "do thing" }
            }),
            &mut idx,
            metadata(),
            &PlainHooks,
        );
        let parent_id = match parent_start.events[0].stream_event().unwrap() {
            RuntimeStreamEvent::ContentBlockStart {
                block: RuntimeContentBlock::ToolUse { id, .. },
                ..
            } => id.clone(),
            other => panic!("unexpected: {other:?}"),
        };
        assert!(parent_start.events[0].parent_tool_use_id().is_none());
        let child_start = map_tool_call_start(
            &json!({
                "toolCallId": "child-bash",
                "parentToolCallId": parent_id.clone(),
                "toolName": "Bash",
                "toolInput": { "command": "ls" }
            }),
            &mut idx,
            metadata(),
            &PlainHooks,
        );
        assert_eq!(
            child_start.events[0].parent_tool_use_id(),
            Some(parent_id.as_str())
        );
        let child_done = map_tool_call_update(
            &json!({
                "toolCallId": "child-bash",
                "parentToolCallId": parent_id.clone(),
                "status": "completed",
                "content": [ { "type": "text", "text": "done" } ]
            }),
            &mut idx,
            metadata(),
            &PlainHooks,
        );
        for event in &child_done.events {
            assert_eq!(event.parent_tool_use_id(), Some(parent_id.as_str()));
        }
    }

    #[test]
    fn start_unwraps_call_mcp_tool_with_large_visual_html_payload() {
        let mut idx = EventIndexer::default();
        let html = format!("<div>{}</div>", "a".repeat(32 * 1024));
        let started = map_tool_call_start(
            &json!({
                "toolCallId": "visual-1",
                "name": "call_mcp_tool",
                "title": "MCP Tool project_visual_create",
                "kind": "other",
                "rawInput": {
                    "Arguments": { "html": html, "title": "Weekly Usage" },
                    "ServerName": "cadencr-project",
                    "ToolName": "project_visual_create"
                }
            }),
            &mut idx,
            metadata(),
            &PlainHooks,
        );
        assert_eq!(
            idx.tool_name_for("visual-1"),
            Some("mcp__cadencr-project__project_visual_create")
        );
        match started.events[0].stream_event().unwrap() {
            RuntimeStreamEvent::ContentBlockStart {
                block: RuntimeContentBlock::ToolUse { name, input, .. },
                ..
            } => {
                assert_eq!(name, "mcp__cadencr-project__project_visual_create");
                assert_eq!(input["server"], "cadencr-project");
                assert_eq!(input["tool"], "project_visual_create");
                assert_eq!(input["arguments"]["title"], "Weekly Usage");
                assert_eq!(input["arguments"]["html"], html);
            }
            other => panic!("unexpected variant: {other:?}"),
        }
    }
}
