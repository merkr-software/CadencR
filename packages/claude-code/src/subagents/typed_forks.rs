//! Forked skills the user types themselves (`/my-skill`).
//!
//! The CLI runs such a fork without any tool call, so nothing in its stream
//! can carry the sub-agent. What it does send (CLI 2.1.358):
//!
//! - `task_started`, at once, with no `tool_use_id`: `{task_id, description:
//!   "/my-skill", subagent_type, task_type: "local_agent"}`. The agents the
//!   model launches always name their call there;
//! - nothing of what the fork does until it ends. Then, in one go, its
//!   `task_notification`, followed by its messages, whose
//!   `parent_tool_use_id` is `forked-command-my-skill`: the same for every
//!   run of the skill, so it cannot tell two of them apart;
//! - its answer as a message of the main conversation, or `[Request
//!   interrupted by user]`, and the turn's `result`.
//!
//! The missing call is added here, under an id of the run's own, with the
//! result that ends it. From there on the run is a skill the model called (see
//! [`super::skills`]). Its result is empty: the answer is in the conversation.

use claude_agent_sdk_rs::messages::{TaskLifecycleEvent, TaskLifecycleKind};
use claude_agent_sdk_rs::SdkMessage;
use serde_json::{json, Value};

use super::skills::SKILL_TOOL_NAME;
use super::task_events::TaskEvent;
use super::ClaudeSubagentState;
use crate::goal::SYNTHETIC_MODEL;
use crate::prompt_receipts::ClaudePromptReceipts;
use cadencr_agent_api::adapter::{RuntimeEvent, RuntimeTurnStartedSource};

const CHILD_PARENT_PREFIX: &str = "forked-command-";

/// The typed fork the turn is running: a turn runs one command at a time.
#[derive(Debug)]
pub(super) struct TypedFork {
    task_id: String,
    skill: String,
    call_id: String,
    /// The task queue reported its end; its messages may still follow.
    ended: bool,
}

impl ClaudeSubagentState {
    /// Tie `msg` to the typed fork it belongs to, and return what the CLI left
    /// out before it: the call that starts the fork, after the receipt of the
    /// prompt that typed it and the start of its turn, or the fork's result.
    pub(in super::super) async fn typed_fork_events_before(
        &mut self,
        msg: &mut SdkMessage,
        prompt_receipts: &ClaudePromptReceipts,
    ) -> Vec<RuntimeEvent> {
        let Some(missing) = self.missing_message_before(msg) else {
            return Vec::new();
        };
        let receipt = self
            .typed_fork
            .as_ref()
            .and_then(|fork| prompt_receipts.acknowledge_command(&fork.skill));
        let turn_start = self.typed_fork.as_ref().map(|_| {
            let session_id = msg.session_id().map(ToOwned::to_owned);
            let source = RuntimeTurnStartedSource::ProviderActivity;
            RuntimeEvent::turn_started_signal(session_id, source, None)
        });
        let missing = self.normalize(SdkMessage::from_raw(missing)).await;
        (receipt.into_iter().chain(turn_start))
            .chain([missing])
            .collect()
    }

    fn missing_message_before(&mut self, msg: &mut SdkMessage) -> Option<Value> {
        if let SdkMessage::TaskLifecycle(event) = msg {
            if let Some(fork) = TypedFork::started_by(event) {
                let call = fork.call(event.session_id());
                let mut raw = event.raw().clone();
                raw["tool_use_id"] = json!(fork.call_id);
                *msg = SdkMessage::from_raw(raw);
                self.typed_fork = Some(fork);
                return Some(call);
            }
            let fork = self.typed_fork.as_mut()?;
            fork.ended |= event.kind() == TaskLifecycleKind::Notification
                && event.task_id() == Some(fork.task_id.as_str());
            return None;
        }
        let fork = self.typed_fork.as_ref()?;
        match msg {
            SdkMessage::Assistant {
                parent_tool_use_id: Some(parent),
                ..
            }
            | SdkMessage::User {
                parent_tool_use_id: Some(parent),
                ..
            } => {
                if parent.starts_with(CHILD_PARENT_PREFIX) {
                    parent.clone_from(&fork.call_id);
                }
                None
            }
            // One whose end was never reported gets no result: the turn's end
            // settles it, as it does any sub-agent cut short.
            SdkMessage::Assistant { .. } | SdkMessage::User { .. } if !fork.ended => None,
            SdkMessage::Assistant { .. } | SdkMessage::User { .. } | SdkMessage::Result { .. } => {
                let session_id = msg.session_id();
                self.typed_fork
                    .take()
                    .filter(|fork| fork.ended)
                    .map(|fork| fork.result(session_id))
            }
            _ => None,
        }
    }
}

impl TypedFork {
    fn started_by(event: &TaskLifecycleEvent) -> Option<Self> {
        if event.kind() != TaskLifecycleKind::Started {
            return None;
        }
        let TaskEvent::Started {
            task_id,
            tool_use_id: None,
            agent_type: Some(_),
            description: Some(description),
            ..
        } = TaskEvent::parse(event)?
        else {
            return None;
        };
        let skill = description.strip_prefix('/')?;
        if skill.is_empty() || skill.contains(|c: char| c == '/' || c.is_whitespace()) {
            return None;
        }
        Some(Self {
            call_id: format!("typed-skill-{task_id}"),
            skill: skill.to_string(),
            task_id,
            ended: false,
        })
    }

    fn call(&self, session_id: Option<&str>) -> Value {
        json!({
            "type": "assistant",
            "uuid": self.call_id,
            "session_id": session_id.unwrap_or_default(),
            "parent_tool_use_id": null,
            "message": {
                "id": self.call_id,
                "role": "assistant",
                "model": SYNTHETIC_MODEL,
                "content": [{
                    "type": "tool_use",
                    "id": self.call_id,
                    "name": SKILL_TOOL_NAME,
                    "input": { "skill": self.skill },
                }],
            },
        })
    }

    fn result(&self, session_id: Option<&str>) -> Value {
        json!({
            "type": "user",
            "session_id": session_id.unwrap_or_default(),
            "parent_tool_use_id": null,
            "message": {
                "role": "user",
                "content": [{
                    "type": "tool_result",
                    "tool_use_id": self.call_id,
                    "content": "",
                }],
            },
            "tool_use_result": {
                "status": "forked",
                "commandName": self.skill,
                "agentId": self.task_id,
            },
        })
    }
}

#[cfg(test)]
mod tests {
    use claude_agent_sdk_rs::SdkMessage;
    use serde_json::{json, Value};

    use super::super::super::prompt_receipts::ClaudePromptReceipts;
    use super::super::test_support::{capture, patches, replay, statuses};
    use super::super::ClaudeSubagentState;
    use cadencr_agent_api::adapter::{
        RuntimeContentBlock, RuntimeEvent, RuntimeSubagentStatus, RuntimeTurnStartedSource,
        RuntimeUserContentBlock,
    };

    fn skill_calls(events: &[RuntimeEvent]) -> Vec<(String, Value)> {
        events
            .iter()
            .filter_map(RuntimeEvent::assistant_message)
            .flat_map(|message| &message.content)
            .filter_map(|block| match block {
                RuntimeContentBlock::ToolUse { id, name, input } if name == "Skill" => {
                    Some((id.clone(), input.clone()))
                }
                _ => None,
            })
            .collect()
    }

    /// Position and content of the results of `carrier`.
    fn results(events: &[RuntimeEvent], carrier: &str) -> Vec<(usize, Value)> {
        events
            .iter()
            .enumerate()
            .filter_map(|(at, event)| Some((at, event.user_message()?)))
            .flat_map(|(at, message)| message.content.iter().map(move |block| (at, block)))
            .filter_map(|(at, block)| match block {
                RuntimeUserContentBlock::ToolResult {
                    tool_use_id: Some(id),
                    content,
                    ..
                } if id == carrier => Some((at, content.clone())),
                _ => None,
            })
            .collect()
    }

    fn children(events: &[RuntimeEvent], carrier: &str) -> usize {
        events
            .iter()
            .filter(|event| event.parent_tool_use_id() == Some(carrier))
            .count()
    }

    fn orphans(events: &[RuntimeEvent]) -> usize {
        events
            .iter()
            .filter_map(RuntimeEvent::parent_tool_use_id)
            .filter(|parent| parent.starts_with("forked-command-"))
            .count()
    }

    #[tokio::test]
    async fn a_typed_fork_is_a_sub_agent_from_its_start_to_its_end() {
        let carrier = "typed-skill-a596da29f2c302464";
        let events = replay(capture!("typed_skill_fork")).await;

        assert_eq!(
            events[0].turn_started_source(),
            Some(RuntimeTurnStartedSource::ProviderActivity)
        );
        assert_eq!(
            skill_calls(&events[1..2]),
            [(carrier.to_string(), json!({ "skill": "fork-report" }))]
        );
        let started = &events[2].subagent_updates()[0].patch;
        assert_eq!(started.status, Some(RuntimeSubagentStatus::Running));
        assert_eq!(started.agent_name.as_deref(), Some("fork-report"));
        assert_eq!(
            statuses(&patches(&events, carrier)).last(),
            Some(&RuntimeSubagentStatus::Completed)
        );
        assert_eq!((children(&events, carrier), orphans(&events)), (7, 0));
    }

    #[tokio::test]
    async fn its_answer_stays_in_the_conversation_only() {
        let carrier = "typed-skill-a596da29f2c302464";
        let events = replay(capture!("typed_skill_fork")).await;

        let answer = events.len() - 2;
        assert_eq!(results(&events, carrier), [(answer - 1, json!(""))]);
        assert_eq!(events[answer].parent_tool_use_id(), None);
        assert!(matches!(
            events[answer].assistant_message().unwrap().content.as_slice(),
            [RuntimeContentBlock::Text { text }] if text == "alpha: 1\nbeta: 2\ngamma: 3"
        ));
        assert!(patches(&events, carrier)
            .iter()
            .all(|patch| patch.result_summary.is_none()));
    }

    #[tokio::test]
    async fn a_typed_fork_that_fails_is_failed() {
        let carrier = "typed-skill-a14e8a68eeaa83aeb";
        let events = replay(capture!("typed_skill_fork_failed")).await;
        let end = patches(&events, carrier)
            .into_iter()
            .rfind(|patch| patch.status.is_some())
            .unwrap();
        assert_eq!(end.status, Some(RuntimeSubagentStatus::Failed));
        assert_eq!(end.status_reason, None, "the CLI gave none");
        assert_eq!(results(&events, carrier).len(), 1);
    }

    #[tokio::test]
    async fn a_typed_fork_the_user_stops_is_stopped() {
        let carrier = "typed-skill-a2e285dc7ff00597c";
        let events = replay(capture!("typed_skill_fork_interrupted")).await;
        assert_eq!(
            statuses(&patches(&events, carrier)).last(),
            Some(&RuntimeSubagentStatus::Stopped)
        );
        assert_eq!(results(&events, carrier).len(), 1);
        assert_eq!((children(&events, carrier), orphans(&events)), (3, 0));
    }

    #[tokio::test]
    async fn two_runs_of_a_skill_are_two_sub_agents() {
        let first = capture!("typed_skill_fork");
        let second = first.iter().map(|line| {
            let line = line.to_string().replace("a596da29f2c302464", "b2");
            serde_json::from_str(&line).unwrap()
        });
        let events = replay(first.iter().cloned().chain(second)).await;
        let (first, second) = events.split_at(events.len() / 2);
        for (events, carrier) in [
            (first, "typed-skill-a596da29f2c302464"),
            (second, "typed-skill-b2"),
        ] {
            assert_eq!(children(events, carrier), 7);
            assert_eq!(results(events, carrier).len(), 1);
            assert_eq!(
                statuses(&patches(events, carrier)).last(),
                Some(&RuntimeSubagentStatus::Completed)
            );
        }
    }

    #[tokio::test]
    async fn its_start_acknowledges_the_prompt_that_typed_it() {
        let receipts = ClaudePromptReceipts::default();
        for (id, prompt) in [
            ("other", "/fork-reports"),
            ("typed", "/fork-report on fruit"),
            ("queued", "/fork-report again"),
        ] {
            receipts.enqueue(id.to_string(), &json!(prompt));
        }
        let mut state = ClaudeSubagentState::default();
        let mut start = SdkMessage::from_raw(capture!("typed_skill_fork").remove(0));
        let events = state.typed_fork_events_before(&mut start, &receipts).await;
        assert_eq!(events.len(), 3);
        assert_eq!(events[0].prompt_received_client_message_id(), Some("typed"));
        assert!(receipts.waiting_wire_uuid("other").is_some());
        assert!(receipts.waiting_wire_uuid("queued").is_some());
    }

    #[tokio::test]
    async fn a_typed_skill_that_does_not_fork_stays_as_it_is() {
        let lines = capture!("typed_skill_inline");
        let events = replay(lines.clone()).await;
        assert_eq!(events.len(), lines.len());
        assert!(events
            .iter()
            .all(|event| event.subagent_updates().is_empty()));
    }

    #[tokio::test]
    async fn no_other_task_becomes_a_skill() {
        let task = |extra: Value| {
            let mut task = json!({ "type": "system", "subtype": "task_started", "uuid": "u",
                "session_id": "s", "task_id": "t1", "description": "/audit",
                "subagent_type": "general-purpose", "task_type": "local_agent" });
            task.as_object_mut()
                .unwrap()
                .extend(extra.as_object().unwrap().clone());
            task
        };
        for other in [
            json!({ "tool_use_id": "toolu_1" }),
            json!({ "subagent_type": null, "task_type": "local_bash" }),
            json!({ "description": "Audit the code" }),
            json!({ "description": "/usr/bin/true" }),
            json!({ "description": "/audit every package" }),
            json!({ "description": "/" }),
        ] {
            let events = replay([task(other.clone())]).await;
            assert_eq!(events.len(), 1, "{other}");
        }
        assert_eq!(replay([task(json!({}))]).await.len(), 3);
    }

    #[tokio::test]
    async fn a_fork_whose_end_is_not_reported_is_left_to_the_end_of_the_turn() {
        let lines = capture!("typed_skill_fork")
            .into_iter()
            .filter(|line| line["subtype"] != "task_notification")
            .collect::<Vec<_>>();
        let events = replay(lines).await;
        let carrier = "typed-skill-a596da29f2c302464";
        assert!(results(&events, carrier).is_empty());
        assert_eq!(
            statuses(&patches(&events, carrier)).last(),
            Some(&RuntimeSubagentStatus::Running)
        );
    }
}
