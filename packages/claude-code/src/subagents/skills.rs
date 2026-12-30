//! Skills that run as sub-agents (`context: fork` in their `SKILL.md`).
//!
//! Nothing in a `Skill` call says whether the skill forks: an ordinary one
//! runs in the main conversation and stays a plain tool call. A call is
//! therefore only remembered when it is made, and becomes a sub-agent carrier
//! once the CLI shows an agent behind it, whichever comes first (CLI 2.1.357):
//!
//! - `task_started` naming the call, with a `subagent_type`. A shell command
//!   the skill runs is a task of the call too, but names no agent;
//! - a message whose `parent_tool_use_id` is the call;
//! - its structured result, `{success, commandName, status: "forked", agentId,
//!   result, background?}`. An ordinary skill's has no `status`.
//!
//! `status: "forked"` says how the skill ran, not that it succeeded: a fork
//! whose agent failed reports it with `success: true` and its error as the
//! `result`. Only the task queue tells the two apart.
//!
//! The CLI runs a skill's fork in the background by default, but waits for it
//! under `--print`, which is how Cadencr runs it. `background: true` in the
//! result marks the launch ack of one it did not wait for.

use serde_json::Value;

use super::task_events::TaskEvent;
use super::{CarrierPhase, ClaudeSubagentState};
use cadencr_agent_api::adapter::{
    non_empty_str, RuntimeSubagentPatch, RuntimeSubagentStatus, RuntimeSubagentUpdate,
};

const SKILL_TOOL_NAME: &str = "Skill";

/// A `Skill` call not known to run an agent.
#[derive(Debug)]
pub(super) struct SkillCall {
    skill: Option<String>,
    args: Option<String>,
    /// Carrier of the sub-agent that made the call.
    parent: Option<String>,
}

impl ClaudeSubagentState {
    pub(super) fn remember_skill_calls(
        &mut self,
        parent: Option<&str>,
        content: &[claude_agent_sdk_rs::ContentBlock],
    ) {
        for block in content {
            let claude_agent_sdk_rs::ContentBlock::ToolUse { id, name, input } = block else {
                continue;
            };
            if name != SKILL_TOOL_NAME || self.carriers.contains_key(id) {
                continue;
            }
            let text = |key: &str| input.get(key).and_then(non_empty_str);
            self.skills.insert(
                id.clone(),
                SkillCall {
                    skill: text("skill"),
                    args: text("args"),
                    parent: parent.map(str::to_string),
                },
            );
        }
    }

    /// The call `msg` shows an agent behind, made a carrier.
    pub(super) fn promote_forked_skill(
        &mut self,
        msg: &claude_agent_sdk_rs::SdkMessage,
    ) -> Option<RuntimeSubagentUpdate> {
        if self.skills.is_empty() {
            return None;
        }
        let id = match msg {
            claude_agent_sdk_rs::SdkMessage::Assistant {
                parent_tool_use_id, ..
            } => parent_tool_use_id.clone()?,
            claude_agent_sdk_rs::SdkMessage::User {
                message,
                parent_tool_use_id,
                tool_use_result,
                ..
            } => match parent_tool_use_id
                .as_ref()
                .filter(|parent| self.skills.contains_key(*parent))
            {
                Some(parent) => parent.clone(),
                None => self.finished_skill(message, tool_use_result.as_ref())?,
            },
            claude_agent_sdk_rs::SdkMessage::TaskLifecycle(event) => {
                match TaskEvent::parse(event)? {
                    TaskEvent::Started {
                        tool_use_id: Some(id),
                        agent_type: Some(_),
                        ..
                    } => id,
                    _ => return None,
                }
            }
            _ => return None,
        };
        let SkillCall {
            skill,
            args,
            parent,
        } = self.skills.remove(&id)?;
        self.carriers.insert(id.clone(), CarrierPhase::Live);
        let patch = RuntimeSubagentPatch {
            status: Some(RuntimeSubagentStatus::Running),
            agent_name: skill,
            description: args.clone(),
            prompt: args,
            ..RuntimeSubagentPatch::default()
        };
        Some(RuntimeSubagentUpdate::new(id, patch).with_parent(parent))
    }

    /// The call this result ends, when it is a fork's. Any other call it ends
    /// ran no agent and is forgotten.
    fn finished_skill(&mut self, message: &Value, structured: Option<&Value>) -> Option<String> {
        let ids = super::tool_result_ids(message);
        if let ([id], Some(structured)) = (ids.as_slice(), structured) {
            if is_fork_result(structured) {
                return Some((*id).to_string());
            }
        }
        for id in ids {
            self.skills.remove(id);
        }
        None
    }
}

/// The CLI wraps a fork's report in lines meant for the model (`Skill "x"
/// completed (forked execution).`). Its transcript keeps the report alone,
/// like any sub-agent's.
pub(super) fn unwrap_fork_report(msg: &mut claude_agent_sdk_rs::SdkMessage) {
    let claude_agent_sdk_rs::SdkMessage::User {
        message,
        tool_use_result: Some(structured),
        ..
    } = msg
    else {
        return;
    };
    if !is_fork_result(structured) || is_background(structured) {
        return;
    }
    let Some(report) = structured.get("result").and_then(non_empty_str) else {
        return;
    };
    let Some(blocks) = message.get_mut("content").and_then(Value::as_array_mut) else {
        return;
    };
    let mut results = blocks
        .iter_mut()
        .filter(|block| block.get("type").and_then(Value::as_str) == Some("tool_result"));
    if let (Some(result), None) = (results.next(), results.next()) {
        result["content"] = Value::String(report);
    }
}

pub(super) fn is_fork_result(structured: &Value) -> bool {
    structured.get("status").and_then(Value::as_str) == Some("forked")
}

pub(super) fn is_background(structured: &Value) -> bool {
    structured.get("background").and_then(Value::as_bool) == Some(true)
}

#[cfg(test)]
mod tests {
    use serde_json::{json, Value};

    use super::super::ClaudeSubagentState;
    use cadencr_agent_api::adapter::{
        RuntimeEvent, RuntimeSubagentPatch, RuntimeSubagentStatus, RuntimeUserContentBlock,
    };

    macro_rules! capture {
        ($name:literal) => {
            include_str!(concat!(
                env!("CARGO_MANIFEST_DIR"),
                "/tests/fixtures/",
                $name,
                ".jsonl"
            ))
        };
    }

    fn message(value: Value) -> claude_agent_sdk_rs::SdkMessage {
        claude_agent_sdk_rs::SdkMessage::from_raw(value)
    }

    async fn replay(lines: impl IntoIterator<Item = Value>) -> Vec<RuntimeEvent> {
        let mut state = ClaudeSubagentState::default();
        let mut events = Vec::new();
        for line in lines {
            events.push(state.normalize(message(line)).await);
        }
        events
    }

    fn lines(capture: &str) -> Vec<Value> {
        capture
            .lines()
            .map(|line| serde_json::from_str(line).expect("valid capture line"))
            .collect()
    }

    /// Every patch reported, oldest first, all of the same carrier.
    fn patches(events: &[RuntimeEvent], carrier: &str) -> Vec<RuntimeSubagentPatch> {
        events
            .iter()
            .flat_map(|event| event.subagent_updates())
            .map(|update| {
                assert_eq!(update.tool_use_id, carrier);
                update.patch.clone()
            })
            .collect()
    }

    fn statuses(patches: &[RuntimeSubagentPatch]) -> Vec<RuntimeSubagentStatus> {
        patches.iter().filter_map(|patch| patch.status).collect()
    }

    fn result_text(events: &[RuntimeEvent], carrier: &str) -> Value {
        events
            .iter()
            .filter_map(RuntimeEvent::user_message)
            .flat_map(|message| &message.content)
            .find_map(|block| match block {
                RuntimeUserContentBlock::ToolResult {
                    tool_use_id: Some(id),
                    content,
                    ..
                } if id == carrier => Some(content.clone()),
                _ => None,
            })
            .expect("the carrier's result")
    }

    #[tokio::test]
    async fn a_forked_skill_is_a_sub_agent_from_its_start_to_its_report() {
        let carrier = "toolu_016ypLPcgRemTi1FpNAq1nnW";
        let events = replay(lines(capture!("skill_fork"))).await;

        assert!(events[0].subagent_updates().is_empty(), "not known yet");
        let started = &events[1].subagent_updates()[0].patch;
        assert_eq!(started.status, Some(RuntimeSubagentStatus::Running));
        assert_eq!(started.agent_name.as_deref(), Some("fork-report"));

        let patches = patches(&events, carrier);
        assert_eq!(
            statuses(&patches).last(),
            Some(&RuntimeSubagentStatus::Completed)
        );
        assert!(patches
            .iter()
            .any(|patch| patch.child_session_id.as_deref() == Some("a0650574745b2e1e9")));
        let report = "alpha: 1\nbeta: 2\ngamma: 3";
        assert_eq!(
            patches.last().unwrap().result_summary.as_deref(),
            Some(report)
        );
        assert_eq!(result_text(&events, carrier), json!(report));
    }

    #[tokio::test]
    async fn a_skill_without_a_fork_stays_an_ordinary_call() {
        let events = replay(lines(capture!("skill_inline"))).await;
        assert!(events
            .iter()
            .all(|event| event.subagent_updates().is_empty()));
        assert_eq!(
            result_text(&events, "toolu_01FeWFxuz2G96e2GFFLrV5HK"),
            json!("Launching skill: plain-report")
        );
    }

    #[tokio::test]
    async fn a_failed_fork_is_failed_although_its_result_reports_success() {
        let carrier = "toolu_01WP2ed3u4Bpvta8ckThTe9V";
        let events = replay(lines(capture!("skill_fork_failed"))).await;
        let patches = patches(&events, carrier);
        assert_eq!(
            statuses(&patches).last(),
            Some(&RuntimeSubagentStatus::Failed)
        );
        assert!(patches
            .last()
            .unwrap()
            .result_summary
            .as_deref()
            .is_some_and(|text| text.starts_with("There's an issue with the selected model")));
    }

    #[tokio::test]
    async fn an_interrupted_fork_is_stopped() {
        let carrier = "toolu_01LXYWi2SHxJb8ffYVgaiF8r";
        let events = replay(lines(capture!("skill_fork_interrupted"))).await;
        assert_eq!(
            statuses(&patches(&events, carrier)).last(),
            Some(&RuntimeSubagentStatus::Stopped)
        );
    }

    fn skill_call(id: &str, parent: Option<&str>, input: Value) -> Value {
        json!({
            "type": "assistant", "uuid": "u", "session_id": "s", "parent_tool_use_id": parent,
            "message": { "id": "m", "model": "claude-opus-5-5",
                "content": [{ "type": "tool_use", "id": id, "name": "Skill", "input": input }] }
        })
    }

    fn skill_result(id: &str, structured: Value) -> Value {
        json!({
            "type": "user", "uuid": "u", "session_id": "s", "parent_tool_use_id": null,
            "message": { "role": "user", "content": [
                { "type": "tool_result", "tool_use_id": id, "content": "for the model" }] },
            "tool_use_result": structured
        })
    }

    #[tokio::test]
    async fn the_result_alone_is_enough() {
        let events = replay([
            skill_call(
                "s1",
                None,
                json!({ "skill": "audit", "args": "packages/mcp" }),
            ),
            skill_result(
                "s1",
                json!({ "success": true, "commandName": "audit", "status": "forked",
                    "agentId": "a1", "result": "Two issues" }),
            ),
        ])
        .await;
        let patches = patches(&events, "s1");
        assert_eq!(patches[0].agent_name.as_deref(), Some("audit"));
        assert_eq!(patches[0].description.as_deref(), Some("packages/mcp"));
        let end = patches.last().unwrap();
        assert_eq!(end.status, Some(RuntimeSubagentStatus::Completed));
        assert_eq!(end.child_session_id.as_deref(), Some("a1"));
        assert_eq!(end.result_summary.as_deref(), Some("Two issues"));
    }

    #[tokio::test]
    async fn a_message_of_the_fork_is_enough_and_names_the_launching_agent() {
        let child = json!({
            "type": "assistant", "uuid": "u", "session_id": "s", "parent_tool_use_id": "s1",
            "message": { "id": "m2", "model": "claude-haiku-5-5",
                "content": [{ "type": "text", "text": "Reading" }] }
        });
        let events = replay([
            skill_call("s1", Some("parent-agent"), json!({ "skill": "audit" })),
            child,
        ])
        .await;
        let update = &events[1].subagent_updates()[0];
        assert_eq!(update.tool_use_id, "s1");
        assert_eq!(update.parent_tool_use_id.as_deref(), Some("parent-agent"));
        assert_eq!(update.patch.status, Some(RuntimeSubagentStatus::Running));
    }

    #[tokio::test]
    async fn a_shell_task_of_an_ordinary_skill_does_not_promote_it() {
        let events = replay([
            skill_call("s1", None, json!({ "skill": "deploy" })),
            json!({ "type": "system", "subtype": "task_started", "uuid": "u", "session_id": "s",
                "task_id": "b1", "tool_use_id": "s1", "description": "git status",
                "task_type": "local_bash" }),
            skill_result("s1", json!({ "success": true, "commandName": "deploy" })),
        ])
        .await;
        assert!(events
            .iter()
            .all(|event| event.subagent_updates().is_empty()));
    }

    // The result is the one CLI 2.1.357 wrote in an interactive session.
    #[tokio::test]
    async fn a_background_fork_runs_until_its_notification() {
        let events = replay([
            skill_call("s1", None, json!({ "skill": "fork-bg" })),
            skill_result(
                "s1",
                json!({ "success": true, "commandName": "fork-bg", "status": "forked",
                    "background": true, "agentId": "a4bb8d41e259b63bf",
                    "result": "Running in the background as @fork-bg" }),
            ),
            json!({ "type": "system", "subtype": "task_notification", "uuid": "u",
                "session_id": "s", "task_id": "a4bb8d41e259b63bf", "tool_use_id": "s1",
                "status": "completed", "summary": "alpha: 1", "output_file": "" }),
        ])
        .await;
        let ack = events[1].subagent_updates().last().unwrap().patch.clone();
        assert_eq!(ack.status, Some(RuntimeSubagentStatus::Running));
        assert_eq!(ack.background, Some(true));
        assert_eq!(ack.result_summary, None);
        assert_eq!(result_text(&events, "s1"), json!("for the model"));

        let end = &events[2].subagent_updates()[0].patch;
        assert_eq!(end.status, Some(RuntimeSubagentStatus::Completed));
        assert_eq!(end.result_summary.as_deref(), Some("alpha: 1"));
    }
}
