//! Whether the app-server is still there, and still talking.
//!
//! A killed app-server closes its stdout before its exit is reaped, so the
//! event stream usually breaks (`TransportError`) just before the exit is
//! reported. [`stream_broke`] waits briefly for that exit, so a dead process
//! ends the turn as a process end (resumed like any agent that died
//! mid-turn), while a backlog overflow or a protocol fault with the process
//! still alive stays an error.
//!
//! [`TurnStall`] shows a quiet root turn as degraded (see
//! [`StallWatch`]), except while a tool runs or a request waits on the user.

use std::collections::HashSet;

use codex_app_server_sdk_rs::{AppServerEvent, AppServerEventReceiver, CodexAppServerClient};
use serde_json::Value;
use tokio::time::Instant;

use crate::domain::agents::adapter::{
    RuntimeError, RuntimeEvent, StallWatch, PROCESS_EXIT_GRACE, STALL_THRESHOLD,
};

use super::super::app_server_failure;
use super::super::event_items::item_type;
use super::super::event_turn_state::belongs_to_root_thread;
use super::super::runtime_error::app_server_exited;

/// The event stream broke with `message`: a process end when the app-server
/// exited meanwhile, the stream's own error otherwise.
pub(super) async fn stream_broke(
    source: &mut AppServerEventReceiver,
    client: &CodexAppServerClient,
    secrets: &[String],
    message: String,
) -> RuntimeError {
    let exited = tokio::time::timeout(PROCESS_EXIT_GRACE, async {
        while let Some(event) = source.recv().await {
            if let AppServerEvent::ProcessExited { status, signal } = event {
                return Some((status, signal));
            }
        }
        None
    })
    .await;
    match exited {
        Ok(Some((status, signal))) => process_ended(client, secrets, status, signal),
        Ok(None) | Err(_) => RuntimeError::new(message),
    }
}

/// The app-server exited on its own: how, with the end of its stderr.
pub(super) fn process_ended(
    client: &CodexAppServerClient,
    secrets: &[String],
    status: Option<i32>,
    signal: Option<i32>,
) -> RuntimeError {
    match app_server_failure::exit_reason(client, secrets) {
        Some(reason) => RuntimeError::process_ended(reason),
        None => app_server_exited(status, signal),
    }
}

pub(super) struct TurnStall {
    watch: StallWatch,
    root_thread: String,
    /// Between the root thread's `turn/started` and its `turn/completed`.
    root_turn: bool,
    /// Items of any thread that run outside the model (commands, MCP and
    /// sub-agent calls, compaction): silence while one runs is expected.
    open_tools: HashSet<(String, String)>,
}

impl TurnStall {
    pub(super) fn new(root_thread: &str) -> Self {
        Self {
            watch: StallWatch::new(STALL_THRESHOLD),
            root_thread: root_thread.to_string(),
            root_turn: false,
            open_tools: HashSet::new(),
        }
    }

    /// Whether a root turn runs, so the agent owes output: an idle runtime
    /// is never checked.
    pub(super) fn is_armed(&self) -> bool {
        self.root_turn
    }

    /// Something arrived from the app-server.
    pub(super) fn activity(&mut self) -> Option<RuntimeEvent> {
        self.watch.activity(Instant::now())
    }

    /// Track the turns and tool items a notification starts or ends.
    pub(super) fn observe(&mut self, method: &str, params: &Value) {
        // A frame without a thread id is the root's.
        let thread = params["threadId"].as_str().unwrap_or(&self.root_thread);
        let root = belongs_to_root_thread(params, &self.root_thread);
        match method {
            "turn/started" if root => self.root_turn = true,
            // A thread's turn ended: its items are closed whatever was
            // reported (an interrupted child sends no `item/completed`).
            "turn/completed" => {
                self.open_tools.retain(|(owner, _)| owner != thread);
                self.root_turn &= !root;
            }
            _ => {}
        }
        let (Some(id), Some(kind)) = (params["item"]["id"].as_str(), item_type(params)) else {
            return;
        };
        if is_model_output(kind) {
            return;
        }
        let key = (thread.to_string(), id.to_string());
        match method {
            "item/started" => {
                self.open_tools.insert(key);
            }
            "item/completed" => {
                self.open_tools.remove(&key);
            }
            _ => {}
        }
    }

    /// A periodic check while a root turn runs; `waiting_on_user` when a
    /// request (an approval, a question) is pending.
    pub(super) fn check(&mut self, waiting_on_user: bool) -> Option<RuntimeEvent> {
        let owes_output = self.root_turn && !waiting_on_user && self.open_tools.is_empty();
        self.watch.check(Instant::now(), owes_output)
    }
}

/// Items the model itself streams: their silence is the model's.
fn is_model_output(kind: &str) -> bool {
    matches!(kind, "reasoning" | "agentMessage" | "userMessage" | "plan")
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn turn(stall: &mut TurnStall, method: &str, thread: &str) {
        stall.observe(
            method,
            &json!({ "threadId": thread, "turn": { "id": "t" } }),
        );
    }

    fn item(stall: &mut TurnStall, method: &str, thread: &str, kind: &str) {
        let params = json!({ "threadId": thread, "item": { "id": "i1", "type": kind } });
        stall.observe(method, &params);
    }

    #[test]
    fn a_running_tool_suspends_the_watch_but_model_items_do_not() {
        let mut stall = TurnStall::new("root");
        item(&mut stall, "item/started", "root", "reasoning");
        assert!(stall.open_tools.is_empty());
        item(&mut stall, "item/started", "root", "commandExecution");
        assert_eq!(stall.open_tools.len(), 1);
        item(&mut stall, "item/completed", "root", "commandExecution");
        assert!(stall.open_tools.is_empty());
    }

    #[test]
    fn a_turn_end_closes_that_threads_tools_and_only_the_root_disarms() {
        let mut stall = TurnStall::new("root");
        turn(&mut stall, "turn/started", "root");
        item(&mut stall, "item/started", "root", "mcpToolCall");
        item(&mut stall, "item/started", "child", "commandExecution");
        turn(&mut stall, "turn/completed", "child");
        assert_eq!(
            stall.open_tools.iter().collect::<Vec<_>>(),
            [&("root".to_string(), "i1".to_string())]
        );
        assert!(stall.is_armed(), "a child's turn end leaves the root's");
        turn(&mut stall, "turn/completed", "root");
        assert!(stall.open_tools.is_empty());
        assert!(!stall.is_armed());
        stall.observe("turn/started", &json!({ "turn": { "id": "t" } }));
        assert!(
            stall.is_armed(),
            "a frame without a thread id is the root's"
        );
        stall.observe("turn/completed", &json!({ "turn": { "id": "t" } }));
        assert!(!stall.is_armed());
    }

    #[tokio::test(start_paused = true)]
    async fn a_quiet_turn_degrades_unless_it_waits_on_a_tool_or_the_user() {
        let mut stall = TurnStall::new("root");
        tokio::time::advance(STALL_THRESHOLD * 2).await;
        assert!(stall.check(false).is_none(), "no turn");
        turn(&mut stall, "turn/started", "root");
        stall.activity();
        tokio::time::advance(STALL_THRESHOLD).await;
        assert!(stall.check(true).is_none(), "waiting on the user");
        tokio::time::advance(STALL_THRESHOLD).await;
        assert!(stall.check(false).is_some());
        assert!(stall.activity().is_some(), "the next event recovers");
    }
}
