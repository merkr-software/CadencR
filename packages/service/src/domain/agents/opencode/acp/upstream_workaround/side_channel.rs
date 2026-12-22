//! Spawns the polling loop that supplements OpenCode's ACP wire:
//!
//! - Sub-agent listener (`subagent_listener::poll_once`) — discover
//!   `Task`/`Agent` child sessions, tail their messages, and surface
//!   their permission prompts.
//! - Root usage poller (`root_usage_listener::poll_once`) — context-token
//!   updates that ACP only emits at turn end. It runs only while the
//!   [`UsagePollWindow`] is open: during a turn and a short drain after it.
//! - Retry listener (`retry_listener`) — model requests OpenCode is retrying,
//!   for as long as OpenCode says the root session works.
//!
//! One loop drives the pollers so they share a single sleep interval. All
//! push onto the same per-session runtime channel. With no turn running and
//! no sub-agent to tail, the loop sleeps until the adapter signals activity.

use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

use opencode_sdk_rs::OpenCodeClient;
use tokio::sync::{mpsc, watch};
use tokio::task::JoinHandle;

use super::pending_subagents::PendingSubagentTasks;
use super::retry_listener::RetryListener;
use super::root_usage_listener::{self, RootUsageState};
use super::subagent_listener::{self, ListenerState, PermissionRegistry};
use super::usage_window::UsagePollWindow;
use crate::domain::agents::adapter::{RuntimeError, RuntimeEvent};
use crate::domain::mcp::trusted::CadencrMcpTrust;

const POLL_INTERVAL: Duration = Duration::from_millis(500);
/// After this many usage polls without new tokens, a turn that only streams
/// is polled every [`QUIET_INTERVAL`]; a prompt settling or a tool call
/// moving polls again at once.
const QUIET_USAGE_POLLS: u8 = 4;
const QUIET_INTERVAL: Duration = Duration::from_secs(2);
/// A quiet pause ends this long before the window closes, so a drain's last
/// poll still lands inside it; a shorter remainder is waited out unpolled.
const WINDOW_END_MARGIN: Duration = Duration::from_millis(250);
/// Initial children-snapshot retry budget — covers the few-ms window
/// between subprocess spawn and the embedded HTTP backend accepting
/// connections. Must complete before the agent fires its first Task
/// tool, so we keep total wait short.
const SNAPSHOT_MAX_ATTEMPTS: u8 = 10;
const SNAPSHOT_RETRY_DELAY: Duration = Duration::from_millis(100);

#[bon::builder]
pub(in crate::domain::agents::opencode::acp) fn spawn_side_channel_listeners(
    client: OpenCodeClient,
    cwd: PathBuf,
    root_session_id: String,
    context_window: Option<u64>,
    pending_tasks: PendingSubagentTasks,
    permissions: PermissionRegistry,
    browser_trust: CadencrMcpTrust,
    usage_window: Arc<UsagePollWindow>,
    retries: watch::Sender<Option<String>>,
    runtime_tx: mpsc::Sender<Result<RuntimeEvent, RuntimeError>>,
) -> JoinHandle<()> {
    tracing::info!(
        backend = %client.base_url(),
        cwd = %cwd.display(),
        root_session_id = %root_session_id,
        "OpenCode side channel: spawning HTTP polling task"
    );
    // A resumed session reports the usage it already holds. Opened before
    // the task runs and without shortening, so a first prompt racing this
    // spawn keeps its turn window.
    usage_window.drain(Instant::now());
    tokio::spawn(async move {
        let directory = cwd.to_string_lossy().to_string();
        let mut usage_state = RootUsageState::default();
        let mut subagent_state = ListenerState::new(root_session_id.clone(), browser_trust);
        // Snapshot pre-existing children NOW — before the agent can fire
        // its first Task tool. Doing this lazily inside the poll loop
        // would race the agent and mis-classify the current turn's new
        // sub-agents as historical, leaving their messages and
        // permission prompts permanently silent.
        prime_subagent_snapshot(&client, &root_session_id, &directory, &mut subagent_state).await;
        let mut retries = RetryListener::builder()
            .client(client.clone())
            .directory(directory.clone())
            .root_session_id(root_session_id.clone())
            .retries(retries)
            .usage_window(Arc::clone(&usage_window))
            .build();
        let mut quiet_polls: u8 = 0;
        let mut tailing = false;
        loop {
            let mark = usage_window.mark();
            let subagent_active = subagents_active(&pending_tasks, &subagent_state);
            let in_turn = usage_window.is_open(Instant::now());
            let holds_turn = |child: &str| subagent_state.holds_turn(child, &pending_tasks);
            let root = retries.follow(in_turn || subagent_active, holds_turn).await;
            // No token moves until the root's retry goes through.
            let poll_usage = in_turn && !root.retrying;
            if poll_usage {
                match root_usage_listener::poll_once(
                    &client,
                    &directory,
                    &root_session_id,
                    context_window,
                    &mut usage_state,
                    &runtime_tx,
                )
                .await
                {
                    Ok(true) => {
                        quiet_polls = 0;
                        usage_window.drain(Instant::now());
                    }
                    Ok(false) => quiet_polls = quiet_polls.saturating_add(1),
                    Err(()) => return,
                }
            }
            // The root may run on once its sub-agents finish, with no prompt
            // or tool call of ours to open the window.
            if tailing && !subagent_active {
                usage_window.drain(Instant::now());
            }
            tailing = subagent_active;
            if subagent_active
                && subagent_listener::poll_once(
                    &client,
                    &directory,
                    &root_session_id,
                    &mut subagent_state,
                    &pending_tasks,
                    &permissions,
                    &runtime_tx,
                )
                .await
                .is_err()
            {
                return;
            }
            let usage = poll_usage.then_some(quiet_polls);
            let pace = next_pace(subagent_active, usage, root.working, &usage_window);
            match pause(pace, &usage_window, mark, &runtime_tx).await {
                Some(true) => quiet_polls = 0,
                Some(false) => {}
                None => return,
            }
        }
    })
}

/// Sub-agent state is "active" whenever a Task is pending OR a child session
/// is already known: pending → we're waiting for its child to appear; known →
/// we still need to tail its messages and watch for new permission prompts.
fn subagents_active(pending_tasks: &PendingSubagentTasks, state: &ListenerState) -> bool {
    pending_tasks
        .lock()
        .ok()
        .map(|pending| !pending.is_empty())
        .unwrap_or(false)
        || !state.is_empty()
}

/// Never sleeps past the window's end: a drain's last tokens land late.
fn quiet_pause(remaining: Duration) -> Duration {
    match remaining.checked_sub(WINDOW_END_MARGIN) {
        Some(before_end) if !before_end.is_zero() => QUIET_INTERVAL.min(before_end),
        _ => remaining + Duration::from_millis(1),
    }
}

enum Pace {
    /// A sub-agent to tail, or a turn whose usage is moving.
    Busy,
    /// A turn whose usage has not moved for a few polls, or is not polled: wait
    /// this long.
    Quiet(Duration),
    /// No turn: no request until the next prompt or tool call. A new Task
    /// registers through the same hooks, so it wakes the loop too.
    Idle,
}

/// `usage` counts the polls since tokens last moved, `None` when this pass did
/// not poll them.
fn next_pace(
    subagent_active: bool,
    usage: Option<u8>,
    root_working: bool,
    usage_window: &UsagePollWindow,
) -> Pace {
    match usage {
        _ if subagent_active => Pace::Busy,
        Some(quiet_polls) if quiet_polls < QUIET_USAGE_POLLS => Pace::Busy,
        Some(_) => Pace::Quiet(quiet_pause(usage_window.remaining(Instant::now()))),
        None if root_working => Pace::Quiet(QUIET_INTERVAL),
        None => Pace::Idle,
    }
}

/// Waits before the next pass: `Some(true)` when a signal newer than `mark`
/// cut a quiet pause short or ended an idle wait (the next turn starts at the
/// fast pace), `None` once the runtime is gone.
async fn pause(
    pace: Pace,
    usage_window: &UsagePollWindow,
    mark: u64,
    runtime_tx: &mpsc::Sender<Result<RuntimeEvent, RuntimeError>>,
) -> Option<bool> {
    match pace {
        Pace::Busy => {
            tokio::time::sleep(POLL_INTERVAL).await;
            Some(false)
        }
        Pace::Quiet(pause) => tokio::select! {
            signalled = usage_window.signalled_within(mark, pause) => Some(signalled),
            () = runtime_tx.closed() => None,
        },
        Pace::Idle => tokio::select! {
            () = usage_window.wait_for_activity() => Some(true),
            () = runtime_tx.closed() => None,
        },
    }
}

/// Retry-loop wrapper around `list_children_in_directory` for the
/// startup snapshot. The embedded HTTP backend may not be accepting
/// connections in the first few ms after subprocess spawn; we keep
/// retrying briefly so the snapshot lands before the first Task tool.
async fn prime_subagent_snapshot(
    client: &OpenCodeClient,
    root_session_id: &str,
    directory: &str,
    state: &mut ListenerState,
) {
    for attempt in 1..=SNAPSHOT_MAX_ATTEMPTS {
        match client
            .list_children_in_directory(root_session_id, Some(directory))
            .await
        {
            Ok(children) => {
                state.prime_snapshot(&children);
                return;
            }
            Err(error) => {
                tracing::debug!(
                    %error, attempt,
                    "OpenCode side channel: initial children snapshot failed, retrying"
                );
                tokio::time::sleep(SNAPSHOT_RETRY_DELAY).await;
            }
        }
    }
    tracing::warn!(
        root = %root_session_id,
        "OpenCode side channel: initial children snapshot never succeeded; \
         proceeding with empty baseline (pre-existing sub-agents on a \
         resumed session may be mispaired with this turn's Task queue)"
    );
    state.prime_snapshot(&[]);
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Mutex;

    use axum::extract::State;
    use axum::routing::get;
    use axum::{Json, Router};
    use serde_json::{json, Value};
    use tokio::net::TcpListener;
    use tokio::sync::RwLock;

    use super::super::pending_subagents::PendingSubagentState;
    use super::*;

    /// Longer than the drain a starting listener polls for.
    const DRAIN_MARGIN: Duration = Duration::from_millis(3500);

    /// The HTTP side of an `opencode acp` process: how often each route was
    /// read, and the session statuses it answers.
    #[derive(Default)]
    struct Server {
        usage_polls: AtomicUsize,
        status_polls: AtomicUsize,
        statuses: Mutex<Value>,
    }

    impl Server {
        async fn start() -> (u16, Arc<Self>) {
            let server = Arc::new(Self::default());
            server.report(json!({}));
            let app = Router::new()
                .route(
                    "/session/{id}/message",
                    get(|State(server): State<Arc<Self>>| async move {
                        server.usage_polls.fetch_add(1, Ordering::SeqCst);
                        Json(json!([]))
                    }),
                )
                .route("/session/{id}/children", get(|| async { Json(json!([])) }))
                .route(
                    "/session/status",
                    get(|State(server): State<Arc<Self>>| async move {
                        server.status_polls.fetch_add(1, Ordering::SeqCst);
                        Json(server.statuses.lock().unwrap().clone())
                    }),
                )
                .with_state(Arc::clone(&server));
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let port = listener.local_addr().unwrap().port();
            tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
            (port, server)
        }

        fn report(&self, statuses: Value) {
            *self.statuses.lock().unwrap() = statuses;
        }

        fn polls(&self) -> (usize, usize) {
            (
                self.usage_polls.load(Ordering::SeqCst),
                self.status_polls.load(Ordering::SeqCst),
            )
        }
    }

    #[test]
    fn a_quiet_pause_ends_inside_the_window() {
        assert_eq!(quiet_pause(Duration::from_secs(60)), QUIET_INTERVAL);
        assert_eq!(
            quiet_pause(Duration::from_millis(1500)),
            Duration::from_millis(1250)
        );
        // Too little left for another poll: sleep past the close.
        assert_eq!(
            quiet_pause(Duration::from_millis(200)),
            Duration::from_millis(201)
        );
        assert_eq!(quiet_pause(Duration::ZERO), Duration::from_millis(1));
    }

    fn spawn(
        port: u16,
        window: &Arc<UsagePollWindow>,
        retries: watch::Sender<Option<String>>,
        tx: mpsc::Sender<Result<RuntimeEvent, RuntimeError>>,
    ) -> JoinHandle<()> {
        spawn_side_channel_listeners()
            .client(OpenCodeClient::new(port))
            .cwd(PathBuf::from("/repo"))
            .root_session_id("ses_root".into())
            .pending_tasks(Arc::new(Mutex::new(PendingSubagentState::default())))
            .permissions(Arc::new(RwLock::new(HashMap::new())))
            .browser_trust(CadencrMcpTrust::default())
            .usage_window(Arc::clone(window))
            .retries(retries)
            .runtime_tx(tx)
            .call()
    }

    /// Real clock: the loop talks HTTP, which a paused clock would time out.
    #[tokio::test]
    async fn a_request_that_fails_late_in_a_turn_is_still_told() {
        let (port, server) = Server::start().await;
        server.report(json!({ "ses_root": { "type": "busy" } }));
        let window = Arc::new(UsagePollWindow::default());
        let (retries, mut reasons) = watch::channel(None);
        let (tx, _rx) = mpsc::channel(16);
        let task = spawn(port, &window, retries, tx);
        // As when the model thinks for minutes: no prompt or tool call of ours
        // keeps the usage window open, but the turn goes on.
        tokio::time::sleep(DRAIN_MARGIN).await;
        assert!(!window.is_open(Instant::now()));
        let (usage_polls, _) = server.polls();

        let mut next = async || {
            tokio::time::timeout(QUIET_INTERVAL * 2, reasons.changed())
                .await
                .expect("the retry changed")
                .unwrap();
            reasons.borrow_and_update().clone()
        };
        server.report(json!({
            "ses_root": { "type": "retry", "attempt": 1, "message": "Overloaded" }
        }));
        assert_eq!(
            next().await.as_deref(),
            Some("OpenCode is retrying: Overloaded (attempt 1)")
        );
        assert_eq!(server.polls().0, usage_polls, "history read while waiting");

        server.report(json!({}));
        assert_eq!(next().await, None);
        task.abort();
    }

    #[tokio::test]
    async fn usage_is_polled_around_a_turn_and_never_while_idle() {
        let (port, server) = Server::start().await;
        let window = Arc::new(UsagePollWindow::default());
        let (tx, _rx) = mpsc::channel(16);
        let task = spawn(port, &window, watch::Sender::new(None), tx);

        // The start-up drain polls a few times, backs off, polls once more
        // just before it closes, then stops.
        tokio::time::sleep(Duration::from_millis(4500)).await;
        let drained = server.polls();
        assert_eq!(drained.0, usize::from(QUIET_USAGE_POLLS) + 1);
        tokio::time::sleep(Duration::from_millis(2500)).await;
        assert_eq!(server.polls(), drained, "idle session polled");

        // A prompt going out wakes the loop at once.
        window.extend_activity();
        tokio::time::sleep(Duration::from_millis(250)).await;
        assert!(server.polls().0 > drained.0);
        task.abort();
    }
}
