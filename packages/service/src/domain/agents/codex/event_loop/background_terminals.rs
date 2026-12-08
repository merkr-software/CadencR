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
//!
//! The listing is a request answered after the turn's `Result` is out, and
//! the stream reader may retire an unviewed runtime right after that `Result`.
//! So a turn that ends with commands still running holds the runtime
//! provisionally, before its `Result`, until the listing confirms or clears
//! them. A listing that fails is retried, and until one succeeds its thread
//! holds the runtime: only quitting the app may cut off a dev server.

use std::collections::{HashMap, HashSet};
use std::time::Duration;

use serde_json::Value;
use tokio::time::Instant;

use super::super::event_items::item_type;
use super::{EventLoop, NotificationState};
use crate::domain::agents::adapter::{RuntimeEvent, RuntimeEventKind};

/// How often the terminals are listed again while some run: a safety net for
/// a terminal whose exit no notification reports.
const REFRESH_INTERVAL: Duration = Duration::from_secs(30);
/// The first retry of a failed listing; each failure in a row doubles it, up
/// to [`REFRESH_INTERVAL`].
const RETRY_DELAY: Duration = Duration::from_secs(1);

const LIST_METHOD: &str = "thread/backgroundTerminals/list";

/// Where a thread's background terminals are listed. `Ok(None)`: the
/// app-server has no such listing, so notifications are all there is to go by.
pub(super) trait TerminalInventory {
    async fn background_terminals(&self, thread: &str) -> Result<Option<Vec<String>>, String>;
}

impl TerminalInventory for codex_app_server_sdk_rs::CodexAppServerClient {
    async fn background_terminals(&self, thread: &str) -> Result<Option<Vec<String>>, String> {
        match self.thread_background_terminal_items(thread).await {
            Ok(items) => Ok(Some(items)),
            Err(error) if error.is_unknown_method(LIST_METHOD) => Ok(None),
            Err(error) => Err(error.to_string()),
        }
    }
}

#[derive(Debug, Default)]
pub(super) struct BackgroundTerminals {
    /// Command item ids of each thread's background terminals: listed, or
    /// held provisionally since the thread's turn ended.
    by_thread: HashMap<String, HashSet<String>>,
    /// Command items of each thread's running turn that have not exited.
    started: HashMap<String, HashSet<String>>,
    /// Threads whose last listing failed: each holds the runtime until one
    /// succeeds.
    unconfirmed: HashSet<String>,
    /// Failed listings in a row; the first one of a streak is surfaced.
    failures: u32,
    /// The count last reported to the runtime hold.
    reported: usize,
    next_refresh: Option<Instant>,
}

impl BackgroundTerminals {
    /// When the terminals should be listed again, while some run or a
    /// listing failed.
    pub(super) fn next_refresh(&self) -> Option<Instant> {
        self.next_refresh
    }

    /// Follow the command items of one notification. A command item that
    /// completed with an exit code (or a final status) no longer runs; one
    /// completed while still `inProgress` is a command Codex keeps running.
    pub(super) fn observe(&mut self, method: &str, params: &Value) {
        if !matches!(method, "item/started" | "item/completed")
            || item_type(params) != Some("commandExecution")
        {
            return;
        }
        let (Some(thread), Some(item)) = (
            params.get("threadId").and_then(Value::as_str),
            params.pointer("/item/id").and_then(Value::as_str),
        ) else {
            return;
        };
        if method == "item/started" {
            self.started
                .entry(thread.to_owned())
                .or_default()
                .insert(item.to_owned());
            return;
        }
        let exited = params
            .pointer("/item/exitCode")
            .is_some_and(|code| !code.is_null())
            || params
                .pointer("/item/status")
                .and_then(Value::as_str)
                .is_some_and(|status| status != "inProgress");
        if exited {
            for items in [&mut self.started, &mut self.by_thread] {
                if let Some(items) = items.get_mut(thread) {
                    items.remove(item);
                }
            }
        }
    }

    /// `thread`'s turn completed: the commands it left running hold the
    /// runtime until a listing confirms them. Returns the signal to send
    /// before the turn's `Result`.
    pub(super) fn hold_provisionally(
        &mut self,
        thread: &str,
        now: Instant,
    ) -> Option<RuntimeEvent> {
        if let Some(running) = self
            .started
            .remove(thread)
            .filter(|items| !items.is_empty())
        {
            self.by_thread
                .entry(thread.to_owned())
                .or_default()
                .extend(running);
        }
        self.take_change(now)
    }

    fn confirm(&mut self, thread: &str, items: Vec<String>) {
        self.unconfirmed.remove(thread);
        if items.is_empty() {
            self.by_thread.remove(thread);
        } else {
            self.by_thread
                .insert(thread.to_owned(), items.into_iter().collect());
        }
    }

    /// Threads to list again: those with terminals, or whose listing failed.
    fn threads(&self) -> Vec<String> {
        let mut threads: Vec<String> = self
            .by_thread
            .iter()
            .filter(|(_, items)| !items.is_empty())
            .map(|(thread, _)| thread.clone())
            .chain(self.unconfirmed.iter().cloned())
            .collect();
        threads.sort();
        threads.dedup();
        threads
    }

    /// Terminals known to run, plus one for each thread whose listing failed
    /// and that shows none: an unknown count still holds.
    fn live(&self) -> usize {
        let unknown = self
            .unconfirmed
            .iter()
            .filter(|thread| self.by_thread.get(*thread).is_none_or(HashSet::is_empty))
            .count();
        self.by_thread.values().map(HashSet::len).sum::<usize>() + unknown
    }

    /// The signal to send when the count changed since the last one.
    fn take_change(&mut self, now: Instant) -> Option<RuntimeEvent> {
        let live = self.live();
        self.next_refresh = if !self.unconfirmed.is_empty() {
            let backoff = RETRY_DELAY.saturating_mul(1 << self.failures.saturating_sub(1).min(5));
            Some(now + backoff.min(REFRESH_INTERVAL))
        } else if live == 0 {
            None
        } else {
            Some(
                self.next_refresh
                    .filter(|due| *due > now)
                    .unwrap_or(now + REFRESH_INTERVAL),
            )
        };
        if live == self.reported {
            return None;
        }
        self.reported = live;
        Some(RuntimeEvent::background_work_signal(live))
    }

    /// List `threads` and return what to send: the new count and, for the
    /// first failure of a streak, an error the user sees.
    async fn list(
        &mut self,
        inventory: &impl TerminalInventory,
        threads: Vec<String>,
        session_id: &str,
    ) -> Vec<RuntimeEvent> {
        let mut failed = None;
        for thread in threads {
            match inventory.background_terminals(&thread).await {
                Ok(Some(items)) => self.confirm(&thread, items),
                // Keep what the notifications showed: a command item
                // completing with its exit code still releases the hold.
                Ok(None) => {
                    self.unconfirmed.remove(&thread);
                }
                Err(error) => {
                    tracing::warn!(%error, thread, "Codex background terminals could not be listed; keeping the runtime");
                    self.unconfirmed.insert(thread);
                    failed = Some(error);
                }
            }
        }
        let mut events = Vec::new();
        match failed {
            Some(error) => {
                self.failures = self.failures.saturating_add(1);
                if self.failures == 1 {
                    events.push(listing_failed(session_id, &error));
                }
            }
            None if self.unconfirmed.is_empty() => self.failures = 0,
            None => {}
        }
        // A listing restarts the schedule: the next one is a full period (or
        // a retry delay) away.
        self.next_refresh = None;
        events.extend(self.take_change(Instant::now()));
        events
    }
}

/// The error a failed listing surfaces: the runtime is kept, but the user is
/// told why an agent that seems done is not released.
fn listing_failed(session_id: &str, error: &str) -> RuntimeEvent {
    let message = format!(
        "Codex could not list the commands it keeps running ({error}). \
         The agent is kept running until it can."
    );
    RuntimeEvent::new(
        super::super::event_json::metadata(
            session_id,
            serde_json::json!({ "type": "error", "message": message }),
        ),
        RuntimeEventKind::ProviderError {
            message,
            code: Some("background_terminals_unlisted".to_owned()),
            parent_tool_use_id: None,
        },
    )
}

impl EventLoop {
    /// After a notification's events: what a thread whose turn just
    /// completed left running. Returns the events to send.
    pub(super) async fn observe_background_terminals(
        &self,
        completed_turn_thread: Option<&str>,
        state: &mut NotificationState,
    ) -> Vec<RuntimeEvent> {
        match completed_turn_thread {
            Some(thread) => {
                state
                    .terminals
                    .list(
                        &self.client,
                        vec![thread.to_owned()],
                        &self.turns.root_thread_id,
                    )
                    .await
            }
            None => state
                .terminals
                .take_change(Instant::now())
                .into_iter()
                .collect(),
        }
    }

    /// List every thread's terminals again; returns the events to send.
    pub(super) async fn refresh_background_terminals(
        &self,
        state: &mut NotificationState,
    ) -> Vec<RuntimeEvent> {
        let threads = state.terminals.threads();
        state
            .terminals
            .list(&self.client, threads, &self.turns.root_thread_id)
            .await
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

    fn started(thread: &str, item: &str) -> Value {
        json!({ "threadId": thread, "turnId": "t1", "item": {
            "type": "commandExecution", "id": item, "status": "inProgress",
        }})
    }

    /// Answers each listing with the next scripted result.
    type Answer = Result<Option<Vec<String>>, String>;

    struct Inventory(std::sync::Mutex<std::collections::VecDeque<Answer>>);

    impl Inventory {
        fn new(answers: impl IntoIterator<Item = Result<Vec<&'static str>, &'static str>>) -> Self {
            Self::answering(answers.into_iter().map(|answer| {
                answer
                    .map(|items| Some(items.into_iter().map(ToOwned::to_owned).collect()))
                    .map_err(ToOwned::to_owned)
            }))
        }

        fn answering(answers: impl IntoIterator<Item = Answer>) -> Self {
            Self(std::sync::Mutex::new(answers.into_iter().collect()))
        }
    }

    impl TerminalInventory for Inventory {
        async fn background_terminals(&self, _: &str) -> Answer {
            self.0
                .lock()
                .unwrap()
                .pop_front()
                .expect("unexpected listing")
        }
    }

    async fn relist(
        terminals: &mut BackgroundTerminals,
        inventory: &Inventory,
    ) -> Vec<RuntimeEvent> {
        let threads = terminals.threads();
        terminals.list(inventory, threads, "root").await
    }

    fn counts(events: &[RuntimeEvent]) -> Vec<usize> {
        events
            .iter()
            .filter_map(RuntimeEvent::background_task_count)
            .collect()
    }

    fn errors(events: &[RuntimeEvent]) -> usize {
        events
            .iter()
            .filter(|event| event.provider_error().is_some())
            .count()
    }

    /// A turn leaves a dev server running and nobody views the conversation:
    /// the runtime is held before the turn's `Result`, through listings that
    /// fail, until one says the server exited.
    #[tokio::test(start_paused = true)]
    async fn a_dev_server_left_by_a_turn_holds_through_failed_listings() {
        let mut terminals = BackgroundTerminals::default();
        terminals.observe("item/started", &started("root", "exec-1"));
        terminals.observe("item/started", &started("root", "exec-2"));
        terminals.observe(
            "item/completed",
            &completed("root", "exec-2", "completed", json!(0)),
        );
        terminals.observe(
            "item/completed",
            &completed("root", "exec-1", "inProgress", Value::Null),
        );
        // turn/completed, before its events are sent.
        assert_eq!(
            live(terminals.hold_provisionally("root", Instant::now())),
            Some(1)
        );

        let inventory = Inventory::new([
            Err("request timed out"),
            Err("request timed out"),
            Ok(vec!["exec-1"]),
            Ok(vec![]),
        ]);
        let first = terminals
            .list(&inventory, vec!["root".into()], "root")
            .await;
        assert_eq!(errors(&first), 1, "the failure is surfaced");
        assert!(counts(&first).is_empty(), "the hold stays");
        assert_eq!(terminals.next_refresh(), Some(Instant::now() + RETRY_DELAY));

        let second = relist(&mut terminals, &inventory).await;
        assert!(second.is_empty(), "surfaced once per streak: {second:?}");
        assert_eq!(
            terminals.next_refresh(),
            Some(Instant::now() + RETRY_DELAY * 2)
        );

        assert!(relist(&mut terminals, &inventory).await.is_empty());
        assert_eq!(
            terminals.next_refresh(),
            Some(Instant::now() + REFRESH_INTERVAL)
        );
        assert_eq!(counts(&relist(&mut terminals, &inventory).await), vec![0]);
        assert_eq!(terminals.next_refresh(), None);
    }

    #[tokio::test(start_paused = true)]
    async fn a_failed_listing_holds_even_with_no_command_known_to_run() {
        let mut terminals = BackgroundTerminals::default();
        assert!(terminals
            .hold_provisionally("root", Instant::now())
            .is_none());

        let inventory = Inventory::new([Err("app-server exited"), Ok(vec![])]);
        let failed = terminals
            .list(&inventory, vec!["root".into()], "root")
            .await;
        assert_eq!((errors(&failed), counts(&failed)), (1, vec![1]));
        assert_eq!(counts(&relist(&mut terminals, &inventory).await), vec![0]);
        assert_eq!(terminals.next_refresh(), None);
    }

    /// An app-server without the listing: the notifications decide, and no
    /// error is shown at every turn.
    #[tokio::test(start_paused = true)]
    async fn an_app_server_without_the_listing_holds_on_notifications_alone() {
        let mut terminals = BackgroundTerminals::default();
        let inventory = Inventory::answering([Ok(None), Ok(None)]);
        assert!(terminals
            .hold_provisionally("root", Instant::now())
            .is_none());
        assert!(terminals
            .list(&inventory, vec!["root".into()], "root")
            .await
            .is_empty());
        assert_eq!(terminals.next_refresh(), None);

        terminals.observe("item/started", &started("root", "exec-1"));
        terminals.observe(
            "item/completed",
            &completed("root", "exec-1", "inProgress", Value::Null),
        );
        assert_eq!(
            live(terminals.hold_provisionally("root", Instant::now())),
            Some(1)
        );
        let kept = terminals
            .list(&inventory, vec!["root".into()], "root")
            .await;
        assert_eq!(errors(&kept), 0);
        assert!(counts(&kept).is_empty(), "the hold stays");
        terminals.observe(
            "item/completed",
            &completed("root", "exec-1", "completed", json!(0)),
        );
        assert_eq!(live(terminals.take_change(Instant::now())), Some(0));
    }

    #[test]
    fn a_turn_whose_commands_all_exited_holds_nothing() {
        let mut terminals = BackgroundTerminals::default();
        terminals.observe("item/started", &started("root", "exec-1"));
        terminals.observe(
            "item/completed",
            &completed("root", "exec-1", "failed", Value::Null),
        );
        assert!(terminals
            .hold_provisionally("root", Instant::now())
            .is_none());
        assert!(terminals.threads().is_empty());
    }

    #[test]
    fn a_terminal_listed_after_its_turn_holds_until_it_exits() {
        let now = Instant::now();
        let mut terminals = BackgroundTerminals::default();
        terminals.confirm("root", vec!["exec-1".into()]);
        assert_eq!(live(terminals.take_change(now)), Some(1));
        assert_eq!(terminals.next_refresh(), Some(now + REFRESH_INTERVAL));

        terminals.observe(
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
        terminals.confirm("root", vec!["exec-1".into()]);
        terminals.observe(
            "item/completed",
            &completed("root", "exec-1", "inProgress", Value::Null),
        );
        assert_eq!(live(terminals.take_change(Instant::now())), Some(1));
    }

    #[test]
    fn each_thread_keeps_its_own_terminals() {
        let mut terminals = BackgroundTerminals::default();
        terminals.confirm("root", vec!["exec-1".into()]);
        terminals.confirm("child", vec!["exec-2".into(), "exec-3".into()]);
        assert_eq!(live(terminals.take_change(Instant::now())), Some(3));
        terminals.observe(
            "item/completed",
            &completed("child", "exec-1", "completed", json!(0)),
        );
        assert_eq!(live(terminals.take_change(Instant::now())), None);
        terminals.confirm("child", Vec::new());
        assert_eq!(live(terminals.take_change(Instant::now())), Some(1));
        assert_eq!(terminals.threads(), vec!["root".to_owned()]);
    }
}
