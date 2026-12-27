//! ACP `plan` SessionUpdate → synthetic `TodoWrite` tool block.
//!
//! Some ACP agents are doubly chatty: they send a `tool_call(todowrite)` AND
//! a `session/update plan` carrying the same entries. Suppress the plan path
//! in that case so a single TodoWrite block is produced.
//!
//! For ACP agents that only emit `plan` (no TodoWrite tool_call), we open and
//! close a `TodoWrite` block like a tool call's, so the FE renders it
//! identically — no provider-specific FE branching. A whole assistant message
//! would not do: once a block of the turn has streamed, the desktop reads it as
//! the final copy of what it already shows and skips a tool it doesn't know.

use serde_json::{json, Value};
use uuid::Uuid;

use cadencr_agent_api::adapter::{RuntimeContentBlock, RuntimeEventMetadata};

use super::events_stream_blocks::EventIndexer;
use super::events_tool_call::MappedUpdate;
use super::stream_events::{stream_start_event, stream_stop_event};

pub fn map_plan(
    body: &Value,
    indexer: &mut EventIndexer,
    metadata: &RuntimeEventMetadata,
) -> MappedUpdate {
    if indexer.last_todowrite_call_id.is_some() {
        return MappedUpdate { events: vec![] };
    }
    let todos: Vec<Value> = body
        .get("entries")
        .and_then(Value::as_array)
        .map(|entries| entries.iter().map(normalize_plan_entry).collect())
        .unwrap_or_default();
    if !todos.is_empty() {
        indexer.mark_plan_todowrite_emitted();
    }
    let session_id = metadata.session_id.as_deref().unwrap_or("");
    let index = indexer.next_anonymous();
    // Unique across restarts: a resumed session that reused an id would
    // rewrite the older list's row instead of adding the new list.
    let block = RuntimeContentBlock::ToolUse {
        id: format!("acp-plan-{}", Uuid::new_v4()),
        name: "TodoWrite".to_string(),
        input: json!({ "todos": todos }),
    };
    MappedUpdate {
        events: vec![
            stream_start_event(session_id, index, block, None),
            stream_stop_event(session_id, index, None),
        ],
    }
}

fn normalize_plan_entry(entry: &Value) -> Value {
    let content = entry
        .get("content")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let status = entry
        .get("status")
        .and_then(Value::as_str)
        .unwrap_or("pending")
        .to_string();
    let active_form = entry
        .get("activeForm")
        .and_then(Value::as_str)
        .map(ToOwned::to_owned)
        .unwrap_or_else(|| content.clone());
    json!({ "content": content, "status": status, "activeForm": active_form })
}

#[cfg(test)]
mod tests {
    use super::map_plan;
    use crate::runtime::events::session_update_to_events;
    use crate::runtime::events_stream_blocks::EventIndexer;
    use crate::runtime::events_tool_call::map_tool_call_start;
    use crate::runtime::provider_hooks::AcpProviderHooks;
    use cadencr_agent_api::adapter::{
        RuntimeContentBlock, RuntimeEvent, RuntimeEventMetadata, RuntimePermissionMode,
        RuntimeStreamEvent,
    };
    use serde_json::{json, Value};

    struct PlainHooks;

    #[async_trait::async_trait]
    impl AcpProviderHooks for PlainHooks {
        fn normalize_tool_name(&self, raw: &str) -> String {
            raw.to_string()
        }

        fn normalize_tool_input(&self, _tool_name: &str, input: Value) -> Value {
            input
        }

        fn mode_for_permission_mode(&self, _: RuntimePermissionMode) -> Option<String> {
            None
        }
    }

    /// The todo block `events` open and close: its index, id and input.
    fn todo_block(events: &[RuntimeEvent]) -> (u64, &str, &Value) {
        let [start, stop] = events else {
            panic!("expected a start and a stop, got {events:?}");
        };
        let Some(RuntimeStreamEvent::ContentBlockStart {
            index,
            block: RuntimeContentBlock::ToolUse { id, name, input },
        }) = start.stream_event()
        else {
            panic!("unexpected start: {start:?}");
        };
        assert_eq!(name, "TodoWrite");
        assert!(matches!(
            stop.stream_event(),
            Some(RuntimeStreamEvent::ContentBlockStop { index: closed }) if closed == index
        ));
        (*index, id, input)
    }

    #[test]
    fn map_plan_normalizes_entries_into_frontend_todowrite_shape() {
        let mut idx = EventIndexer::default();
        let result = map_plan(
            &json!({
                "entries": [
                    { "content": "step 1", "priority": "high", "status": "pending" },
                    { "content": "step 2", "priority": "low", "status": "in_progress" }
                ]
            }),
            &mut idx,
            &RuntimeEventMetadata::default(),
        );
        let (_, _, input) = todo_block(&result.events);
        let todos = input["todos"].as_array().expect("todos array");
        assert_eq!(todos.len(), 2);
        assert_eq!(todos[0]["content"], "step 1");
        assert_eq!(todos[0]["status"], "pending");
        assert_eq!(todos[0]["activeForm"], "step 1");
        assert_eq!(todos[1]["status"], "in_progress");
        assert!(input.get("entries").is_none());
    }

    /// The desktop skips a tool it doesn't know in a whole assistant message
    /// once the turn streamed something: the list must open its own block.
    #[test]
    fn a_plan_amid_streamed_thinking_opens_its_own_tool_block() {
        let mut idx = EventIndexer::default();
        let mut update = |update: Value| {
            let params = json!({ "sessionId": "s-1", "update": update });
            session_update_to_events(&params, &mut idx, None, Some("s-1"), &PlainHooks).events
        };
        update(json!({
            "sessionUpdate": "agent_thought_chunk",
            "content": { "type": "text", "text": "Let me plan" }
        }));
        let events = update(json!({
            "sessionUpdate": "plan",
            "entries": [{ "content": "step 1", "status": "pending" }]
        }));

        assert!(matches!(
            events[0].stream_event(),
            Some(RuntimeStreamEvent::ContentBlockStop { .. })
        ));
        todo_block(&events[1..]);
        let raw = events[1].raw_json();
        assert_eq!(raw["type"], "stream_event");
        assert_eq!(raw["session_id"], "s-1");
        assert_eq!(raw["event"]["type"], "content_block_start");
        let block = &raw["event"]["content_block"];
        assert_eq!(block["name"], "TodoWrite");
        assert_eq!(block["input"]["todos"][0]["content"], "step 1");
    }

    /// A resumed session starts from a fresh indexer: an id it reused would
    /// rewrite the older list's row.
    #[test]
    fn plans_never_reuse_an_id_after_a_restart() {
        let plan = || {
            map_plan(
                &json!({ "entries": [{ "content": "step 1", "status": "pending" }] }),
                &mut EventIndexer::default(),
                &RuntimeEventMetadata::default(),
            )
        };
        let (before, after) = (plan(), plan());
        assert_ne!(todo_block(&before.events).1, todo_block(&after.events).1);
    }

    #[test]
    fn map_plan_with_no_entries_produces_an_empty_todo_list() {
        let mut idx = EventIndexer::default();
        let result = map_plan(&json!({}), &mut idx, &RuntimeEventMetadata::default());
        let (_, _, input) = todo_block(&result.events);
        assert_eq!(input["todos"].as_array().unwrap().len(), 0);
    }

    #[test]
    fn map_plan_is_suppressed_when_a_todowrite_tool_call_was_already_recorded() {
        let mut idx = EventIndexer::default();
        idx.record_tool_name("call-1", "TodoWrite");
        let result = map_plan(
            &json!({
                "entries": [{ "content": "Step", "status": "pending", "priority": "high" }]
            }),
            &mut idx,
            &RuntimeEventMetadata::default(),
        );
        assert!(result.events.is_empty());
    }

    #[test]
    fn plan_before_todowrite_tool_call_does_not_duplicate_todo_ui() {
        let mut idx = EventIndexer::default();
        let plan = map_plan(
            &json!({
                "entries": [{ "content": "Step", "status": "pending" }]
            }),
            &mut idx,
            &RuntimeEventMetadata::default(),
        );
        todo_block(&plan.events);

        let tool_call = map_tool_call_start(
            &json!({
                "toolCallId": "todo-after-plan",
                "toolName": "TodoWrite",
                "rawInput": {}
            }),
            &mut idx,
            RuntimeEventMetadata::default(),
            &PlainHooks,
        );

        assert!(tool_call.events.is_empty());
    }

    #[test]
    fn empty_plan_does_not_suppress_later_todowrite_tool_call() {
        let mut idx = EventIndexer::default();
        let plan = map_plan(&json!({}), &mut idx, &RuntimeEventMetadata::default());
        todo_block(&plan.events);

        let tool_call = map_tool_call_start(
            &json!({
                "toolCallId": "todo-after-empty-plan",
                "toolName": "TodoWrite",
                "rawInput": {}
            }),
            &mut idx,
            RuntimeEventMetadata::default(),
            &PlainHooks,
        );

        assert_eq!(tool_call.events.len(), 1);
    }

    #[test]
    fn populated_plan_does_not_suppress_real_todowrite_tool_call_input() {
        let mut idx = EventIndexer::default();
        let plan = map_plan(
            &json!({
                "entries": [{ "content": "Step", "status": "pending" }]
            }),
            &mut idx,
            &RuntimeEventMetadata::default(),
        );
        todo_block(&plan.events);

        let tool_call = map_tool_call_start(
            &json!({
                "toolCallId": "todo-real-after-plan",
                "toolName": "TodoWrite",
                "rawInput": { "todos": [{ "content": "Next", "status": "pending" }] }
            }),
            &mut idx,
            RuntimeEventMetadata::default(),
            &PlainHooks,
        );

        assert_eq!(tool_call.events.len(), 1);
    }
}
