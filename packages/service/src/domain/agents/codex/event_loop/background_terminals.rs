//! Commands a Codex thread keeps running past its turn.
//!
//! Codex leaves a command still running when its turn ends (a dev server, a
//! `sleep` the agent did not wait for) as a background terminal of the
//! thread: `turn/completed` arrives while the command item is `inProgress`,
//! and the item completes, with its exit code, whenever the command exits.
//! `thread/backgroundTerminals/list` names the terminals a thread still runs.
//! The event loop reports their count to the runtime hold
//! ([`RuntimeEvent::background_work_signal`]) so a runtime nobody views is not
//! retired under them, and releases it once they all exited.

use std::collections::{HashMap, HashSet};
use std::time::Duration;

use serde_json::Value;
use tokio::time::Instant;

use super::super::event_items::item_type;
use super::{EventLoop, NotificationState};
use crate::domain::agents::adapter::RuntimeEvent;

/// How often the terminals are listed again while some run: a safety net for
/// a terminal whose exit no notification reports.
const REFRESH_INTERVAL: Duration = Duration::from_secs(30);

#[derive(Debug, Default)]
pub(super) struct BackgroundTerminals {
    /// Command item ids of each thread's background terminals.
    by_thread: HashMap<String, HashSet<String>>,
    /// The count last reported to the runtime hold.
    reported: usize,
    next_refresh: Option<Instant>,
}

impl BackgroundTerminals {
    /// When the terminals should be listed again, while some run.
    pub(super) fn next_refresh(&self) -> Option<Instant> {
        self.next_refresh
    }

    /// A command item that completed with an exit code (or a final status)
    /// no longer runs. One completed while still `inProgress` is a command
    /// Codex keeps running.
    pub(super) fn observe_completion(&mut self, method: &str, params: &Value) {
        if method != "item/completed" || item_type(params) != Some("commandExecution") {
            return;
        }
        let exited = params
            .pointer("/item/exitCode")
            .is_some_and(|code| !code.is_null())
            || params
                .pointer("/item/status")
                .and_then(Value::as_str)
                .is_some_and(|status| status != "inProgress");
        let (Some(thread), Some(item)) = (
            params.get("threadId").and_then(Value::as_str),
            params.pointer("/item/id").and_then(Value::as_str),
        ) else {
            return;
        };
        if exited {
            if let Some(items) = self.by_thread.get_mut(thread) {
                items.remove(item);
            }
        }
    }

    fn replace(&mut self, thread: &str, items: Vec<String>) {
        if items.is_empty() {
            self.by_thread.remove(thread);
        } else {
            self.by_thread
                .insert(thread.to_owned(), items.into_iter().collect());
        }
    }

    fn threads(&self) -> Vec<String> {
        self.by_thread
            .iter()
            .filter(|(_, items)| !items.is_empty())
            .map(|(thread, _)| thread.clone())
            .collect()
    }

    /// The signal to send when the count changed since the last one.
    fn take_change(&mut self, now: Instant) -> Option<RuntimeEvent> {
        let live = self.by_thread.values().map(HashSet::len).sum();
        if live == 0 {
            self.next_refresh = None;
        } else if self.next_refresh.is_none() {
            self.next_refresh = Some(now + REFRESH_INTERVAL);
        }
        if live == self.reported {
            return None;
        }
        self.reported = live;
        Some(RuntimeEvent::background_work_signal(live))
    }
}

impl EventLoop {
    /// After a notification's events: what a thread whose turn just
    /// completed left running. Returns the signal to send.
    pub(super) async fn observe_background_terminals(
        &self,
        completed_turn_thread: Option<&str>,
        state: &mut NotificationState,
    ) -> Option<RuntimeEvent> {
        if let Some(thread) = completed_turn_thread {
            self.list_background_terminals(thread, &mut state.terminals)
                .await;
        }
        state.terminals.take_change(Instant::now())
    }

    /// List every thread's terminals again; returns the signal to send.
    pub(super) async fn refresh_background_terminals(
        &self,
        state: &mut NotificationState,
    ) -> Option<RuntimeEvent> {
        for thread in state.terminals.threads() {
            self.list_background_terminals(&thread, &mut state.terminals)
                .await;
        }
        state.terminals.next_refresh = None;
        state.terminals.take_change(Instant::now())
    }

    /// A failed listing keeps what the notifications showed: holding a
    /// runtime a little longer is safer than killing a dev server.
    async fn list_background_terminals(&self, thread: &str, terminals: &mut BackgroundTerminals) {
        match self.client.thread_background_terminal_items(thread).await {
            Ok(items) => terminals.replace(thread, items),
            Err(error) => {
                tracing::warn!(%error, thread, "Codex background terminals could not be listed");
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn completed(thread: &str, item: &str, status: &str, exit: Value) -> Value {
        json!({ "threadId": thread, "turnId": "t1", "item": {
            "type": "commandExecution", "id": item, "status": status, "exitCode": exit,
        }})
    }

    fn live(event: Option<RuntimeEvent>) -> Option<usize> {
        event.and_then(|event| event.background_task_count())
    }

    #[test]
    fn a_terminal_listed_after_its_turn_holds_until_it_exits() {
        let now = Instant::now();
        let mut terminals = BackgroundTerminals::default();
        terminals.replace("root", vec!["exec-1".into()]);
        assert_eq!(live(terminals.take_change(now)), Some(1));
        assert_eq!(terminals.next_refresh(), Some(now + REFRESH_INTERVAL));

        terminals.observe_completion(
            "item/completed",
            &completed("root", "exec-1", "completed", json!(0)),
        );
        assert_eq!(live(terminals.take_change(now)), Some(0));
        assert_eq!(terminals.next_refresh(), None);
        assert_eq!(live(terminals.take_change(now)), None, "reported once");
    }

    #[test]
    fn a_command_completed_without_exit_still_runs() {
        let mut terminals = BackgroundTerminals::default();
        terminals.replace("root", vec!["exec-1".into()]);
        terminals.observe_completion(
            "item/completed",
            &completed("root", "exec-1", "inProgress", Value::Null),
        );
        assert_eq!(live(terminals.take_change(Instant::now())), Some(1));
    }

    #[test]
    fn each_thread_keeps_its_own_terminals() {
        let mut terminals = BackgroundTerminals::default();
        terminals.replace("root", vec!["exec-1".into()]);
        terminals.replace("child", vec!["exec-2".into(), "exec-3".into()]);
        assert_eq!(live(terminals.take_change(Instant::now())), Some(3));
        terminals.observe_completion(
            "item/completed",
            &completed("child", "exec-1", "completed", json!(0)),
        );
        assert_eq!(live(terminals.take_change(Instant::now())), None);
        terminals.replace("child", Vec::new());
        assert_eq!(live(terminals.take_change(Instant::now())), Some(1));
        assert_eq!(terminals.threads(), vec!["root".to_owned()]);
    }
}
