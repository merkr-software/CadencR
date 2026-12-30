//! The message Codex suggests the user sends next. Codex has no prediction of
//! its own to ask for (`thread/prediction/request` answers "not implemented"),
//! so this does what OpenAI's app does: a `thread/sample` once the turn is
//! over, with a prompt of ours. It runs outside the thread's history.
//!
//! A suggestion lost is better than a wrong one: whatever goes wrong here is
//! logged and nothing is suggested.

use std::sync::Arc;
use std::time::Duration;

use cadencr_agent_api::adapter::{RuntimeError, RuntimeEvent, RuntimeSpawnConfig};
use cadencr_agent_api::discard::IgnoreClosed;
use codex_app_server_sdk_rs::{CodexAppServerClient, SdkError};
use serde_json::Value;
use tokio::sync::{mpsc, Mutex};

use super::event_turn_state::belongs_to_root_thread;
use super::timeouts::with_control_timeout;

const SAMPLE_TIMEOUT: Duration = Duration::from_secs(20);
/// Before asking: a queued message leaves, or a runtime nobody looks at is
/// closed, a moment after the turn. The request would be paid for nothing.
const SETTLE: Duration = Duration::from_millis(750);
const EFFORT: &str = "low";
const PROMPT: &str = r#"Predict what the user will type next in this conversation. Your prediction is shown in their empty message box: they accept it with one key, then send it.

Think of the obvious next step for someone doing this task: fix what was just found, run or test what was just written, commit what works, answer what you just asked. Suggest it even if the user did not announce it.

Write it exactly as they would type it: same language, same tone, 2 to 12 words, one line, one request, plain text. No thanks, no praise, no question about something you already explained, no new topic.

Use null only if no next step stands out: a general question answered in full, small talk, or a finished and committed task.

Do not call tools and do not continue the work. Return only JSON matching this schema: {"type":"object","properties":{"suggestion":{"type":["string","null"]}},"required":["suggestion"],"additionalProperties":false}"#;

/// Weak: a suggestion on its way must not hold a closed session's stream open.
type Events = mpsc::WeakSender<Result<RuntimeEvent, RuntimeError>>;

/// Shared by the session, which starts and stops turns, and its event loop,
/// which sees them end.
pub(super) struct PromptSuggestions {
    /// `None`: this session cannot have any.
    wanted: Option<bool>,
    state: Mutex<State>,
}

#[derive(Default)]
struct State {
    /// A prompt a suggestion can follow is about to start a turn.
    announced: bool,
    /// The turn it started. By its id: the end of the turn before may be read
    /// after the prompt was sent.
    turn: Option<String>,
    /// Grows with each thing that makes an earlier turn's suggestion stale.
    generation: u64,
    /// The sample on its way.
    running: Option<u64>,
}

/// A turn a suggestion can follow, unless something came since.
pub(super) struct EndedTurn {
    id: String,
    generation: u64,
}

impl PromptSuggestions {
    /// Sampling is OpenAI's: another model provider may refuse it, or bill it
    /// without the cache that makes it cheap. A naming run has no composer.
    pub(super) fn for_session(config: &RuntimeSpawnConfig, effective_config: &Value) -> Self {
        let provider = effective_config
            .pointer("/config/model_provider")
            .and_then(Value::as_str);
        let supported = matches!(provider, None | Some("openai")) && !config.is_auto_name();
        Self {
            wanted: supported.then_some(config.prompt_suggestions),
            state: Mutex::default(),
        }
    }

    pub(super) fn wanted(&self) -> Option<bool> {
        self.wanted
    }

    /// A prompt is about to start a turn. In plan mode the turn ends on a plan
    /// to answer, not on an empty composer.
    pub(super) async fn prompt_starts(&self, client: &CodexAppServerClient, planning: bool) {
        self.withdraw(client).await;
        self.state.lock().await.announced = !planning;
    }

    /// Whatever was to be suggested is stale. Returns once Codex dropped the
    /// sample under way, so that the request sent next never meets it.
    pub(super) async fn withdraw(&self, client: &CodexAppServerClient) {
        if self.wanted != Some(true) {
            return;
        }
        let running = {
            let mut state = self.state.lock().await;
            state.announced = false;
            state.turn = None;
            state.generation += 1;
            state.running.take()
        };
        if let Some(sample) = running {
            cancel(client, sample).await;
        }
    }

    /// Follow the root thread's turns. Read before the turn's end is told: the
    /// host may send the next prompt as soon as it hears of it.
    pub(super) async fn observe(
        &self,
        client: &CodexAppServerClient,
        method: &str,
        params: &Value,
        root_thread_id: &str,
    ) -> Option<EndedTurn> {
        if self.wanted != Some(true) || !belongs_to_root_thread(params, root_thread_id) {
            return None;
        }
        let turn = params.pointer("/turn/id").and_then(Value::as_str);
        match method {
            "turn/started" => {
                let announced = self.state.lock().await.announced;
                // A turn no prompt announced (a goal's, a compaction's) moves
                // the conversation on just the same.
                self.withdraw(client).await;
                self.state.lock().await.turn = turn.filter(|_| announced).map(ToOwned::to_owned);
                None
            }
            "turn/completed" => {
                let mut state = self.state.lock().await;
                let id = state
                    .turn
                    .take_if(|prompted| turn == Some(prompted.as_str()))?;
                (params["turn"]["status"] == "completed").then_some(EndedTurn {
                    id,
                    generation: state.generation,
                })
            }
            _ => None,
        }
    }

    /// Ask for the suggestion that follows `turn` and send it to `events`.
    pub(super) async fn suggest(
        self: Arc<Self>,
        client: CodexAppServerClient,
        thread_id: String,
        turn: EndedTurn,
        events: Events,
    ) {
        tokio::time::sleep(SETTLE).await;
        let text = match self.sample(&client, &thread_id, turn).await {
            Ok(text) => text,
            Err(error) => return log_failure(&error),
        };
        let suggestion = text.as_deref().and_then(suggestion);
        if let (Some(text), Some(events)) = (suggestion, events.upgrade()) {
            let event = RuntimeEvent::prompt_suggested(Some(thread_id), text);
            events.send(Ok(event)).await.ignore_closed();
        }
    }

    /// The model's answer, `None` once the conversation moved past `turn`.
    async fn sample(
        &self,
        client: &CodexAppServerClient,
        thread_id: &str,
        turn: EndedTurn,
    ) -> Result<Option<String>, SdkError> {
        let sample = {
            let mut state = self.state.lock().await;
            if state.generation != turn.generation {
                return Ok(None);
            }
            // Under the lock: a prompt sent now finds the sample to cancel.
            let sent = client.thread_sample(thread_id, &turn.id, PROMPT, EFFORT);
            let sample = sent.await?;
            state.running = Some(sample.id());
            sample
        };
        let id = sample.id();
        let answer = sample.text(SAMPLE_TIMEOUT).await;
        if matches!(answer, Err(SdkError::Timeout(_))) {
            cancel(client, id).await;
        }
        let mut state = self.state.lock().await;
        if state.running.take_if(|running| *running == id).is_none() {
            return Ok(None);
        }
        answer
    }
}

async fn cancel(client: &CodexAppServerClient, sample: u64) {
    let canceled = client.thread_sample_cancel(sample);
    if let Err(error) = with_control_timeout("Codex thread/sample/cancel", canceled).await {
        tracing::debug!(%error, "Codex suggestion not canceled");
    }
}

fn log_failure(error: &SdkError) {
    if error.is_unknown_method("thread/sample") {
        tracing::debug!(%error, "This Codex is too old to suggest a next message");
    } else {
        tracing::warn!(%error, "Codex suggested no next message");
    }
}

/// The suggestion in the model's answer, which may wrap the JSON in a fence.
fn suggestion(answer: &str) -> Option<String> {
    let json = answer.get(answer.find('{')?..=answer.rfind('}')?)?;
    let answer = match serde_json::from_str::<Value>(json) {
        Ok(answer) => answer,
        Err(error) => {
            tracing::debug!(%error, "Codex suggestion is not the JSON asked for");
            return None;
        }
    };
    let text = answer["suggestion"].as_str()?.trim();
    (!text.is_empty()).then(|| text.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use cadencr_agent_api::adapter::RuntimePurpose;
    use serde_json::json;

    #[test]
    fn reads_the_suggestion_and_nothing_else() {
        for (answer, expected) in [
            (r#"{"suggestion":" run the tests "}"#, Some("run the tests")),
            ("```json\n{\"suggestion\":\"commit\"}\n```", Some("commit")),
            (r#"{"suggestion":null}"#, None),
            (r#"{"suggestion":"  "}"#, None),
            (r#"{"other":"x"}"#, None),
            ("run the tests", None),
            ("} {", None),
            ("{oops}", None),
            ("", None),
        ] {
            assert_eq!(suggestion(answer).as_deref(), expected, "{answer}");
        }
    }

    #[test]
    fn only_a_conversation_on_openai_can_have_suggestions() {
        let wanted = |provider: Value, prompt_suggestions, purpose| {
            let config = RuntimeSpawnConfig {
                prompt_suggestions,
                purpose,
                ..RuntimeSpawnConfig::default()
            };
            let effective = json!({ "config": { "model_provider": provider } });
            PromptSuggestions::for_session(&config, &effective).wanted()
        };

        assert_eq!(wanted(Value::Null, true, None), Some(true));
        assert_eq!(wanted(json!("openai"), false, None), Some(false));
        assert_eq!(wanted(json!("amazon-bedrock"), true, None), None);
        let naming = Some(RuntimePurpose::AutoName);
        assert_eq!(wanted(Value::Null, true, naming), None);
    }
}
