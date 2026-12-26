//! Shared tool item identity, stream starts and results across item kinds.

use serde_json::Value;

use super::event_json::{metadata, runtime_stream_event, thread_id, user_raw};
use super::event_state::IndexState;
use cadencr_agent_api::adapter::{
    RuntimeContentBlock, RuntimeEvent, RuntimeEventKind, RuntimeStreamEvent,
    RuntimeUserContentBlock, RuntimeUserMessage,
};

pub(super) fn item(params: &Value) -> Option<&Value> {
    params.get("item")
}

pub(super) fn item_id(item: &Value) -> String {
    item.get("id")
        .and_then(Value::as_str)
        .unwrap_or("codex_item")
        .to_string()
}

pub(super) fn tool_item_with_input(
    params: Value,
    name: &str,
    input: Value,
    completed: bool,
    index_state: &mut IndexState,
) -> Vec<RuntimeEvent> {
    let Some(item) = item(&params) else {
        return Vec::new();
    };
    let item_id = item_id(item);
    let id = index_state.canonical_id(&item_id);
    if completed {
        let mut events = Vec::new();
        if !index_state.has_index(&item_id) {
            let sid = thread_id(&params).to_string();
            let block = RuntimeContentBlock::ToolUse {
                id: id.clone(),
                name: name.to_string(),
                input: input.clone(),
            };
            events.push(stream_start_event(
                &sid,
                index_state.index_for(&item_id),
                block,
            ));
        }
        if index_state.record_result(&id) {
            events.push(tool_result_event(&params, id, input));
        }
        return events;
    }
    if index_state.has_index(&item_id) {
        return Vec::new();
    }
    let sid = thread_id(&params).to_string();
    let block = RuntimeContentBlock::ToolUse {
        id: id.clone(),
        name: name.to_string(),
        input,
    };
    vec![stream_start_event(
        &sid,
        index_state.index_for(&item_id),
        block,
    )]
}

pub(super) fn stream_start_event(
    session_id: &str,
    index: u64,
    block: RuntimeContentBlock,
) -> RuntimeEvent {
    runtime_stream_event(
        session_id,
        RuntimeStreamEvent::ContentBlockStart { index, block },
    )
}

fn tool_result_event(params: &Value, id: String, input: Value) -> RuntimeEvent {
    // A patch the user refused is `declined`: it changed nothing.
    let declined = input.get("status").and_then(Value::as_str) == Some("declined");
    let is_error = declined || item_failed(&input);
    tool_result_event_with_error(params, id, input, is_error)
}

/// Whether a completed item failed: it carries an `error`, or its status says
/// so (a command that exited non-zero, a collab call, which has no `error`).
pub(super) fn item_failed(item: &Value) -> bool {
    item.get("status").and_then(Value::as_str) == Some("failed")
        || item.get("error").is_some_and(|error| !error.is_null())
}

pub(super) fn tool_result_event_with_error(
    params: &Value,
    id: String,
    content: Value,
    is_error: bool,
) -> RuntimeEvent {
    let sid = thread_id(params).to_string();
    RuntimeEvent::new(
        metadata(
            &sid,
            user_raw(
                &sid,
                None,
                vec![serde_json::json!({
                    "type": "tool_result",
                    "tool_use_id": id,
                    "is_error": is_error,
                    "content": content,
                })],
            ),
        ),
        RuntimeEventKind::UserMessage {
            message: RuntimeUserMessage {
                content: vec![RuntimeUserContentBlock::ToolResult {
                    tool_use_id: Some(id),
                    is_error,
                    content,
                }],
            },
            parent_tool_use_id: None,
        },
    )
}
