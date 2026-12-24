//! A `session/prompt` the agent went quiet on: shown as a degraded stream
//! (see [`StallWatch`]) once no `session/update` arrived for the threshold,
//! except while one of its tool calls runs or a permission request waits on
//! the user. A provider that knows why its agent is quiet (`provider_retries`)
//! has its reason shown instead. Display only; the prompt keeps waiting for its
//! response.

use std::collections::HashSet;

use serde_json::Value;
use tokio::sync::watch;
use tokio::time::{Instant, Interval};

use crate::domain::agents::adapter::{
    stall_check_interval, RuntimeEvent, StallWatch, STALL_THRESHOLD,
};

/// Why the agent is waiting to call its model again; `None` once it is not.
pub(crate) type ProviderRetries = watch::Receiver<Option<String>>;

/// The event loop's side of the watch: when to look again.
pub(super) struct PromptStallLoop {
    pub(super) stall: PromptStall,
    prompts: watch::Receiver<usize>,
    retries: Option<ProviderRetries>,
    tick: Interval,
}

impl PromptStallLoop {
    pub(super) fn new(prompts: watch::Receiver<usize>, retries: Option<ProviderRetries>) -> Self {
        Self {
            stall: PromptStall::new(),
            prompts,
            retries,
            tick: stall_check_interval(),
        }
    }

    /// Apply the outstanding-prompt count, however often it changed while
    /// the loop was busy (a turn often settles while it waits on a barrier).
    pub(super) fn sync(&mut self) -> Option<RuntimeEvent> {
        let outstanding = *self.prompts.borrow_and_update();
        self.stall.prompts(outstanding)
    }

    /// Resolves when the count or the provider's retry changes, or at the next
    /// check while a prompt is outstanding: an idle runtime never wakes.
    pub(super) async fn wake(
        &mut self,
        waiting_on_user: impl FnOnce() -> bool,
    ) -> Option<RuntimeEvent> {
        let prompting = self.stall.is_prompting();
        tokio::select! {
            // A count change first: a check must not measure a settled turn.
            biased;
            Ok(()) = self.prompts.changed() => self.sync(),
            Some(retry) = next_retry(&mut self.retries) => self.stall.retrying(retry),
            _ = self.tick.tick(), if prompting => {
                let retry = self.retries.as_ref().and_then(|retry| retry.borrow().clone());
                match retry {
                    Some(reason) => self.stall.still_retrying(reason),
                    None => self.stall.check(waiting_on_user()),
                }
            }
            else => std::future::pending().await,
        }
    }
}

async fn next_retry(retries: &mut Option<ProviderRetries>) -> Option<Option<String>> {
    let retries = retries.as_mut()?;
    retries.changed().await.ok()?;
    Some(retries.borrow_and_update().clone())
}

pub(super) struct PromptStall {
    watch: StallWatch,
    /// `session/prompt` requests awaiting their response.
    outstanding: usize,
    /// Tool calls the agent reported during a prompt and has not finished.
    open_tools: HashSet<String>,
}

impl PromptStall {
    pub(super) fn new() -> Self {
        Self {
            watch: StallWatch::new(STALL_THRESHOLD),
            outstanding: 0,
            open_tools: HashSet::new(),
        }
    }

    /// Whether a prompt awaits its response, so the agent owes output.
    pub(super) fn is_prompting(&self) -> bool {
        self.outstanding > 0
    }

    /// The agent sent something (`update`, when it was a `session/update`).
    /// Tool calls are tracked only during a prompt: the history replayed by
    /// `session/load` reports calls a killed agent never finished.
    pub(super) fn activity(&mut self, update: Option<&Value>) -> Option<RuntimeEvent> {
        if let Some(update) = update.filter(|_| self.is_prompting()) {
            self.track_tool(&update["update"]);
        }
        self.watch.activity(Instant::now())
    }

    /// The count of outstanding prompts, read whenever the loop is free (it
    /// may have changed more than once meanwhile). A change restarts the
    /// clock; a turn that starts or settles leaves no tool call open.
    pub(super) fn prompts(&mut self, outstanding: usize) -> Option<RuntimeEvent> {
        if outstanding == self.outstanding {
            return None;
        }
        if outstanding == 0 || self.outstanding == 0 {
            self.open_tools.clear();
        }
        self.outstanding = outstanding;
        self.watch.activity(Instant::now())
    }

    /// The provider waits to retry, or no longer does. A retry outside a prompt
    /// (a background sub-agent's) holds nothing the user waits for.
    pub(super) fn retrying(&mut self, reason: Option<String>) -> Option<RuntimeEvent> {
        match reason {
            Some(reason) => self.is_prompting().then(|| self.watch.explain(reason)),
            None => self.watch.activity(Instant::now()),
        }
    }

    /// A periodic check while the provider waits to retry.
    fn still_retrying(&mut self, reason: String) -> Option<RuntimeEvent> {
        self.watch.explain_again(Instant::now(), reason)
    }

    /// A periodic check while a prompt awaits its response.
    pub(super) fn check(&mut self, waiting_on_user: bool) -> Option<RuntimeEvent> {
        let owes_output = !waiting_on_user && self.open_tools.is_empty();
        self.watch.check(Instant::now(), owes_output)
    }

    fn track_tool(&mut self, update: &Value) {
        let kind = update["sessionUpdate"].as_str();
        if !matches!(kind, Some("tool_call" | "tool_call_update")) {
            return;
        }
        let Some(id) = update["toolCallId"].as_str() else {
            return;
        };
        match update["status"].as_str() {
            Some("completed" | "failed") => {
                self.open_tools.remove(id);
            }
            // An update without a status leaves the call as it was.
            None if kind == Some("tool_call_update") => {}
            _ => {
                self.open_tools.insert(id.to_string());
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::domain::agents::adapter::RuntimeStreamStatus;

    fn update(kind: &str, status: Option<&str>) -> Value {
        let mut update = json!({ "sessionUpdate": kind, "toolCallId": "t1" });
        if let Some(status) = status {
            update["status"] = json!(status);
        }
        json!({ "sessionId": "s", "update": update })
    }

    #[test]
    fn a_tool_call_is_open_until_it_completes_or_fails() {
        let mut stall = PromptStall::new();
        stall.activity(Some(&update("tool_call", None)));
        assert!(stall.open_tools.is_empty(), "no prompt: a replayed call");
        stall.prompts(1);
        stall.activity(Some(&update("tool_call", None)));
        assert_eq!(stall.open_tools.len(), 1);
        stall.activity(Some(&update("tool_call_update", None)));
        assert_eq!(stall.open_tools.len(), 1);
        stall.activity(Some(&update("tool_call_update", Some("failed"))));
        assert!(stall.open_tools.is_empty());
        stall.activity(Some(&update("tool_call", Some("in_progress"))));
        stall.prompts(0);
        assert!(
            stall.open_tools.is_empty(),
            "a settled turn closes its calls"
        );
        assert!(!stall.is_prompting());
    }

    #[tokio::test(start_paused = true)]
    async fn a_quiet_prompt_degrades_unless_a_tool_or_the_user_holds_it() {
        let mut stall = PromptStall::new();
        stall.prompts(1);
        stall.activity(Some(&update("tool_call", Some("in_progress"))));
        tokio::time::advance(STALL_THRESHOLD * 3).await;
        assert!(stall.check(false).is_none(), "a tool runs");
        stall.activity(Some(&update("tool_call_update", Some("completed"))));
        tokio::time::advance(STALL_THRESHOLD).await;
        assert!(stall.check(true).is_none(), "waiting on the user");
        tokio::time::advance(STALL_THRESHOLD).await;
        assert!(stall.check(false).is_some());
        assert!(stall.activity(None).is_some(), "the next event recovers");
    }

    #[tokio::test(start_paused = true)]
    async fn a_prompt_sent_after_a_long_idle_starts_a_fresh_clock() {
        let mut stall = PromptStall::new();
        tokio::time::advance(STALL_THRESHOLD * 4).await;
        assert!(stall.prompts(1).is_none());
        assert!(stall.prompts(1).is_none(), "an unchanged count is no event");
        assert!(stall.check(false).is_none(), "measured from the prompt");
    }

    fn degraded(event: Option<RuntimeEvent>) -> Option<String> {
        match event?.stream_status()? {
            RuntimeStreamStatus::Degraded { reason } => Some(reason.clone()),
            RuntimeStreamStatus::Recovered => None,
        }
    }

    #[tokio::test(start_paused = true)]
    async fn a_provider_s_reason_holds_until_it_stops_retrying() {
        let limited = "OpenCode is retrying: Rate limit reached (attempt 1)";
        let (retries, watched) = watch::channel(None);
        let (prompts, outstanding) = watch::channel(0);
        let mut stall = PromptStallLoop::new(outstanding, Some(watched));
        // The clock is paused: it jumps to the next check whenever all is quiet.
        let next = async |stall: &mut PromptStallLoop| loop {
            if let Some(event) = stall.wake(|| false).await {
                return degraded(Some(event));
            }
        };

        // Known before the prompt went out, so nothing was shown then.
        retries.send_replace(Some(limited.to_string()));
        assert!(stall.wake(|| false).await.is_none());
        prompts.send_replace(1);
        assert_eq!(next(&mut stall).await.as_deref(), Some(limited));

        // The user picks another model: an event, but no output.
        let setting = update("config_option_update", None);
        assert!(stall.stall.activity(Some(&setting)).is_some());
        assert_eq!(next(&mut stall).await.as_deref(), Some(limited));

        // The provider asked to wait for an hour: the generic reason stays out.
        let hour = STALL_THRESHOLD * 40;
        assert!(tokio::time::timeout(hour, next(&mut stall)).await.is_err());

        retries.send_replace(None);
        assert_eq!(next(&mut stall).await, None, "recovered");
        let generic = next(&mut stall).await.unwrap();
        assert!(generic.starts_with("No response"), "{generic}");
    }
}
