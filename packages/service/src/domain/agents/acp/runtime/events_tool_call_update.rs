use super::events_stream_blocks::EventIndexer;
use super::events_tool_call::{other_event, MappedUpdate};
use super::events_tool_call_background::{observe_background_launch, update_detached};
use super::events_tool_call_input::synthesize_input_delta_event;
use super::events_tool_call_metadata::{enrich_tool_input, is_empty_value};
use super::events_tool_call_name::{
    recover_tool_name_from_update, resolve_tool_name, RecoveredMcpCall,
};
use super::events_tool_call_parent::parent_tool_use_id;
use super::events_tool_call_subagent::{carrier_input_update, settle_carrier, TerminalToolCall};
use super::events_tool_call_update_result::push_tool_result;
use super::provider_hooks::AcpProviderHooks;
use super::stream_events::{stream_start_event, stream_stop_event};
use crate::domain::agents::adapter::{RuntimeContentBlock, RuntimeEvent, RuntimeEventMetadata};
use serde_json::Value;
pub fn map_tool_call_update(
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
    let status = body.get("status").and_then(Value::as_str).unwrap_or("");
    if indexer.is_tool_call_suppressed(tool_call_id) {
        return MappedUpdate { events: vec![] };
    }
    if let Some(event) = update_detached(tool_call_id, body, indexer, &metadata) {
        return MappedUpdate {
            events: vec![event],
        };
    }
    observe_background_launch(tool_call_id, body, indexer);
    let recovered_mcp = recover_tool_name_from_update(tool_call_id, body, indexer, hooks);
    let tool_name = indexer
        .tool_name_for(tool_call_id)
        .map(ToOwned::to_owned)
        .unwrap_or_else(|| resolve_tool_name(body, hooks));
    if tool_name.eq_ignore_ascii_case("task") || tool_name.eq_ignore_ascii_case("agent") {
        hooks.observe_tool_call_update(tool_call_id, &tool_name, body);
    }
    let mut events = Vec::new();
    let index = indexer.index_for_tool(tool_call_id);
    let parent = parent_tool_use_id(body);
    if tool_name == "AskUserQuestion" {
        if let Some(event) =
            hooks.tool_call_update_override(tool_call_id, body, status, &metadata, parent, indexer)
        {
            return MappedUpdate {
                events: vec![event],
            };
        }
    }
    if let Some(recovered) = recovered_mcp {
        events.push(
            recovered_mcp_start_event()
                .tool_call_id(tool_call_id)
                .index(index)
                .body(body)
                .maybe_parent(parent)
                .recovered(recovered)
                .metadata(&metadata)
                .hooks(hooks)
                .indexer(indexer)
                .call(),
        );
    } else if let Some(delta_event) = synthesize_input_delta_event(
        tool_call_id,
        index,
        body,
        parent.map(str::to_owned),
        indexer,
        metadata.clone(),
        hooks,
    ) {
        // The input changed: a carrier's launch configuration may just have landed.
        let updates = carrier_input_update(tool_call_id, &tool_name, body, hooks);
        events.push(delta_event.with_subagent_updates(updates.into_iter().collect()));
    }
    push_tool_result()
        .body(body)
        .tool_call_id(tool_call_id)
        .status(status)
        .maybe_parent(parent.map(str::to_owned))
        .metadata(metadata.clone())
        .hooks(hooks)
        .indexer(indexer)
        .events(&mut events)
        .call();
    if matches!(status, "completed" | "failed") {
        let call = TerminalToolCall {
            tool_call_id,
            tool_name: &tool_name,
            body,
            status,
        };
        push_terminal_events(&call, index, parent, &metadata, hooks, indexer, &mut events);
        indexer.clear_tool_parent(tool_call_id);
    } else if events.is_empty() {
        events.push(other_event(metadata.clone()));
    }
    MappedUpdate { events }
}

#[bon::builder]
fn recovered_mcp_start_event(
    tool_call_id: &str,
    index: u64,
    body: &Value,
    parent: Option<&str>,
    recovered: RecoveredMcpCall,
    metadata: &RuntimeEventMetadata,
    hooks: &dyn AcpProviderHooks,
    indexer: &mut EventIndexer,
) -> RuntimeEvent {
    let input = enrich_tool_input(
        body,
        hooks.normalize_tool_input(&recovered.tool_name, recovered.input),
    );
    if !is_empty_value(&input) {
        indexer.record_tool_input(tool_call_id, input.clone());
    }
    let block = RuntimeContentBlock::ToolUse {
        id: tool_call_id.to_string(),
        name: recovered.tool_name,
        input,
    };
    stream_start_event(
        metadata.session_id.as_deref().unwrap_or(""),
        index,
        block,
        parent,
    )
}

/// Close the tool block, then let the provider add its completion events and
/// settle a sub-agent carrier.
fn push_terminal_events(
    call: &TerminalToolCall<'_>,
    index: u64,
    parent: Option<&str>,
    metadata: &RuntimeEventMetadata,
    hooks: &dyn AcpProviderHooks,
    indexer: &mut EventIndexer,
    events: &mut Vec<RuntimeEvent>,
) {
    events.push(stream_stop_event(
        metadata.session_id.as_deref().unwrap_or(""),
        index,
        parent,
    ));
    let recorded_name = indexer
        .tool_name_for(call.tool_call_id)
        .map(ToOwned::to_owned)
        .unwrap_or_default();
    let extra = hooks.synthesize_tool_call_completion(
        call.tool_call_id,
        &recorded_name,
        call.body,
        call.status,
        metadata,
        indexer,
    );
    settle_carrier(call, hooks, indexer, extra, events);
}
#[cfg(test)]
mod tests {
    use super::map_tool_call_update;
    use crate::domain::agents::acp::runtime::events_stream_blocks::EventIndexer;
    use crate::domain::agents::acp::runtime::provider_hooks::AcpProviderHooks;
    use crate::domain::agents::adapter::{
        RuntimeEventMetadata, RuntimePermissionMode, RuntimeStreamEvent, RuntimeUserContentBlock,
    };
    use serde_json::{json, Value};
    struct PlainHooks;
    #[async_trait::async_trait]
    impl AcpProviderHooks for PlainHooks {
        fn normalize_tool_name(&self, raw: &str) -> String {
            raw.to_string()
        }
        fn normalize_tool_input(&self, _: &str, input: Value) -> Value {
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
    fn completed_update_emits_result_then_stop() {
        let mut idx = EventIndexer::default();
        let _ = idx.index_for_tool("t-1");
        let result = map_tool_call_update(
            &json!({
                "toolCallId": "t-1",
                "status": "completed",
                "content": [ { "type": "text", "text": "ok" } ]
            }),
            &mut idx,
            metadata(),
            &PlainHooks,
        );
        assert_eq!(result.events.len(), 2);
        assert!(result.events[0].user_message().is_some());
        assert!(matches!(
            result.events[1].stream_event(),
            Some(RuntimeStreamEvent::ContentBlockStop { .. })
        ));
    }
    #[test]
    fn failed_update_marks_tool_result_as_error() {
        let mut idx = EventIndexer::default();
        let _ = idx.index_for_tool("t-2");
        let result = map_tool_call_update(
            &json!({
                "toolCallId": "t-2",
                "status": "failed",
                "content": [ { "type": "text", "text": "boom" } ]
            }),
            &mut idx,
            metadata(),
            &PlainHooks,
        );
        let user = result.events[0].user_message().unwrap();
        match &user.content[0] {
            RuntimeUserContentBlock::ToolResult { is_error, .. } => assert!(*is_error),
            other => panic!("unexpected variant: {other:?}"),
        }
    }
    #[test]
    fn in_progress_update_with_content_emits_result_but_no_stop() {
        let mut idx = EventIndexer::default();
        let _ = idx.index_for_tool("t-progress");
        let result = map_tool_call_update(
            &json!({
                "toolCallId": "t-progress",
                "status": "in_progress",
                "content": [ { "type": "text", "text": "halfway" } ]
            }),
            &mut idx,
            metadata(),
            &PlainHooks,
        );
        assert!(result.events.iter().any(|e| e.user_message().is_some()));
        assert!(!result.events.iter().any(|e| matches!(
            e.stream_event(),
            Some(RuntimeStreamEvent::ContentBlockStop { .. })
        )));
    }
    #[test]
    fn update_without_status_does_not_auto_stop() {
        let mut idx = EventIndexer::default();
        let _ = idx.index_for_tool("t-no-status");
        let result = map_tool_call_update(
            &json!({
                "toolCallId": "t-no-status",
                "content": [ { "type": "text", "text": "tick" } ]
            }),
            &mut idx,
            metadata(),
            &PlainHooks,
        );
        assert!(!result.events.iter().any(|e| matches!(
            e.stream_event(),
            Some(RuntimeStreamEvent::ContentBlockStop { .. })
        )));
    }
    #[test]
    fn update_with_raw_output_preserves_json_shape() {
        let mut idx = EventIndexer::default();
        let _ = idx.index_for_tool("t-raw-out");
        let result = map_tool_call_update(
            &json!({
                "toolCallId": "t-raw-out",
                "status": "completed",
                "rawOutput": { "ok": true, "items": [1, 2, 3] }
            }),
            &mut idx,
            metadata(),
            &PlainHooks,
        );
        let user = result
            .events
            .iter()
            .find_map(|e| e.user_message())
            .expect("user message");
        match &user.content[0] {
            RuntimeUserContentBlock::ToolResult { content, .. } => {
                assert_eq!(content["ok"], true);
                assert_eq!(content["items"][2], 3);
            }
            other => panic!("unexpected variant: {other:?}"),
        }
    }
    #[test]
    fn terminal_metadata_accumulates_into_completed_bash_result() {
        let mut idx = EventIndexer::default();
        idx.record_tool_name("terminal-1", "Bash");
        let _ = idx.index_for_tool("terminal-1");

        let partial = map_tool_call_update(
            &json!({
                "toolCallId": "terminal-1",
                "status": "in_progress",
                "_meta": {
                    "terminal_output": { "terminal_id": "terminal-1", "data": "first " }
                }
            }),
            &mut idx,
            metadata(),
            &PlainHooks,
        );
        assert!(partial
            .events
            .iter()
            .all(|event| event.user_message().is_none()));

        let completed = map_tool_call_update(
            &json!({
                "toolCallId": "terminal-1",
                "status": "completed",
                "_meta": {
                    "terminal_output": { "terminal_id": "terminal-1", "data": "second" },
                    "terminal_exit": { "terminal_id": "terminal-1", "exit_code": 0, "signal": null }
                }
            }),
            &mut idx,
            metadata(),
            &PlainHooks,
        );
        let user = completed.events[0].user_message().expect("terminal result");
        match &user.content[0] {
            RuntimeUserContentBlock::ToolResult {
                content, is_error, ..
            } => {
                assert_eq!(content, "first second");
                assert!(!is_error);
            }
            other => panic!("unexpected variant: {other:?}"),
        }
    }
    #[test]
    fn terminal_result_flushes_on_final_status_without_repeated_metadata() {
        let mut idx = EventIndexer::default();
        idx.record_tool_name("terminal-2", "Bash");
        let _ = idx.index_for_tool("terminal-2");
        let _ = map_tool_call_update(
            &json!({
                "toolCallId": "terminal-2",
                "status": "in_progress",
                "_meta": { "terminal_output": { "data": "complete output" } }
            }),
            &mut idx,
            metadata(),
            &PlainHooks,
        );

        let completed = map_tool_call_update(
            &json!({ "toolCallId": "terminal-2", "status": "completed" }),
            &mut idx,
            metadata(),
            &PlainHooks,
        );
        let user = completed.events[0].user_message().expect("terminal result");
        let RuntimeUserContentBlock::ToolResult { content, .. } = &user.content[0] else {
            panic!("expected tool result");
        };
        assert_eq!(content, "complete output");
    }
    #[test]
    fn signalled_terminal_exit_is_an_error_result() {
        let mut idx = EventIndexer::default();
        idx.record_tool_name("terminal-3", "Bash");
        let _ = idx.index_for_tool("terminal-3");
        let completed = map_tool_call_update(
            &json!({
                "toolCallId": "terminal-3",
                "status": "completed",
                "_meta": { "terminal_exit": { "signal": 9 } }
            }),
            &mut idx,
            metadata(),
            &PlainHooks,
        );
        let user = completed.events[0].user_message().expect("terminal result");
        let RuntimeUserContentBlock::ToolResult { is_error, .. } = &user.content[0] else {
            panic!("expected tool result");
        };
        assert!(*is_error);
    }
    #[test]
    fn generic_tool_update_with_late_raw_input_emits_input_delta() {
        let mut idx = EventIndexer::default();
        idx.record_tool_name("t-read", "Read");
        let _ = idx.index_for_tool("t-read");
        let result = map_tool_call_update(
            &json!({
                "toolCallId": "t-read",
                "status": "completed",
                "rawInput": { "file_path": "packages/service/src/main.rs" },
                "content": [ { "type": "text", "text": "file contents" } ]
            }),
            &mut idx,
            metadata(),
            &PlainHooks,
        );
        let partial =
            result
                .events
                .iter()
                .find_map(|event| match event.stream_event()? {
                    RuntimeStreamEvent::ContentBlockDelta {
                        delta:
                            crate::domain::agents::adapter::RuntimeContentDelta::InputJson {
                                partial_json,
                            },
                        ..
                    } => Some(partial_json.as_str()),
                    _ => None,
                });
        assert_eq!(
            partial,
            Some(r#"{"file_path":"packages/service/src/main.rs"}"#)
        );
    }
    struct SynthesisHooks;
    #[async_trait::async_trait]
    impl AcpProviderHooks for SynthesisHooks {
        fn normalize_tool_name(&self, raw: &str) -> String {
            raw.to_string()
        }
        fn normalize_tool_input(&self, _: &str, input: Value) -> Value {
            input
        }
        fn mode_for_permission_mode(&self, _: RuntimePermissionMode) -> Option<String> {
            None
        }
        fn suppresses_raw_output(&self, tool_name: &str) -> bool {
            tool_name == "Suppressed"
        }
        fn synthesize_tool_call_completion(
            &self,
            tool_call_id: &str,
            tool_name: &str,
            _body: &Value,
            _status: &str,
            metadata: &RuntimeEventMetadata,
            _indexer: &mut EventIndexer,
        ) -> Vec<crate::domain::agents::adapter::RuntimeEvent> {
            if tool_name != "Suppressed" {
                return Vec::new();
            }
            vec![crate::domain::agents::adapter::RuntimeEvent::new(
                metadata.clone(),
                crate::domain::agents::adapter::RuntimeEventKind::AssistantMessage {
                    message: crate::domain::agents::adapter::RuntimeAssistantMessage {
                        model: None,
                        content: vec![crate::domain::agents::adapter::RuntimeContentBlock::Text {
                            text: "synth".to_string(),
                        }],
                    },
                    parent_tool_use_id: Some(tool_call_id.to_string()),
                },
            )]
        }
    }
    #[test]
    fn suppresses_raw_output_drops_default_tool_result_for_marked_tools() {
        let mut idx = EventIndexer::default();
        idx.record_tool_name("t-supp", "Suppressed");
        let result = map_tool_call_update(
            &json!({
                "toolCallId": "t-supp",
                "status": "completed",
                "rawOutput": { "noisy": "json" }
            }),
            &mut idx,
            metadata(),
            &SynthesisHooks,
        );
        assert!(
            result.events.iter().all(|e| e.user_message().is_none()),
            "rawOutput tool_result should be suppressed"
        );
        assert!(
            result
                .events
                .iter()
                .any(|e| e.parent_tool_use_id() == Some("t-supp")),
            "synthesised completion event should be appended"
        );
    }
    #[test]
    fn unsuppressed_tools_still_emit_raw_output_and_completion_hook_does_not_fire() {
        let mut idx = EventIndexer::default();
        idx.record_tool_name("t-keep", "Bash");
        let result = map_tool_call_update(
            &json!({
                "toolCallId": "t-keep",
                "status": "completed",
                "rawOutput": { "ok": true }
            }),
            &mut idx,
            metadata(),
            &SynthesisHooks,
        );
        let user = result
            .events
            .iter()
            .find_map(|e| e.user_message())
            .expect("user message present for non-suppressed tool");
        match &user.content[0] {
            RuntimeUserContentBlock::ToolResult { content, .. } => {
                assert_eq!(content["ok"], true);
            }
            other => panic!("unexpected variant: {other:?}"),
        }
    }
    #[test]
    fn update_inherits_parent_tool_use_id_from_parent_tool_call_id() {
        let mut idx = EventIndexer::default();
        let _ = idx.index_for_tool("child-x");
        let result = map_tool_call_update(
            &json!({
                "toolCallId": "child-x",
                "parentToolCallId": "task-parent",
                "status": "completed",
                "content": [ { "type": "text", "text": "done" } ]
            }),
            &mut idx,
            metadata(),
            &PlainHooks,
        );
        for event in &result.events {
            assert_eq!(event.parent_tool_use_id(), Some("task-parent"));
        }
    }

    #[test]
    fn carrier_updates_configure_then_settle_the_sub_agent() {
        use crate::domain::agents::adapter::RuntimeSubagentStatus;
        let mut idx = EventIndexer::default();
        idx.record_tool_name("agent-1", "Agent");
        let _ = idx.index_for_tool("agent-1");
        let running = map_tool_call_update(
            &json!({
                "toolCallId": "agent-1",
                "status": "in_progress",
                "rawInput": { "description": "Explore", "prompt": "Map auth", "subagent_type": "explore" }
            }),
            &mut idx,
            metadata(),
            &PlainHooks,
        );
        let configured = running
            .events
            .iter()
            .flat_map(|event| event.subagent_updates())
            .next()
            .expect("launch configuration");
        assert_eq!(configured.patch.agent_type.as_deref(), Some("explore"));
        assert_eq!(configured.patch.status, None);

        // Standard ACP: a completed update with neither content nor rawOutput.
        let done = map_tool_call_update(
            &json!({ "toolCallId": "agent-1", "status": "completed" }),
            &mut idx,
            metadata(),
            &PlainHooks,
        );
        let stop = done.events.last().expect("stop event");
        assert!(matches!(
            stop.stream_event(),
            Some(RuntimeStreamEvent::ContentBlockStop { .. })
        ));
        assert_eq!(
            stop.subagent_updates()[0].patch.status,
            Some(RuntimeSubagentStatus::Completed)
        );
    }

    /// Some agents only reveal a background launch on the completing update
    /// itself: the meta must be read before that status ends the sub-agent,
    /// and a later meta status update finishes it without a second block.
    #[test]
    fn background_meta_on_the_completed_update_keeps_the_carrier_running() {
        use crate::domain::agents::adapter::RuntimeSubagentStatus;
        let mut idx = EventIndexer::default();
        idx.record_tool_name("agent-bg", "Agent");
        let _ = idx.index_for_tool("agent-bg");
        let done = map_tool_call_update(
            &json!({
                "toolCallId": "agent-bg",
                "status": "completed",
                "rawOutput": { "isBackground": true },
                "_meta": { "cadencr": { "subagent": { "background": true } } }
            }),
            &mut idx,
            metadata(),
            &PlainHooks,
        );
        let patch = done
            .events
            .iter()
            .flat_map(|event| event.subagent_updates())
            .next_back()
            .map(|update| update.patch.clone())
            .expect("sub-agent patches");
        let merged_status = done
            .events
            .iter()
            .flat_map(|event| event.subagent_updates())
            .filter_map(|update| update.patch.status)
            .next_back();
        assert_eq!(merged_status, Some(RuntimeSubagentStatus::Running));
        assert_eq!(patch.background, Some(true));

        let finished = map_tool_call_update(
            &json!({
                "toolCallId": "agent-bg",
                "status": "completed",
                "_meta": { "cadencr": { "subagent": { "status": "completed", "summary": "done" } } }
            }),
            &mut idx,
            metadata(),
            &PlainHooks,
        );
        assert_eq!(finished.events.len(), 1, "no second tool block");
        let event = &finished.events[0];
        assert!(event.is_subagent_signal_only());
        assert_eq!(
            event.subagent_updates()[0].patch.status,
            Some(RuntimeSubagentStatus::Completed)
        );
    }

    #[test]
    fn update_recovers_task_name_when_first_sight_was_think() {
        let mut idx = EventIndexer::default();
        idx.record_tool_name("t-task", "Think");
        let _ = idx.index_for_tool("t-task");
        let _ = map_tool_call_update(
            &json!({
                "toolCallId": "t-task",
                "title": "Audit auth",
                "kind": "think",
                "status": "in_progress",
                "rawInput": {
                    "description": "Audit auth",
                    "subagent_type": "general",
                    "task_id": "ses_child"
                }
            }),
            &mut idx,
            metadata(),
            &PlainHooks,
        );
        assert_eq!(idx.tool_name_for("t-task"), Some("task"));
    }

    #[test]
    fn update_recovers_late_call_mcp_tool_identity_and_emits_canonical_start_before_result() {
        use crate::domain::agents::acp::runtime::events_tool_call::map_tool_call_start;
        use crate::domain::agents::adapter::RuntimeContentBlock;
        let mut idx = EventIndexer::default();
        let started = map_tool_call_start(
            &json!({
                "toolCallId": "late-mcp",
                "name": "call_mcp_tool",
                "title": "MCP Tool project_visual_create",
                "kind": "other",
                "rawInput": {}
            }),
            &mut idx,
            metadata(),
            &PlainHooks,
        );
        assert_eq!(idx.tool_name_for("late-mcp"), Some("call_mcp_tool"));
        assert_eq!(started.events.len(), 1);

        let completed = map_tool_call_update(
            &json!({
                "toolCallId": "late-mcp",
                "status": "completed",
                "title": "MCP Tool project_visual_create",
                "rawInput": {
                    "Arguments": { "html": "<div>chart</div>", "title": "Weekly Usage" },
                    "ServerName": "cadencr-project",
                    "ToolName": "project_visual_create"
                },
                "rawOutput": "{\"visual_id\":2,\"version\":1,\"title\":\"Weekly Usage\"}"
            }),
            &mut idx,
            metadata(),
            &PlainHooks,
        );
        assert_eq!(
            idx.tool_name_for("late-mcp"),
            Some("mcp__cadencr-project__project_visual_create")
        );
        assert_eq!(completed.events.len(), 3);
        match completed.events[0].stream_event().unwrap() {
            RuntimeStreamEvent::ContentBlockStart {
                block: RuntimeContentBlock::ToolUse { id, name, input },
                ..
            } => {
                assert_eq!(id, "late-mcp");
                assert_eq!(name, "mcp__cadencr-project__project_visual_create");
                assert_eq!(input["server"], "cadencr-project");
                assert_eq!(input["tool"], "project_visual_create");
                assert_eq!(input["arguments"]["title"], "Weekly Usage");
            }
            other => panic!("expected ContentBlockStart upgrade, got {other:?}"),
        }
        assert!(completed.events[1].user_message().is_some());
        assert!(matches!(
            completed.events[2].stream_event(),
            Some(RuntimeStreamEvent::ContentBlockStop { .. })
        ));
    }

    #[test]
    fn repeated_call_mcp_tool_raw_input_on_update_does_not_emit_spurious_delta() {
        use crate::domain::agents::acp::runtime::events_tool_call::map_tool_call_start;
        let mut idx = EventIndexer::default();
        let raw_input = json!({
            "Arguments": { "limit": 5 },
            "ServerName": "cadencr-project",
            "ToolName": "project_list_sessions"
        });
        let _ = map_tool_call_start(
            &json!({
                "toolCallId": "mcp-repeat",
                "name": "call_mcp_tool",
                "title": "MCP Tool project_list_sessions",
                "kind": "other",
                "rawInput": raw_input
            }),
            &mut idx,
            metadata(),
            &PlainHooks,
        );

        let completed = map_tool_call_update(
            &json!({
                "toolCallId": "mcp-repeat",
                "status": "completed",
                "title": "MCP Tool project_list_sessions",
                "rawInput": raw_input,
                "rawOutput": "{\"sessions\":[]}"
            }),
            &mut idx,
            metadata(),
            &PlainHooks,
        );
        assert!(
            completed.events.iter().all(|event| !matches!(
                event.stream_event(),
                Some(RuntimeStreamEvent::ContentBlockDelta { .. })
            )),
            "repeating the same wrapper rawInput must not re-pollute or emit a delta"
        );
        assert_eq!(completed.events.len(), 2);
    }

    #[test]
    fn nameless_update_repeating_wrapper_raw_input_after_plugin_canonicalization_does_not_double_payload(
    ) {
        use crate::domain::agents::acp::runtime::events_tool_call::map_tool_call_start;
        let mut idx = EventIndexer::default();
        let _ = map_tool_call_start(
            &json!({
                "toolCallId": "plugin-mcp",
                "name": "mcp__cadencr-project__project_visual_create",
                "title": "MCP Tool project_visual_create",
                "kind": "other",
                "rawInput": {
                    "server": "cadencr-project",
                    "tool": "project_visual_create",
                    "arguments": { "html": "<div>chart</div>", "title": "Weekly" }
                }
            }),
            &mut idx,
            metadata(),
            &PlainHooks,
        );

        // Plugin skipped a nameless tool_call_update repeating raw wrapper input.
        let completed = map_tool_call_update(
            &json!({
                "toolCallId": "plugin-mcp",
                "status": "completed",
                "title": "MCP Tool project_visual_create",
                "rawInput": {
                    "Arguments": { "html": "<div>chart</div>", "title": "Weekly" },
                    "ServerName": "cadencr-project",
                    "ToolName": "project_visual_create"
                },
                "rawOutput": "{\"visual_id\":1,\"version\":1,\"title\":\"Weekly\"}"
            }),
            &mut idx,
            metadata(),
            &PlainHooks,
        );
        assert!(
            completed.events.iter().all(|event| !matches!(
                event.stream_event(),
                Some(RuntimeStreamEvent::ContentBlockDelta { .. })
            )),
            "repeating raw wrapper input after plugin canonicalization must not emit a merged delta"
        );
    }

    #[test]
    fn update_upgrades_cursor_mcp_placeholder_to_canonical_start_before_result() {
        use crate::domain::agents::acp::runtime::events_tool_call::map_tool_call_start;
        use crate::domain::agents::adapter::RuntimeContentBlock;
        let mut idx = EventIndexer::default();
        let started = map_tool_call_start(
            &json!({
                "toolCallId": "cursor-vis",
                "name": "mcp__mcp__tool",
                "title": "MCP: tool",
                "kind": "other",
                "status": "pending"
            }),
            &mut idx,
            metadata(),
            &PlainHooks,
        );
        assert_eq!(idx.tool_name_for("cursor-vis"), Some("mcp__mcp__tool"));
        assert_eq!(started.events.len(), 1);

        let upgraded = map_tool_call_update(
            &json!({
                "toolCallId": "cursor-vis",
                "name": "mcp__cadencr-project__project_visual_create",
                "title": "cadencr-project-project_visual_create: project_visual_create",
                "rawInput": {
                    "server": "cadencr-project",
                    "tool": "project_visual_create",
                    "arguments": { "html": "<div>cursor chart</div>", "title": "Cursor Chart" }
                }
            }),
            &mut idx,
            metadata(),
            &PlainHooks,
        );
        assert_eq!(
            idx.tool_name_for("cursor-vis"),
            Some("mcp__cadencr-project__project_visual_create")
        );
        assert_eq!(upgraded.events.len(), 1);
        match upgraded.events[0].stream_event().unwrap() {
            RuntimeStreamEvent::ContentBlockStart {
                block: RuntimeContentBlock::ToolUse { id, name, input },
                ..
            } => {
                assert_eq!(id, "cursor-vis");
                assert_eq!(name, "mcp__cadencr-project__project_visual_create");
                assert_eq!(input["server"], "cadencr-project");
                assert_eq!(input["tool"], "project_visual_create");
                assert_eq!(input["arguments"]["title"], "Cursor Chart");
            }
            other => panic!("expected ContentBlockStart upgrade, got {other:?}"),
        }
    }
}
