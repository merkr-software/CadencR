//! The lanes one connection runs its inbound commands on.
//!
//! Commands run one at a time, in arrival order. A long one — a
//! `session.compact` or `session.prompt.send` that first spawns its runtime —
//! must not hold up a control sent after it on the same socket: a Stop read
//! only once the runtime is up lets a Codex compaction start and run to its
//! end. So controls (stop, suspend/resume, permission and gate answers) run on
//! a lane of their own, in their arrival order, and the order between the two
//! lanes holds both ways:
//!
//! - a command runs once every control received before it was handled, so a
//!   prompt sent after a Stop reaches the runtime only after that Stop;
//! - a control runs once every command received before it that can start,
//!   steer or end a turn ended, or reached the point where the control acts
//!   on it and called [`let_controls_through`]: a Stop sent after a prompt
//!   stops the turn that prompt starts, without waiting for its runtime to
//!   launch. Commands that cannot ([`Lane::Neutral`]) never hold a control back:
//!   the desktop records `/compact` in the prompt history (`history.add`)
//!   between the compaction and the Stop, and that record would otherwise
//!   wait behind the compaction and keep the Stop waiting with it.

use cadencr_agent_api::discard::IgnoreClosed;
use std::future::Future;
use std::sync::Arc;

use tokio::sync::{mpsc, watch, Notify};
use tokio::task::{JoinHandle, JoinSet};
use tracing::error;

use cadencr_session_transport_api::Lane;

/// Commands queued on a lane before reading the socket waits for room again.
const LANE_CAPACITY: usize = 64;
/// Maximum concurrent stateless read-only requests (`commands.*`) per socket.
const CONCURRENT_READ_LIMIT: usize = 4;

tokio::task_local! {
    /// The command the ordered lane is running, so it can let controls through.
    static RUNNING_COMMAND: RunningCommand;
}

/// Let the controls received after the running command run now. Called where a
/// Stop acts on the command (the session reads as working, its runtime launch
/// is claimed) and what is left of it may take long: a worktree setup, a
/// runtime spawn.
pub(crate) fn let_controls_through() {
    // Off a socket's ordered lane (HTTP, MCP, schedules), no control waits.
    #[expect(
        clippy::let_underscore_must_use,
        reason = "only commands run inside the RUNNING_COMMAND scope have a lane to settle"
    )]
    let _ = RUNNING_COMMAND.try_with(RunningCommand::settle);
}

#[derive(Clone)]
struct RunningCommand {
    /// Position of the command among the connection's ordered commands.
    position: u64,
    /// Ordered commands controls no longer wait for: ended or let through.
    settled: Arc<watch::Sender<u64>>,
}

impl RunningCommand {
    fn settle(&self) {
        self.settled.send_if_modified(|settled| {
            let advanced = *settled < self.position;
            *settled = (*settled).max(self.position);
            advanced
        });
    }
}

/// A lane's worker ended (a handler panicked): the connection can no longer
/// run commands and closes.
#[derive(Debug)]
pub(super) struct LaneClosed;

struct OrderedCommand<E> {
    envelope: E,
    position: u64,
    /// Controls received before this command, all handled before it runs.
    controls_before: u64,
}

struct ControlCommand<E> {
    envelope: E,
    /// Position of the last command received before this control that can
    /// change a turn; it and every command before it settle before it runs.
    commands_before: u64,
}

/// Signals a lane's end, panics included (its worker drops the guard).
struct LaneEndGuard(Arc<Notify>);

impl Drop for LaneEndGuard {
    fn drop(&mut self) {
        self.0.notify_one();
    }
}

pub(super) struct InboundLanes<E> {
    ordered: Option<mpsc::Sender<OrderedCommand<E>>>,
    control: Option<mpsc::Sender<ControlCommand<E>>>,
    concurrent: Option<mpsc::Sender<E>>,
    controls_received: u64,
    commands_received: u64,
    /// Position of the last received command that can change a turn.
    last_turn_command: u64,
    ended: Arc<Notify>,
    workers: Vec<JoinHandle<()>>,
}

impl<E: Send + 'static> InboundLanes<E> {
    /// Start the ordered, control, and bounded concurrent-read lanes; each
    /// runs `dispatch` on its commands.
    pub(super) fn spawn<D, F>(dispatch: D) -> Self
    where
        D: Fn(E) -> F + Send + Sync + 'static,
        F: Future<Output = ()> + Send + 'static,
    {
        let dispatch = Arc::new(dispatch);
        let ended = Arc::new(Notify::new());
        let (control_tx, mut control_rx) = mpsc::channel::<ControlCommand<E>>(LANE_CAPACITY);
        let (ordered_tx, mut ordered_rx) = mpsc::channel::<OrderedCommand<E>>(LANE_CAPACITY);
        let (concurrent_tx, concurrent_rx) = mpsc::channel::<E>(LANE_CAPACITY);
        let (handled_tx, mut handled_rx) = watch::channel(0u64);
        let (settled_tx, mut settled_rx) = watch::channel(0u64);
        let settled_tx = Arc::new(settled_tx);
        let control_dispatch = Arc::clone(&dispatch);
        let control_end = LaneEndGuard(Arc::clone(&ended));
        let control = tokio::spawn(async move {
            let _end = control_end;
            while let Some(control) = control_rx.recv().await {
                // Errs only once the ordered lane ended: nothing is left to wait for.
                settled_rx
                    .wait_for(|settled| *settled >= control.commands_before)
                    .await
                    .ignore_closed();
                control_dispatch(control.envelope).await;
                handled_tx.send_modify(|handled| *handled += 1);
            }
        });
        let ordered_dispatch = Arc::clone(&dispatch);
        let ordered_end = LaneEndGuard(Arc::clone(&ended));
        let ordered = tokio::spawn(async move {
            let _end = ordered_end;
            while let Some(command) = ordered_rx.recv().await {
                // Errs only once the control lane ended: nothing is left to wait for.
                handled_rx
                    .wait_for(|handled| *handled >= command.controls_before)
                    .await
                    .ignore_closed();
                let running = RunningCommand {
                    position: command.position,
                    settled: Arc::clone(&settled_tx),
                };
                RUNNING_COMMAND
                    .scope(running.clone(), ordered_dispatch(command.envelope))
                    .await;
                running.settle();
            }
        });
        let concurrent =
            spawn_concurrent_lane(concurrent_rx, dispatch, LaneEndGuard(Arc::clone(&ended)));
        Self {
            ordered: Some(ordered_tx),
            control: Some(control_tx),
            concurrent: Some(concurrent_tx),
            controls_received: 0,
            commands_received: 0,
            last_turn_command: 0,
            ended,
            workers: vec![control, ordered, concurrent],
        }
    }

    /// Fires when a lane's worker ends before [`Self::finish`]: a handler
    /// panicked, and the connection closes rather than drop later commands.
    pub(super) fn ended(&self) -> Arc<Notify> {
        Arc::clone(&self.ended)
    }

    /// Queue `envelope` on its lane. Waits only when that lane is full.
    pub(super) async fn route(&mut self, lane: Lane, envelope: E) -> Result<(), LaneClosed> {
        match lane {
            Lane::Control => {
                let lane = self.control.as_ref().ok_or(LaneClosed)?;
                let control = ControlCommand {
                    envelope,
                    commands_before: self.last_turn_command,
                };
                lane.send(control).await.map_err(|_| LaneClosed)?;
                self.controls_received += 1;
            }
            Lane::ConcurrentRead => {
                let lane = self.concurrent.as_ref().ok_or(LaneClosed)?;
                lane.send(envelope).await.map_err(|_| LaneClosed)?;
            }
            Lane::Neutral | Lane::Ordered => {
                let ordered = self.ordered.as_ref().ok_or(LaneClosed)?;
                let position = self.commands_received + 1;
                let command = OrderedCommand {
                    envelope,
                    position,
                    controls_before: self.controls_received,
                };
                ordered.send(command).await.map_err(|_| LaneClosed)?;
                self.commands_received = position;
                if lane == Lane::Ordered {
                    self.last_turn_command = position;
                }
            }
        }
        Ok(())
    }

    /// Let every lane run what was already received, as a connection that
    /// handled its commands inline did before reading the close.
    pub(super) async fn finish(mut self) {
        self.ordered = None;
        self.control = None;
        self.concurrent = None;
        // Once the peer has closed, the workers own the drain. Cancelling
        // the waiter must not interrupt an accepted draft save or destroy.
        for worker in std::mem::take(&mut self.workers) {
            if let Err(join_error) = worker.await {
                error!(%join_error, "WebSocket command lane ended abnormally");
            }
        }
    }
}

fn spawn_concurrent_lane<E: Send + 'static, D, F>(
    mut rx: mpsc::Receiver<E>,
    dispatch: Arc<D>,
    end_guard: LaneEndGuard,
) -> JoinHandle<()>
where
    D: Fn(E) -> F + Send + Sync + 'static,
    F: Future<Output = ()> + Send + 'static,
{
    tokio::spawn(async move {
        let _end = end_guard;
        let mut tasks = JoinSet::new();
        loop {
            tokio::select! {
                maybe_envelope = rx.recv(), if tasks.len() < CONCURRENT_READ_LIMIT => {
                    let Some(envelope) = maybe_envelope else { break; };
                    let dispatch = Arc::clone(&dispatch);
                    tasks.spawn(async move {
                        dispatch(envelope).await;
                    });
                }
                Some(joined) = tasks.join_next(), if !tasks.is_empty() => {
                    reap_concurrent_task(joined);
                }
            }
        }
        while let Some(joined) = tasks.join_next().await {
            reap_concurrent_task(joined);
        }
    })
}

fn reap_concurrent_task(joined: Result<(), tokio::task::JoinError>) {
    if let Err(err) = joined {
        if err.is_panic() {
            std::panic::resume_unwind(err.into_panic());
        }
    }
}

impl<E> Drop for InboundLanes<E> {
    /// A connection cancelled mid-command (remote device revoked) drops what
    /// it was running, as it did when commands ran inline.
    fn drop(&mut self) {
        for worker in &self.workers {
            worker.abort();
        }
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use tokio::sync::{oneshot, Mutex};

    use super::*;

    type CommandLog = Arc<Mutex<Vec<&'static str>>>;

    /// Lanes whose dispatch records each command's id, and holds the command
    /// tagged `blocked` (or `yielding`, which first lets controls through)
    /// until the returned sender fires. `panics` panics.
    fn recording_lanes() -> (InboundLanes<&'static str>, CommandLog, oneshot::Sender<()>) {
        let log = Arc::new(Mutex::new(Vec::new()));
        let (release_tx, release_rx) = oneshot::channel::<()>();
        let release = Arc::new(Mutex::new(Some(release_rx)));
        let recorded = Arc::clone(&log);
        let lanes = InboundLanes::spawn(move |id: &'static str| {
            let log = Arc::clone(&recorded);
            let release = Arc::clone(&release);
            async move {
                assert_ne!(id, "panics", "a handler panicked");
                if id == "yielding" {
                    let_controls_through();
                }
                if id == "blocked" || id == "yielding" {
                    let gate = release.lock().await.take().expect("one blocked command");
                    gate.await.expect("the test releases the blocked command");
                }
                log.lock().await.push(id);
            }
        });
        (lanes, log, release_tx)
    }

    async fn stays_unrun(log: &Mutex<Vec<&'static str>>, len: usize) {
        tokio::time::sleep(Duration::from_millis(20)).await;
        assert_eq!(log.lock().await.len(), len, "the command still waits");
    }

    async fn wait_for_log(log: &Mutex<Vec<&'static str>>, len: usize) -> Vec<&'static str> {
        tokio::time::timeout(Duration::from_secs(1), async {
            loop {
                let entries = log.lock().await.clone();
                if entries.len() >= len {
                    return entries;
                }
                tokio::time::sleep(Duration::from_millis(1)).await;
            }
        })
        .await
        .expect("the lanes ran the commands")
    }

    /// The live defect: a Stop sent right after `session.compact` waited for
    /// the compaction's runtime spawn, so Codex compacted to the end.
    #[tokio::test(start_paused = true)]
    async fn a_stop_runs_once_the_earlier_command_lets_controls_through() {
        let (mut lanes, log, release) = recording_lanes();
        lanes.route(Lane::Ordered, "yielding").await.unwrap();
        lanes.route(Lane::Control, "stop").await.unwrap();

        assert_eq!(wait_for_log(&log, 1).await, vec!["stop"]);

        release.send(()).unwrap();
        assert_eq!(wait_for_log(&log, 2).await, vec!["stop", "yielding"]);
        lanes.finish().await;
    }

    /// A Stop sent after a follow-up prompt must not overtake it: the prompt
    /// would reach a runtime already stopped and start a new turn.
    #[tokio::test(start_paused = true)]
    async fn a_stop_waits_for_an_earlier_command_that_keeps_it_out() {
        let (mut lanes, log, release) = recording_lanes();
        lanes.route(Lane::Ordered, "blocked").await.unwrap();
        lanes.route(Lane::Control, "stop").await.unwrap();
        stays_unrun(&log, 0).await;

        release.send(()).unwrap();
        assert_eq!(wait_for_log(&log, 2).await, vec!["blocked", "stop"]);
        lanes.finish().await;
    }

    /// Found live from the desktop: `/compact` sends `compact`, records the
    /// prompt with `history.add`, then the Stop. The record queued behind the
    /// compaction must not keep the Stop waiting until the compaction started.
    #[tokio::test(start_paused = true)]
    async fn the_desktop_compact_sequence_lets_its_stop_through() {
        let (mut lanes, log, release) = recording_lanes();
        lanes.route(Lane::Ordered, "yielding").await.unwrap();
        lanes.route(Lane::Neutral, "history").await.unwrap();
        lanes.route(Lane::Control, "stop").await.unwrap();

        assert_eq!(wait_for_log(&log, 1).await, vec!["stop"]);

        release.send(()).unwrap();
        assert_eq!(
            wait_for_log(&log, 3).await,
            vec!["stop", "yielding", "history"]
        );
        lanes.finish().await;
    }

    /// The same sequence after a prompt keeps the Stop behind the prompt.
    #[tokio::test(start_paused = true)]
    async fn the_desktop_prompt_sequence_keeps_its_stop_after_the_prompt() {
        let (mut lanes, log, release) = recording_lanes();
        lanes.route(Lane::Ordered, "blocked").await.unwrap();
        lanes.route(Lane::Neutral, "history").await.unwrap();
        lanes.route(Lane::Control, "stop").await.unwrap();
        stays_unrun(&log, 0).await;

        release.send(()).unwrap();
        let entries = wait_for_log(&log, 3).await;
        let position = |id: &str| entries.iter().position(|entry| *entry == id).unwrap();
        assert!(position("blocked") < position("stop"));
        lanes.finish().await;
    }

    #[tokio::test(start_paused = true)]
    async fn a_panicking_handler_ends_the_lanes_at_once() {
        let (mut lanes, _log, _release) = recording_lanes();
        let ended = lanes.ended();
        lanes.route(Lane::Ordered, "panics").await.unwrap();

        tokio::time::timeout(Duration::from_secs(1), ended.notified())
            .await
            .expect("the lane's end is signalled");
    }

    #[test]
    fn letting_controls_through_off_a_lane_does_nothing() {
        let_controls_through();
    }

    #[tokio::test(start_paused = true)]
    async fn a_command_waits_for_the_controls_received_before_it() {
        let (mut lanes, log, release) = recording_lanes();
        lanes.route(Lane::Ordered, "before").await.unwrap();
        lanes.route(Lane::Control, "blocked").await.unwrap();
        lanes.route(Lane::Ordered, "after").await.unwrap();

        assert_eq!(wait_for_log(&log, 1).await, vec!["before"]);
        stays_unrun(&log, 1).await;

        release.send(()).unwrap();
        assert_eq!(
            wait_for_log(&log, 3).await,
            vec!["before", "blocked", "after"]
        );
        lanes.finish().await;
    }

    #[tokio::test(start_paused = true)]
    async fn finishing_runs_every_command_already_received() {
        let (mut lanes, log, release) = recording_lanes();
        lanes.route(Lane::Ordered, "blocked").await.unwrap();
        lanes.route(Lane::Ordered, "prompt").await.unwrap();
        lanes.route(Lane::Control, "gate").await.unwrap();
        release.send(()).unwrap();

        lanes.finish().await;

        assert_eq!(*log.lock().await, ["blocked", "prompt", "gate"]);
    }

    #[tokio::test(start_paused = true)]
    async fn dropping_the_lanes_cancels_the_running_command() {
        let (mut lanes, log, _release) = recording_lanes();
        lanes.route(Lane::Ordered, "blocked").await.unwrap();
        tokio::task::yield_now().await;
        let workers: Vec<_> = lanes.workers.iter().map(JoinHandle::abort_handle).collect();

        drop(lanes);

        tokio::time::timeout(Duration::from_secs(1), async {
            while !workers.iter().all(tokio::task::AbortHandle::is_finished) {
                tokio::time::sleep(Duration::from_millis(1)).await;
            }
        })
        .await
        .unwrap();
        assert!(log.lock().await.is_empty());
    }

    #[tokio::test(start_paused = true)]
    async fn dropping_the_waiter_after_peer_close_still_drains_in_order() {
        let (mut lanes, log, release) = recording_lanes();
        lanes.route(Lane::Ordered, "blocked").await.unwrap();
        lanes.route(Lane::Neutral, "draft").await.unwrap();
        let mut drain = Box::pin(lanes.finish());
        assert!(futures::poll!(&mut drain).is_pending());
        drop(drain);
        release.send(()).unwrap();
        assert_eq!(wait_for_log(&log, 2).await, ["blocked", "draft"]);
    }

    #[tokio::test(start_paused = true)]
    async fn commands_get_runs_off_the_ordered_lane_with_bounded_concurrency() {
        let (mut lanes, log, release) = recording_lanes();
        lanes.route(Lane::Ordered, "blocked").await.unwrap();
        lanes
            .route(Lane::ConcurrentRead, "commands-1")
            .await
            .unwrap();

        assert_eq!(wait_for_log(&log, 1).await, vec!["commands-1"]);

        release.send(()).unwrap();
        assert_eq!(wait_for_log(&log, 2).await, vec!["commands-1", "blocked"]);
        lanes.finish().await;
    }

    #[tokio::test(start_paused = true)]
    async fn concurrent_read_lane_caps_in_flight_tasks() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        let active = Arc::new(AtomicUsize::new(0));
        let peak = Arc::new(AtomicUsize::new(0));
        let active_ref = Arc::clone(&active);
        let peak_ref = Arc::clone(&peak);
        let mut lanes = InboundLanes::spawn(move |_envelope| {
            let active = Arc::clone(&active_ref);
            let peak = Arc::clone(&peak_ref);
            async move {
                let now = active.fetch_add(1, Ordering::SeqCst) + 1;
                peak.fetch_max(now, Ordering::SeqCst);
                tokio::time::sleep(Duration::from_millis(30)).await;
                active.fetch_sub(1, Ordering::SeqCst);
            }
        });
        for i in 0..(CONCURRENT_READ_LIMIT * 2) {
            lanes.route(Lane::ConcurrentRead, i).await.unwrap();
        }
        lanes.finish().await;
        assert_eq!(peak.load(Ordering::SeqCst), 4);
    }
}
