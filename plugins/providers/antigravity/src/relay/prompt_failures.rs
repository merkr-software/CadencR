//! Turns that failed. `agy acp` reports a failed turn (a refused request, an
//! exhausted quota, a lost network) as one more message of the agent,
//! `"\n⚠ <reason>\n"`, then ends it with `end_turn` like a success. That last
//! message becomes the prompt's error, so the host shows a failure instead of
//! a reply.

use std::collections::HashMap;

use serde_json::{json, Value};

use super::pending_requests::INTERNAL_ERROR;

/// Go's wrapping of the reason: which internal step returned it.
const INTERNAL_STEPS: [&str; 2] = ["agent executor error: ", "generating and executing: "];

#[derive(Default)]
pub(super) struct PromptFailures {
    /// Session of each unanswered `session/prompt`, by its id's JSON text.
    prompts: HashMap<String, String>,
    /// The notice each prompting session sent last. The model may write the
    /// same words, so it is held back until the next frame tells them apart.
    held: HashMap<String, Value>,
}

impl PromptFailures {
    pub(super) fn observe_host(&mut self, message: &Value) {
        if message["method"] != "session/prompt" {
            return;
        }
        if let (Some(id), Some(session)) = (message.get("id"), session(message)) {
            self.prompts.insert(id.to_string(), session.to_owned());
        }
    }

    /// The frames to forward for `message`, in order.
    pub(super) fn observe_agent(&mut self, message: Value) -> Vec<Value> {
        if message.get("method").is_none() {
            return self.settle(message);
        }
        let Some(session) = session(&message).map(str::to_owned) else {
            return vec![message];
        };
        // Usage is no content: it says nothing about what came before it.
        if message.pointer("/params/update/sessionUpdate") == Some(&json!("usage_update")) {
            return vec![message];
        }
        if notice(&message).is_some() && self.prompts.values().any(|id| *id == session) {
            return self.held.insert(session, message).into_iter().collect();
        }
        self.held
            .remove(&session)
            .into_iter()
            .chain([message])
            .collect()
    }

    /// Notices still held when `agy` ends without answering their prompt.
    pub(super) fn take_held(&mut self) -> Vec<Value> {
        self.held.drain().map(|(_, notice)| notice).collect()
    }

    fn settle(&mut self, response: Value) -> Vec<Value> {
        let held = response
            .get("id")
            .and_then(|id| self.prompts.remove(&id.to_string()))
            .and_then(|session| self.held.remove(&session));
        let Some(held) = held else {
            return vec![response];
        };
        match notice(&held) {
            Some(reason) if response.pointer("/result/stopReason") == Some(&json!("end_turn")) => {
                vec![json!({
                    "jsonrpc": "2.0",
                    "id": response["id"],
                    "error": {"code": INTERNAL_ERROR, "message": reason},
                })]
            }
            _ => vec![held, response],
        }
    }
}

fn session(message: &Value) -> Option<&str> {
    message.pointer("/params/sessionId")?.as_str()
}

/// The reason in a message shaped like agy's failure notice.
fn notice(message: &Value) -> Option<&str> {
    let update = message.pointer("/params/update")?;
    if update["sessionUpdate"] != "agent_message_chunk" {
        return None;
    }
    let mut reason = update
        .pointer("/content/text")?
        .as_str()?
        .strip_prefix("\n⚠ ")?
        .strip_suffix('\n')?;
    for step in INTERNAL_STEPS {
        reason = reason.strip_prefix(step).unwrap_or(reason);
    }
    (!reason.trim().is_empty()).then_some(reason)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// As `agy acp` 1.6.4 sent it with its network cut.
    const NOTICE: &str = "\n⚠ agent executor error: generating and executing: request failed: \
        Post \"https://daily-cloudcode-pa.googleapis.com/v1internal\": Bad Gateway\n";

    fn prompting() -> PromptFailures {
        let mut failures = PromptFailures::default();
        failures.observe_host(&json!({
            "jsonrpc":"2.0","id":7,"method":"session/prompt","params":{"sessionId":"s"}
        }));
        failures
    }

    fn update(update: Value) -> Value {
        json!({"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"s","update":update}})
    }

    fn chunk(text: &str) -> Value {
        update(json!({"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":text}}))
    }

    fn end(stop_reason: &str) -> Value {
        json!({"jsonrpc":"2.0","id":7,"result":{"stopReason":stop_reason}})
    }

    #[test]
    fn a_turn_that_ends_on_a_notice_failed() {
        let mut failures = prompting();
        let partial = chunk("Let me look");
        assert_eq!(failures.observe_agent(partial.clone()), vec![partial]);
        assert!(failures.observe_agent(chunk(NOTICE)).is_empty());
        let usage = update(json!({"sessionUpdate":"usage_update","used":1,"size":2}));
        assert_eq!(failures.observe_agent(usage.clone()), vec![usage]);
        assert_eq!(
            failures.observe_agent(end("end_turn")),
            vec![
                json!({"jsonrpc":"2.0","id":7,"error":{"code":-32603,"message":
                "request failed: Post \"https://daily-cloudcode-pa.googleapis.com/v1internal\": \
                 Bad Gateway"}})
            ]
        );
    }

    #[test]
    fn a_notice_the_turn_continues_after_is_text() {
        let mut failures = prompting();
        assert!(failures.observe_agent(chunk(NOTICE)).is_empty());
        assert_eq!(
            failures.observe_agent(chunk("and so on")),
            vec![chunk(NOTICE), chunk("and so on")]
        );
        assert_eq!(
            failures.observe_agent(end("end_turn")),
            vec![end("end_turn")]
        );
    }

    #[test]
    fn a_stopped_turn_keeps_its_stop_reason() {
        let mut failures = prompting();
        assert!(failures.observe_agent(chunk(NOTICE)).is_empty());
        assert_eq!(
            failures.observe_agent(end("cancelled")),
            vec![chunk(NOTICE), end("cancelled")]
        );
    }

    #[test]
    fn nothing_is_held_outside_a_prompt_or_lost_when_agy_dies() {
        let mut idle = PromptFailures::default();
        assert_eq!(idle.observe_agent(chunk(NOTICE)), vec![chunk(NOTICE)]);

        let mut failures = prompting();
        assert!(failures.observe_agent(chunk(NOTICE)).is_empty());
        assert_eq!(failures.take_held(), vec![chunk(NOTICE)]);
    }

    #[test]
    fn a_warning_inside_a_reply_is_not_a_notice() {
        for text in ["⚠ careful", "\n⚠ careful", "Done.\n⚠ careful\n", "\n⚠ \n"] {
            let mut failures = prompting();
            assert_eq!(failures.observe_agent(chunk(text)), vec![chunk(text)]);
        }
    }
}
