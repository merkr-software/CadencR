//! Detecting Claude Code's run-in-background `Agent`/`Task` lifecycle.
//!
//! A `run_in_background` launch lets the main turn end (emit `Result`) while a
//! detached agent keeps working; the CLI auto-resumes the main agent once it
//! finishes. The shared stream reader uses the signal derived here to keep the
//! session "working" across that gap instead of going idle the moment the
//! launching turn completes (issue #58). It also counts every live background
//! task (shell commands included) so the runtime is not torn down while one
//! still has to report back. Conforms to `.claude/rules/inline-rust-tests.md`.

use claude_agent_sdk_rs::messages::TaskLifecycleKind;
use serde_json::Value;

use super::prompt_receipts::text_block;
use crate::domain::agents::adapter::{non_empty_str, BackgroundAgentSignal, RuntimeEvent};

/// Terminal task statuses reported on `system/task_notification` (`completed`,
/// `failed`, `stopped`) and `system/task_updated` (`completed`, `failed`,
/// `killed`). A background agent that reaches any of these is no longer
/// running. Kept permissive so an unforeseen terminal label still releases the
/// session instead of pinning it to a phantom "working" state.
fn is_terminal_task_status(status: Option<&str>) -> bool {
    status.is_some_and(|status| super::subagents::terminal_task_status(status).is_some())
}

/// Derive a [`BackgroundAgentSignal`] from the Claude Code task lifecycle.
///
/// A `run_in_background` `Agent`/`Task` launch surfaces as a
/// `system/task_started` with `task_type: "local_agent"`, and its completion as
/// a `system/task_notification` carrying a terminal `status`. Both reference the
/// same `task_id`, which we use as the opaque agent handle. Foreground
/// `local_agent` tasks emit the same pair, but their completion always precedes
/// the launching turn's `Result`, so tracking them is harmless. Nested
/// `local_bash` tasks are `task_type != "local_agent"` on start, so their
/// notifications never match a tracked agent.
///
/// The SDK recognizes these `system` frames as
/// `SdkMessage::TaskLifecycle` with the raw JSON preserved — we read the
/// fields straight off that value.
pub(super) fn background_agent_signal(
    msg: &claude_agent_sdk_rs::SdkMessage,
) -> Option<BackgroundAgentSignal> {
    let claude_agent_sdk_rs::SdkMessage::TaskLifecycle(event) = msg else {
        return None;
    };
    let raw = event.raw();
    let task_id = event.task_id()?;
    match event.kind() {
        TaskLifecycleKind::Started
            if raw.get("task_type").and_then(Value::as_str) == Some("local_agent") =>
        {
            Some(BackgroundAgentSignal::Started {
                agent_id: task_id.to_string(),
            })
        }
        TaskLifecycleKind::Notification
            if is_terminal_task_status(raw.get("status").and_then(Value::as_str)) =>
        {
            Some(BackgroundAgentSignal::Finished {
                agent_id: task_id.to_string(),
            })
        }
        // A stopped agent's end is first reported as a `killed` patch.
        TaskLifecycleKind::Updated
            if is_terminal_task_status(raw.pointer("/patch/status").and_then(Value::as_str)) =>
        {
            Some(BackgroundAgentSignal::Finished {
                agent_id: task_id.to_string(),
            })
        }
        _ => None,
    }
}

/// Count the background tasks still alive, from Claude Code's
/// `system/background_tasks_changed` snapshot. The CLI emits it whenever its
/// set of `run_in_background` tasks changes (a shell command, agent or monitor
/// starts or settles), always listing every live task, so its length is
/// authoritative regardless of task type. Foreground shells nested in an agent
/// never appear in it.
///
/// Like the task lifecycle above, the SDK yields it as a raw-preserving
/// `SdkMessage::TaskLifecycle`.
pub(super) fn background_task_count(msg: &claude_agent_sdk_rs::SdkMessage) -> Option<usize> {
    snapshot_tasks(msg).map(Vec::len)
}

/// The `description` of each live task the same snapshot lists: what the
/// agent called the command, agent or monitor when it launched it.
pub(super) fn background_task_labels(msg: &claude_agent_sdk_rs::SdkMessage) -> Vec<String> {
    snapshot_tasks(msg)
        .into_iter()
        .flatten()
        .filter_map(|task| task.get("description").and_then(non_empty_str))
        .collect()
}

fn snapshot_tasks(msg: &claude_agent_sdk_rs::SdkMessage) -> Option<&Vec<Value>> {
    let claude_agent_sdk_rs::SdkMessage::TaskLifecycle(event) = msg else {
        return None;
    };
    if event.kind() != TaskLifecycleKind::BackgroundTasksChanged {
        return None;
    }
    event.raw().get("tasks").and_then(Value::as_array)
}

/// Whether Claude Code reports a running shell command, in the foreground or
/// not: a `system/task_started` with `task_type: "local_bash"`. A foreground
/// command is reported only once it has run for a few seconds (about 3.5 s
/// with CLI 2.1.312).
pub(super) fn starts_shell_command(msg: &claude_agent_sdk_rs::SdkMessage) -> bool {
    let claude_agent_sdk_rs::SdkMessage::TaskLifecycle(event) = msg else {
        return false;
    };
    event.kind() == TaskLifecycleKind::Started
        && event.raw().get("task_type").and_then(Value::as_str) == Some("local_bash")
}

/// The notices of settled background tasks the running turn took in. Claude
/// Code queues one `<task-notification>` per task that ends and feeds the
/// queue to the turn still running at its next step, replaying it as a
/// top-level user message (`--replay-user-messages`, CLI 2.1.345; its
/// `isReplay` flag is not the `is_replay` the SDK reads). Only a notice no
/// turn took in makes the CLI open a turn of its own once the current one
/// ends.
pub(super) fn task_notice_signal(msg: &claude_agent_sdk_rs::SdkMessage) -> Option<RuntimeEvent> {
    let claude_agent_sdk_rs::SdkMessage::User {
        message,
        parent_tool_use_id: None,
        tool_use_result: None,
        ..
    } = msg
    else {
        return None;
    };
    let count = match message.get("content") {
        Some(Value::String(text)) => settled_notices(text),
        Some(Value::Array(blocks)) => blocks
            .iter()
            .filter_map(text_block)
            .map(settled_notices)
            .sum(),
        _ => 0,
    };
    (count > 0).then(|| RuntimeEvent::background_notice_signal(count))
}

/// How many notices in a block of queued notices report a task that ended.
/// A monitor's event lines reach the turn the same way, as notices without
/// a status, while the monitor still runs. The status heads the notice,
/// before the summary and any output it quotes.
fn settled_notices(text: &str) -> usize {
    const NOTICE: &str = "<task-notification>";
    if !text.trim_start().starts_with(NOTICE) {
        return 0;
    }
    text.split(NOTICE)
        .filter(|notice| is_terminal_task_status(notice_status(notice)))
        .count()
}

fn notice_status(notice: &str) -> Option<&str> {
    let head = notice
        .split_once("<summary>")
        .map_or(notice, |(head, _)| head);
    let (_, status) = head.split_once("<status>")?;
    status
        .split_once("</status>")
        .map(|(status, _)| status.trim())
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::{
        background_agent_signal, background_task_count, background_task_labels,
        starts_shell_command, task_notice_signal,
    };
    use crate::domain::agents::adapter::BackgroundAgentSignal;

    #[test]
    fn only_a_started_shell_task_starts_a_shell_command() {
        let starts = |value: serde_json::Value| {
            starts_shell_command(&serde_json::from_value(value).expect("valid sdk message"))
        };
        // CLI 2.1.312 wire shape for a foreground Bash command.
        assert!(starts(json!({
            "type": "system", "subtype": "task_started", "uuid": "u", "session_id": "s",
            "task_id": "b5v3b2ssu", "tool_use_id": "toolu_1", "is_backgrounded": false,
            "task_type": "local_bash", "description": "Run slow-check.sh"
        })));
        assert!(!starts(json!({
            "type": "system", "subtype": "task_started", "uuid": "u", "session_id": "s",
            "task_id": "task-abc", "tool_use_id": "toolu_2", "task_type": "local_agent"
        })));
        assert!(!starts(json!({
            "type": "system", "subtype": "task_notification", "uuid": "u", "session_id": "s",
            "task_id": "b5v3b2ssu", "status": "completed", "task_type": "local_bash"
        })));
    }

    fn signal(value: serde_json::Value) -> Option<BackgroundAgentSignal> {
        let msg: claude_agent_sdk_rs::SdkMessage =
            serde_json::from_value(value).expect("valid sdk message");
        background_agent_signal(&msg)
    }

    #[test]
    fn task_started_for_local_agent_is_started() {
        // Real wire shape: a `run_in_background` launch surfaces as
        // `system/task_started` with `task_type: "local_agent"`. The CLI tags
        // it `type: "system"`, so the SDK yields `TaskLifecycle(raw)`.
        assert_eq!(
            signal(json!({
                "type": "system", "subtype": "task_started", "uuid": "u", "session_id": "s",
                "task_id": "task-abc", "tool_use_id": "toolu_1",
                "task_type": "local_agent", "subagent_type": "general-purpose"
            })),
            Some(BackgroundAgentSignal::Started {
                agent_id: "task-abc".into()
            })
        );
    }

    #[test]
    fn task_started_for_local_bash_is_not_an_agent() {
        // A nested shell task inside an agent is not itself a background agent.
        assert_eq!(
            signal(json!({
                "type": "system", "subtype": "task_started", "uuid": "u", "session_id": "s",
                "task_id": "task-bash", "tool_use_id": "toolu_2", "task_type": "local_bash"
            })),
            None
        );
    }

    #[test]
    fn task_notification_completed_is_finished() {
        // The "came to rest" completion releases the agent, keyed by `task_id`.
        assert_eq!(
            signal(json!({
                "type": "system", "subtype": "task_notification", "uuid": "u", "session_id": "s",
                "task_id": "task-abc", "tool_use_id": "toolu_1",
                "status": "completed", "summary": "Agent came to rest"
            })),
            Some(BackgroundAgentSignal::Finished {
                agent_id: "task-abc".into()
            })
        );
    }

    #[test]
    fn stopped_and_killed_background_agents_are_finished() {
        // SDK 0.3.156 `SDKTaskNotificationMessage.status` includes `stopped`;
        // a stopped agent was pinning the session as working forever.
        assert_eq!(
            signal(json!({
                "type": "system", "subtype": "task_notification", "uuid": "u", "session_id": "s",
                "task_id": "task-abc", "tool_use_id": "toolu_1", "status": "stopped",
                "output_file": "", "summary": "Audit codex"
            })),
            Some(BackgroundAgentSignal::Finished {
                agent_id: "task-abc".into()
            })
        );
        // `SDKTaskUpdatedMessage.patch.status` reports the kill first.
        assert_eq!(
            signal(json!({
                "type": "system", "subtype": "task_updated", "uuid": "u", "session_id": "s",
                "task_id": "task-abc", "run_id": "r1",
                "patch": { "status": "killed", "end_time": 1761800000000u64 }
            })),
            Some(BackgroundAgentSignal::Finished {
                agent_id: "task-abc".into()
            })
        );
    }

    #[test]
    fn non_terminal_task_updates_are_not_finished() {
        for status in ["running", "paused", "pending"] {
            assert_eq!(
                signal(json!({
                    "type": "system", "subtype": "task_updated", "uuid": "u", "session_id": "s",
                    "task_id": "task-abc", "patch": { "status": status }
                })),
                None,
                "{status}"
            );
        }
        assert_eq!(
            signal(json!({
                "type": "system", "subtype": "task_updated", "uuid": "u", "session_id": "s",
                "task_id": "task-abc", "patch": { "is_backgrounded": true }
            })),
            None
        );
    }

    #[test]
    fn task_notification_in_progress_is_not_finished() {
        assert_eq!(
            signal(json!({
                "type": "system", "subtype": "task_notification", "uuid": "u", "session_id": "s",
                "task_id": "task-abc", "status": "in_progress"
            })),
            None
        );
    }

    fn task_count(value: serde_json::Value) -> Option<usize> {
        let msg: claude_agent_sdk_rs::SdkMessage =
            serde_json::from_value(value).expect("valid sdk message");
        background_task_count(&msg)
    }

    #[test]
    fn background_tasks_changed_counts_every_live_task() {
        // Real wire shape (CLI 2.1.310) after two `run_in_background` Bash calls.
        assert_eq!(
            task_count(json!({
                "type": "system", "subtype": "background_tasks_changed",
                "uuid": "u", "session_id": "s",
                "tasks": [
                    { "task_id": "bwhoajb5w", "run_id": "r1", "task_type": "local_bash",
                      "description": "Background sleep 12 then echo a" },
                    { "task_id": "a9c32227", "run_id": "r2", "task_type": "local_agent",
                      "subagent_type": "general-purpose", "description": "Agent" }
                ]
            })),
            Some(2)
        );
    }

    #[test]
    fn background_tasks_changed_names_the_live_tasks_it_describes() {
        let msg: claude_agent_sdk_rs::SdkMessage = serde_json::from_value(json!({
            "type": "system", "subtype": "background_tasks_changed",
            "uuid": "u", "session_id": "s",
            "tasks": [
                { "task_id": "bwhoajb5w", "task_type": "local_bash",
                  "description": " Commit the staged changes " },
                { "task_id": "a9c32227", "task_type": "local_agent", "description": "" },
                { "task_id": "m1", "task_type": "monitor" }
            ]
        }))
        .expect("valid sdk message");

        assert_eq!(background_task_count(&msg), Some(3));
        assert_eq!(
            background_task_labels(&msg),
            ["Commit the staged changes".to_string()]
        );
    }

    #[test]
    fn background_tasks_changed_with_no_tasks_is_a_zero_snapshot() {
        assert_eq!(
            task_count(json!({
                "type": "system", "subtype": "background_tasks_changed",
                "uuid": "u", "session_id": "s", "tasks": []
            })),
            Some(0)
        );
    }

    #[test]
    fn task_lifecycle_messages_are_not_snapshots() {
        assert_eq!(
            task_count(json!({
                "type": "system", "subtype": "task_started", "uuid": "u", "session_id": "s",
                "task_id": "task-bash", "tool_use_id": "toolu_2", "task_type": "local_bash"
            })),
            None
        );
    }

    #[test]
    fn plain_assistant_message_has_no_signal() {
        assert_eq!(
            signal(json!({
                "type": "assistant", "uuid": "u", "session_id": "s",
                "message": { "id": "m", "model": "claude-opus-4-8",
                    "content": [{ "type": "text", "text": "hi" }] }
            })),
            None
        );
    }

    #[test]
    fn replayed_task_notifications_count_the_notices_the_turn_took_in() {
        let taken = |value: serde_json::Value| {
            task_notice_signal(&serde_json::from_value(value).expect("valid sdk message"))
                .map_or(0, |event| event.background_notices_taken())
        };
        // CLI 2.1.345 wire shape, fed to the running turn.
        let notice = "<task-notification>\n<task-id>bggzghj5g</task-id>\n<status>completed</status>\n</task-notification>";
        let replay = |content: serde_json::Value, parent: Option<&str>| {
            json!({
                "type": "user", "session_id": "s", "uuid": "u", "isReplay": true,
                "parent_tool_use_id": parent,
                "message": { "role": "user", "content": content },
                "origin": { "kind": "task-notification" }
            })
        };
        assert_eq!(taken(replay(json!(notice), None)), 1);
        assert_eq!(taken(replay(json!(format!("{notice}\n{notice}")), None)), 2);
        assert_eq!(
            taken(replay(
                json!([{ "type": "text", "text": "<agent-message>done</agent-message>" },
                       { "type": "text", "text": notice },
                       { "type": "tool_result", "tool_use_id": "t", "content": notice }]),
                None
            )),
            1
        );
        assert_eq!(taken(replay(json!(notice), Some("toolu_agent"))), 0);
        assert_eq!(taken(replay(json!("Continue the task"), None)), 0);
        assert_eq!(taken(replay(json!(format!("Quote: {notice}")), None)), 0);
    }

    /// C1 (4674) and R4 (4673) watched each hook with a Monitor: its output
    /// lines reach the turn as notices too, while it still runs. Counting
    /// them would cancel a settled task whose own notice is still queued.
    #[test]
    fn a_monitor_event_line_is_no_settled_task() {
        let taken = |text: &str| {
            let value = json!({
                "type": "user", "session_id": "s", "uuid": "u", "isReplay": true,
                "parent_tool_use_id": null,
                "message": { "role": "user", "content": text }
            });
            task_notice_signal(&serde_json::from_value(value).expect("valid sdk message"))
                .map_or(0, |event| event.background_notices_taken())
        };
        // CLI 2.1.345 wire shapes. The CLI escapes an event's output, so the
        // tag quoted in this one cannot occur: the head rule is a backstop.
        let event = "<task-notification>\n<task-id>bs1o7efub</task-id>\n<summary>Monitor event: \"hook\"</summary>\n<event>step 3 <status>completed</status></event>\n</task-notification>";
        let ended = "<task-notification>\n<task-id>bs1o7efub</task-id>\n<tool-use-id>toolu_1</tool-use-id>\n<status>completed</status>\n<summary>Monitor \"hook\" stream ended</summary>\n</task-notification>";
        let killed = "<task-notification>\n<task-id>b757vlfqe</task-id>\n<status>killed</status>\n<summary>Background command \"Commit 3\" was stopped</summary>\n</task-notification>";
        assert_eq!(taken(event), 0);
        assert_eq!(taken(&format!("{event}\n{ended}")), 1);
        assert_eq!(taken(&format!("{killed}\n{event}\n{ended}")), 2);
    }
}
