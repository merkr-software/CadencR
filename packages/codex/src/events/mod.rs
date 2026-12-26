use std::time::Instant;

use serde_json::Value;

mod signals;
mod subagents;
mod turn_errors;
// Overflow tests for the `collabAgentToolCall` wire path. Split out of the
// inline test module only to keep every file under the 400-line cap.
#[cfg(test)]
mod subagents_collab;

pub(super) use self::signals::rerouted_model;
use self::signals::{
    child_error_event, model_rerouted_event, result_event, text_delta_event, turn_started_event,
};
use self::subagents::apply_subagent_parent_tool_use_id;
use self::turn_errors::error_notification_events;
pub(super) use self::turn_errors::{provider_error_event, TurnErrorState};
use super::event_items::{
    command_output_delta_event, file_patch_updated_event, item_events, tool_json_delta_event,
};
use super::event_json::compact_event;
use super::event_plan::plan_updated_event;
use super::event_raw::raw_response_item_events;
use super::event_reasoning::{
    reasoning_delta_event, reasoning_summary_part_added, ReasoningDeltaKind,
};
use super::event_state::IndexState;
use super::event_subagent_reports::{read_subagent_facts, subagent_report_event};
use super::event_subagent_routes::register_thread_started_route;
use super::event_usage::{
    capture_raw_response_usage, flush_raw_response_usage_events, usage_events,
};
use super::quota::quota_updated_event;
use cadencr_agent_api::adapter::RuntimeEvent;

pub fn notification_events(
    method: &str,
    params: Value,
    model: Option<&str>,
    index_state: &mut IndexState,
) -> Vec<RuntimeEvent> {
    // Again here, not only in the event loop: route recovery runs synthetic
    // notifications without `threadId` in between, which enter the root.
    index_state.enter_notification(&params);
    // Read before routing consumes the params; resolve after it, since
    // routing is what registers a newly spawned child thread.
    let facts = read_subagent_facts(method, &params);
    let mut events = route_notification(method, params, model, index_state);
    events.extend(subagent_report_event(facts, index_state, Instant::now()));
    events
}

fn route_notification(
    method: &str,
    params: Value,
    model: Option<&str>,
    index_state: &mut IndexState,
) -> Vec<RuntimeEvent> {
    // Codex multi-agent v2 announces a child thread separately from the raw
    // `spawn_agent` function call. Join those notifications before routing
    // this event so the child's very first streamed item is nested correctly.
    let mut events = register_thread_started_route(method, &params, index_state);

    let thread_id = params.get("threadId").and_then(Value::as_str);
    let untracked = thread_id.is_some_and(|id| index_state.is_untracked_thread(id));
    if untracked
        && !matches!(
            method,
            "thread/tokenUsage/updated" | "rawResponse/completed" | "turn/completed"
        )
    {
        return events;
    }
    let subagent_parent_tool_use_id = thread_id
        .filter(|_| index_state.has_any_subagents())
        .and_then(|thread| index_state.subagent_parent_tool_use_id(thread))
        .map(ToOwned::to_owned);

    if let Some(thread) = thread_id {
        let is_root = index_state.is_root_thread(thread);
        events.extend(
            index_state
                .turn_errors
                .recovered_event(method, thread, is_root),
        );
    }

    if let ("turn/completed", Some(parent)) = (method, subagent_parent_tool_use_id.as_deref()) {
        events.extend(flush_raw_response_usage_events(&params, index_state));
        // The child's `error` notification already surfaced this failure.
        let turn_id = params["turn"]["id"].as_str().unwrap_or_default();
        if !index_state.turn_errors.take_surfaced(turn_id) {
            events.extend(child_error_event(params, parent));
        }
        return events;
    }

    // The todo list belongs to the root agent: a child's plan would replace it.
    if method == "turn/plan/updated" && subagent_parent_tool_use_id.is_some() {
        return events;
    }

    events.extend(dispatch_notification(method, params, model, index_state));
    if untracked {
        // Guardian/foreign threads and unresolved children must not leak
        // content or terminal signals into the root conversation.
        events.retain(RuntimeEvent::is_usage_accounting);
    } else if let Some(parent_tool_use_id) = subagent_parent_tool_use_id {
        apply_subagent_parent_tool_use_id(&mut events, &parent_tool_use_id);
    }
    events
}

fn dispatch_notification(
    method: &str,
    params: Value,
    model: Option<&str>,
    index_state: &mut IndexState,
) -> Vec<RuntimeEvent> {
    match method {
        "turn/started" => turn_started_event(params, model).into_iter().collect(),
        "model/rerouted" => model_rerouted_event(params).into_iter().collect(),
        "turn/completed" => {
            let mut events = flush_raw_response_usage_events(&params, index_state);
            events.push(result_event(params));
            events
        }
        "thread/tokenUsage/updated" => usage_events(params, index_state),
        "thread/compacted" => vec![compact_event(params)],
        "turn/plan/updated" => vec![plan_updated_event(params, index_state)],
        "item/commandExecution/outputDelta" | "command/exec/outputDelta" => {
            command_output_delta_event(params, index_state)
        }
        "item/fileChange/outputDelta" => tool_json_delta_event(params, "output", index_state),
        "item/fileChange/patchUpdated" => file_patch_updated_event(params, index_state),
        "item/mcpToolCall/progress" => tool_json_delta_event(params, "progress", index_state),
        "item/started" => item_events(params, false, index_state),
        "item/completed" => item_events(params, true, index_state),
        "rawResponseItem/completed" => raw_response_item_events(params, index_state),
        "rawResponse/completed" => {
            capture_raw_response_usage(&params, index_state);
            Vec::new()
        }
        "item/agentMessage/delta" => text_delta_event(params, model, index_state),
        "item/reasoning/summaryPartAdded" => {
            reasoning_summary_part_added(params, index_state);
            Vec::new()
        }
        "item/reasoning/textDelta" => {
            reasoning_delta_event(ReasoningDeltaKind::Content, params, index_state)
        }
        "item/reasoning/summaryTextDelta" => {
            reasoning_delta_event(ReasoningDeltaKind::Summary, params, index_state)
        }
        "error" => error_notification_events(&params, &mut index_state.turn_errors),
        other => account_events(other, &params),
    }
}

/// Notifications about the account rather than the turn.
fn account_events(method: &str, params: &Value) -> Vec<RuntimeEvent> {
    if method == "account/rateLimits/updated" {
        return quota_updated_event(params).into_iter().collect();
    }
    log_unmapped_notification(method);
    Vec::new()
}

fn log_unmapped_notification(method: &str) {
    // Consumed outside this mapper: routing, lifecycle, pending server
    // requests and MCP startup status read these from the same stream.
    if matches!(
        method,
        "thread/started"
            | "thread/status/changed"
            | "thread/closed"
            | "serverRequest/resolved"
            | "thread/goal/updated"
            | "thread/goal/cleared"
            | "mcpServer/startupStatus/updated"
    ) {
        return;
    }
    tracing::debug!(method, "Codex notification has no runtime mapping; ignored");
}

pub fn turn_id_from_started(params: &Value) -> Option<String> {
    params
        .get("turn")
        .and_then(|turn| turn.get("id"))
        .and_then(Value::as_str)
        .map(ToOwned::to_owned)
}

#[cfg(test)]
mod tests {
    use super::super::event_state::IndexState;
    use super::notification_events;
    use cadencr_agent_api::adapter::{RuntimeEvent, RuntimeStreamEvent, RuntimeUserContentBlock};
    use serde_json::json;

    fn map_events(method: &str, params: serde_json::Value) -> Vec<RuntimeEvent> {
        let mut indexes = IndexState::default();
        notification_events(method, params, None, &mut indexes)
    }

    #[test]
    fn tool_completion_without_start_emits_call_then_result() {
        let events = map_events(
            "item/completed",
            json!({
                "threadId": "thread",
                "item": {
                    "type": "commandExecution",
                    "id": "cmd",
                    "command": "pwd",
                    "status": "completed"
                }
            }),
        );
        assert_eq!(events.len(), 2);
        assert!(matches!(
            events[0].stream_event(),
            Some(RuntimeStreamEvent::ContentBlockStart { .. })
        ));
        assert!(events[1].user_message().is_some());
    }

    #[test]
    fn command_action_item_does_not_emit_completed_bash_fallback() {
        let mut indexes = IndexState::default();
        let started = notification_events(
            "item/started",
            json!({
                "threadId": "thread",
                "item": {
                    "type": "commandExecution",
                    "id": "cmd",
                    "command": "/bin/zsh -lc 'cat /etc/hosts'",
                    "commandActions": [{ "type": "read", "path": "/etc/hosts" }]
                }
            }),
            None,
            &mut indexes,
        );
        let completed = notification_events(
            "item/completed",
            json!({
                "threadId": "thread",
                "item": {
                    "type": "commandExecution",
                    "id": "cmd",
                    "command": "/bin/zsh -lc 'cat /etc/hosts'",
                    "status": "completed"
                }
            }),
            None,
            &mut indexes,
        );

        assert!(matches!(
            started[0].stream_event(),
            Some(RuntimeStreamEvent::ContentBlockStart {
                block: cadencr_agent_api::adapter::RuntimeContentBlock::ToolUse { name, .. },
                ..
            }) if name == "Read"
        ));
        assert!(completed.is_empty());
    }

    #[test]
    fn tool_start_emits_tool_use() {
        let events = map_events(
            "item/started",
            json!({
                "threadId": "thread",
                "item": { "type": "fileChange", "id": "patch", "changes": [] }
            }),
        );
        assert_eq!(events.len(), 1);
        assert!(matches!(
            events[0].stream_event(),
            Some(RuntimeStreamEvent::ContentBlockStart { .. })
        ));
    }

    #[test]
    fn a_refused_patch_ends_in_an_error_result() {
        for (status, refused) in [("declined", true), ("failed", true), ("completed", false)] {
            let mut index_state = IndexState::default();
            let mut patch = |method: &str, status: &str| {
                let params = json!({
                    "threadId": "thread",
                    "item": { "type": "fileChange", "id": "patch", "changes": [], "status": status }
                });
                notification_events(method, params, None, &mut index_state)
            };
            patch("item/started", "inProgress");
            let completed = patch("item/completed", status);
            let result = completed[0].user_message().unwrap();
            assert!(
                matches!(
                    result.content[0],
                    cadencr_agent_api::adapter::RuntimeUserContentBlock::ToolResult { is_error, .. }
                        if is_error == refused
                ),
                "{status}"
            );
        }
    }

    #[test]
    fn command_output_delta_without_visible_command_is_suppressed() {
        let events = map_events(
            "item/commandExecution/outputDelta",
            json!({
                "threadId": "thread",
                "itemId": "cmd",
                "delta": "new chunk",
                "aggregatedOutput": "old\nnew chunk"
            }),
        );

        assert!(events.is_empty());
    }

    #[test]
    fn turn_plan_updated_emits_todowrite_tool() {
        let events = map_events(
            "turn/plan/updated",
            json!({
                "threadId": "thread",
                "turnId": "turn_1",
                "plan": [
                    { "step": "Read code", "status": "completed" },
                    { "step": "Patch code", "status": "inProgress" }
                ]
            }),
        );

        let Some(RuntimeStreamEvent::ContentBlockStart { block, .. }) = events[0].stream_event()
        else {
            panic!("expected TodoWrite start");
        };
        let cadencr_agent_api::adapter::RuntimeContentBlock::ToolUse { name, input, .. } = block
        else {
            panic!("expected tool use");
        };
        assert_eq!(name, "TodoWrite");
        assert_eq!(input["todos"][0]["status"], "completed");
        assert_eq!(input["todos"][1]["status"], "in_progress");
    }

    #[test]
    fn a_child_plan_leaves_the_root_todo_list_alone() {
        let mut indexes = IndexState::for_root_thread("root");
        indexes.record_subagent_thread("child", "call_spawn");
        let plan = |thread: &str| {
            json!({
                "threadId": thread,
                "turnId": format!("turn_{thread}"),
                "plan": [{ "step": "Read code", "status": "inProgress" }]
            })
        };
        let child = notification_events("turn/plan/updated", plan("child"), None, &mut indexes);
        assert!(child.is_empty());
        let root = notification_events("turn/plan/updated", plan("root"), None, &mut indexes);
        assert_eq!(root.len(), 1);
    }

    #[test]
    fn plan_item_emits_visible_approval_gate() {
        let events = map_events(
            "item/completed",
            json!({
                "threadId": "thread",
                "item": {
                    "type": "Plan",
                    "id": "plan_1",
                    "text": "## Proposed plan"
                }
            }),
        );

        assert_eq!(events.len(), 2);
        let Some(RuntimeStreamEvent::ContentBlockStart { block, .. }) = events[0].stream_event()
        else {
            panic!("expected ExitPlanMode block");
        };
        let cadencr_agent_api::adapter::RuntimeContentBlock::ToolUse {
            id, name, input, ..
        } = block
        else {
            panic!("expected tool use");
        };
        assert_eq!(id, "codex_plan_approval_plan_1");
        assert_eq!(name, "ExitPlanMode");
        assert_eq!(input["plan"], "## Proposed plan");
        assert_eq!(events[1].raw_json()["type"], "codex_permission_request");
        assert_eq!(
            events[1].raw_json()["request_id"],
            "codex_plan_approval_plan_1"
        );
        assert_eq!(events[1].raw_json()["tool_name"], "ExitPlanMode");
    }

    #[test]
    fn plan_start_waits_for_completed_text() {
        let events = map_events(
            "item/started",
            json!({
                "threadId": "thread",
                "item": {
                    "type": "Plan",
                    "id": "plan_1"
                }
            }),
        );

        assert!(events.is_empty());
    }

    #[test]
    fn context_compaction_start_does_not_emit_divider() {
        let events = map_events(
            "item/started",
            json!({
                "threadId": "thread",
                "item": {
                    "type": "contextCompaction",
                    "id": "compact_1"
                }
            }),
        );

        assert_eq!(events.len(), 1);
        assert!(!events[0].is_compact_boundary());
    }

    #[test]
    fn context_compaction_start_emits_provider_turn_started_signal() {
        let events = map_events(
            "item/started",
            json!({
                "threadId": "thread",
                "turnId": "turn_compact",
                "item": {
                    "type": "contextCompaction",
                    "id": "compact_1"
                }
            }),
        );

        assert_eq!(events.len(), 1);
        assert!(events[0].is_turn_started_signal());
        assert!(events[0].stream_event().is_none());
        assert!(!events[0].is_compact_boundary());
    }

    #[test]
    fn context_compaction_completion_emits_single_divider_with_metadata() {
        let events = map_events(
            "item/completed",
            json!({
                "threadId": "thread",
                "item": {
                    "type": "contextCompaction",
                    "id": "compact_1",
                    "trigger": "manual",
                    "preTokens": 90_000
                }
            }),
        );

        assert_eq!(events.len(), 1);
        assert!(events[0].is_compact_boundary());
        let metadata = events[0].compact_metadata().expect("compact metadata");
        assert_eq!(metadata.trigger.as_deref(), Some("manual"));
        assert_eq!(metadata.pre_tokens, Some(90_000));
    }

    #[test]
    fn null_mcp_error_is_successful_tool_result() {
        let events = map_events(
            "item/completed",
            json!({
                "threadId": "thread",
                "item": {
                    "type": "mcpToolCall",
                    "id": "tool",
                    "server": "cadencr-browser",
                    "tool": "browser_open_url",
                    "error": null,
                    "result": { "ok": true }
                }
            }),
        );
        let message = events
            .iter()
            .find_map(RuntimeEvent::user_message)
            .expect("expected tool result");
        let RuntimeUserContentBlock::ToolResult { is_error, .. } = &message.content[0] else {
            panic!("expected tool result block");
        };
        assert!(!is_error);
    }
}
