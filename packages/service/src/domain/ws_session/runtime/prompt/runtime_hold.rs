//! Keeping a runtime alive while it still owes the agent a resume.
//!
//! A provider can launch work that outlives the turn: Claude Code's
//! `run_in_background` shell commands, agents and monitors, or a
//! `ScheduleWakeup` timer. The turn emits its `Result`, the session goes idle,
//! and the runtime re-invokes the agent with a new turn once the task settles
//! or the timer fires. Closing or respawning the runtime in between kills that
//! work and the resume never happens — the agent looks stuck until the user
//! nudges it. Deferred teardown and the prompt-time respawn consult
//! the same [`RuntimeHold`] through [`super::runtime_hold_registry`].

use std::time::Duration;

use tokio::time::Instant;

use crate::domain::agents::adapter::{RuntimeEvent, RuntimeUserContentBlock, ScheduledWakeup};
use crate::domain::session_status::event_starts_fresh_turn;

/// How long the runtime stays protected after its last background task
/// settled or its wake-up came due. The provider starts the resume turn right
/// then — or, when the task settled while a turn was still replying, right
/// after that turn's `Result` — and the resume turn shows no turn activity
/// until its first model response; this covers that gap so teardown can't
/// slip into it.
const RESUME_GRACE: Duration = Duration::from_secs(10);

/// How long a reply waits for the resume turn of settled work. The provider
/// opens that turn at once; past this, the reader missed how the notice
/// reached the agent, and nothing is left running to report on.
const RESUME_TURN_DEADLINE: Duration = Duration::from_secs(5 * 60);

#[derive(Debug)]
struct PendingWakeup {
    tool_use_id: String,
    earliest: Instant,
    due: Instant,
    /// The provider does not identify which fresh turn consumed the timer.
    resumed_at: Option<Instant>,
}

/// Work that survives the reader's current result. The deferred reply itself
/// stays in the registry, under the same lock as this state.
#[derive(Debug, Default)]
pub(super) struct RuntimeHold {
    /// Live task count from the provider's latest snapshot.
    live_tasks: usize,
    /// What that snapshot calls the live tasks it names.
    live_task_labels: Vec<String>,
    /// When the snapshot last dropped to zero from a non-zero count, moved to
    /// the next `Result` after it (see [`Self::observe_at`]).
    drained_at: Option<Instant>,
    /// A drain that landed while a turn was replying, whose notice the
    /// provider delivers once that turn's `Result` is out.
    drained_mid_turn: bool,
    /// Tasks that settled while the current turn was replying whose notice
    /// that turn has not taken in yet.
    unnoticed_mid_turn: usize,
    /// The work settled and the turn that resumes the agent has not started.
    awaiting_resume_turn: bool,
    /// The provider took in the notice that opens the resume turn, and has
    /// not announced that turn yet: the turn is under way, never overdue.
    /// Claude Code announces each model request (`status: requesting`, a
    /// `TurnStarted`), which ends the wait for the resume turn, so this only
    /// spans the gap between the notice and that announcement.
    resume_turn_opening: bool,
    /// The user stopped the agent: until a new turn starts, the runtime owes
    /// it no resume, whatever it still runs.
    stopped_by_user: bool,
    /// The agent's pending wake-up. A newer one replaces it, like the timer.
    wakeup: Option<PendingWakeup>,
}

impl RuntimeHold {
    fn observe_at(&mut self, event: &RuntimeEvent, turn_in_progress: bool, now: Instant) {
        self.track_turn_boundaries(event, turn_in_progress, now);
        if let Some(live) = event.background_task_count() {
            if turn_in_progress {
                self.unnoticed_mid_turn += self.live_tasks.saturating_sub(live);
            }
            if live == 0 && self.live_tasks > 0 {
                self.drained_at = Some(now);
                self.drained_mid_turn = turn_in_progress;
                self.awaiting_resume_turn = !turn_in_progress;
            }
            self.live_tasks = live;
            self.live_task_labels = event.background_task_labels().to_vec();
        }
        // The running turn took those notices in: no turn of their own
        // follows once every task that settled during it is accounted for.
        // Counts, not task ids: a notice of a task that settled just before
        // the turn could stand in for one that settled during it.
        let taken = event.background_notices_taken();
        if turn_in_progress && taken > 0 {
            self.unnoticed_mid_turn = self.unnoticed_mid_turn.saturating_sub(taken);
            self.drained_mid_turn &= self.unnoticed_mid_turn > 0;
        } else if taken > 0 {
            self.resume_turn_opening |= self.awaiting_resume_turn;
        }
        // A notice the turn did not take in stays queued until the turn
        // ends, so the resume turn starts at this `Result`, however long
        // after the drain.
        if event.is_result() {
            self.unnoticed_mid_turn = 0;
            if std::mem::take(&mut self.drained_mid_turn) {
                self.drained_at = Some(now);
                self.awaiting_resume_turn = true;
            }
        }
        match event.scheduled_wakeup() {
            Some(ScheduledWakeup::Scheduled {
                tool_use_id,
                earliest_in,
                due_in,
            }) => {
                self.wakeup = Some(PendingWakeup {
                    tool_use_id: tool_use_id.clone(),
                    earliest: now + *earliest_in,
                    due: now + *due_in,
                    resumed_at: None,
                });
            }
            Some(ScheduledWakeup::Cancelled) => self.wakeup = None,
            None => {}
        }
        if self.wakeup_was_rejected(event) {
            self.wakeup = None;
        }
    }

    /// A turn that starts between turns is the resume the runtime owed (or
    /// the user's next prompt); a `Result` ends it at the latest.
    fn track_turn_boundaries(
        &mut self,
        event: &RuntimeEvent,
        turn_in_progress: bool,
        now: Instant,
    ) {
        if !turn_in_progress && event_starts_fresh_turn(event) {
            self.awaiting_resume_turn = false;
            self.resume_turn_opening = false;
            self.stopped_by_user = false;
            if let Some(wakeup) = self.wakeup.as_mut().filter(|wakeup| now >= wakeup.earliest) {
                wakeup.resumed_at = Some(now);
            }
        }
        if event.is_result() {
            self.awaiting_resume_turn = false;
            self.resume_turn_opening = false;
        }
    }

    /// A wake-up whose turn has not started.
    fn wakeup_unresumed(&self) -> bool {
        self.wakeup
            .as_ref()
            .is_some_and(|timer| timer.resumed_at.is_none())
    }

    fn resume_turn_overdue_at(&self, now: Instant) -> bool {
        self.awaiting_resume_turn
            && !self.resume_turn_opening
            && self.live_tasks == 0
            && !self.wakeup_unresumed()
            && self
                .drained_at
                .is_some_and(|since| now >= since + RESUME_TURN_DEADLINE)
    }

    fn owes_resume_at(&self, now: Instant, deferred_reply: bool) -> bool {
        let within_grace = |since: Instant| now < since + RESUME_GRACE;
        !self.stopped_by_user
            && (deferred_reply
                || self.live_tasks > 0
                || (self.awaiting_resume_turn && self.drained_at.is_some_and(within_grace))
                || self.wakeup.as_ref().is_some_and(|wakeup| {
                    // Keep the conservative upper bound for restart recovery.
                    wakeup.resumed_at.is_none_or(|at| at < wakeup.due) && within_grace(wakeup.due)
                }))
    }

    /// A wake-up whose scheduling call failed was never armed.
    fn wakeup_was_rejected(&self, event: &RuntimeEvent) -> bool {
        let (Some(wakeup), Some(message)) = (&self.wakeup, event.user_message()) else {
            return false;
        };
        message.content.iter().any(|block| {
            matches!(
                block,
                RuntimeUserContentBlock::ToolResult { tool_use_id: Some(id), is_error: true, .. }
                    if *id == wakeup.tool_use_id
            )
        })
    }

    fn holds_runtime_at(&self, now: Instant, deferred_reply: bool) -> bool {
        let within_grace = |since: Instant| now < since + RESUME_GRACE;
        deferred_reply
            || self.live_tasks > 0
            || self.drained_at.is_some_and(within_grace)
            || self
                .wakeup
                .as_ref()
                .is_some_and(|wakeup| within_grace(wakeup.due))
    }

    /// `turn_in_progress`: the reader's view of whether a turn is replying
    /// when `event` arrives. Returns true on the first new root start after a
    /// user Stop.
    pub(super) fn observe(&mut self, event: &RuntimeEvent, turn_in_progress: bool) -> bool {
        let stopped = self.stopped_by_user;
        self.observe_at(event, turn_in_progress, Instant::now());
        stopped && !self.stopped_by_user
    }

    /// The user stopped the agent: a restart must not bring back work it was
    /// going to resume for (see [`Self::owes_resume`]).
    pub(super) fn stop_by_user(&mut self) {
        self.stopped_by_user = true;
    }

    /// Called only on a result. A timer may already be overdue when the
    /// launching turn ends. Expiry alone cannot stand in for its next turn.
    pub(super) fn awaits_reply_turn(&self) -> bool {
        !self.stopped_by_user
            && (self.live_tasks > 0 || self.awaiting_resume_turn || self.wakeup_unresumed())
    }

    /// What the provider calls the background tasks still running.
    pub(super) fn live_task_labels(&self) -> &[String] {
        &self.live_task_labels
    }

    /// The work settled long ago, nothing else is pending, and the turn that
    /// was to resume the agent never started (see [`RESUME_TURN_DEADLINE`]).
    pub(super) fn resume_turn_overdue(&self) -> bool {
        self.resume_turn_overdue_at(Instant::now())
    }

    /// Whether a restart now would cut off a resume the runtime owes the
    /// agent: background work still running, a wake-up whose turn has not
    /// started, settled work whose resume turn has not started yet (within
    /// the grace), or a reply a parent still waits for, which only a later
    /// turn of this agent can answer, however long that turn takes to come.
    /// Unlike [`Self::holds_runtime`], the work alone stops owing it as soon
    /// as that turn starts: from then on the turn itself is what a restart
    /// cuts off. A deferred reply lasts until that turn's result, but a
    /// restart captures a running turn as the turn.
    pub(super) fn owes_resume(&self, deferred_reply: bool) -> bool {
        self.owes_resume_at(Instant::now(), deferred_reply)
    }

    /// Whether closing the runtime now would lose background work, a pending
    /// wake-up, or the resume turn either is about to trigger.
    pub(super) fn holds_runtime(&self, deferred_reply: bool) -> bool {
        self.holds_runtime_at(Instant::now(), deferred_reply)
    }
}

#[cfg(test)]
mod tests {
    use serde_json::Value;

    use super::*;
    use crate::domain::agents::adapter::{
        RuntimeEventKind, RuntimeEventMetadata, RuntimeTurnStartedSource, RuntimeUserMessage,
    };

    fn turn_started() -> RuntimeEvent {
        RuntimeEvent::new(
            RuntimeEventMetadata::default(),
            RuntimeEventKind::TurnStarted {
                source: RuntimeTurnStartedSource::ProviderActivity,
            },
        )
    }

    /// Once the resume turn starts, the turn is what a restart cuts off: the
    /// work no longer owes a resume, though the runtime stays held.
    #[test]
    fn the_resume_is_no_longer_owed_once_its_turn_starts() {
        let start = Instant::now();
        let mut hold = RuntimeHold::default();
        hold.observe_at(&snapshot(1), false, start);
        assert!(hold.owes_resume_at(start, false));
        hold.observe_at(&snapshot(0), false, start);
        assert!(
            hold.owes_resume_at(start, false),
            "until its resume turn starts"
        );

        hold.observe_at(&turn_started(), false, start);

        assert!(!hold.owes_resume_at(start, false));
        assert!(
            hold.holds_runtime_at(start, false),
            "the teardown grace is unchanged"
        );
    }

    #[test]
    fn a_drain_during_a_turn_is_owed_until_the_next_turn_starts() {
        let start = Instant::now();
        let mut hold = RuntimeHold::default();
        hold.observe_at(&snapshot(1), true, start);
        hold.observe_at(&snapshot(0), true, start);
        assert!(
            !hold.owes_resume_at(start, false),
            "the running turn is captured itself"
        );
        hold.observe_at(&result(), true, start);
        assert!(hold.owes_resume_at(start, false));
        hold.observe_at(&turn_started(), false, start);
        assert!(!hold.owes_resume_at(start, false));
    }

    #[test]
    fn a_child_message_cannot_undo_a_user_stop() {
        use crate::domain::agents::adapter::RuntimeStreamEvent;
        let mut hold = RuntimeHold::default();
        hold.observe(&snapshot(1), true);
        hold.stop_by_user();
        let child = RuntimeEvent::new(
            RuntimeEventMetadata::default(),
            RuntimeEventKind::StreamEvent {
                event: RuntimeStreamEvent::MessageStart {
                    model: None,
                    input_tokens: None,
                },
                parent_tool_use_id: Some("background".into()),
            },
        );
        assert!(!hold.observe(&child, false));
        assert!(!hold.owes_resume(false));
        assert!(hold.observe(&turn_started(), false));
        assert!(hold.owes_resume(false));
    }

    #[test]
    fn a_user_stop_cancels_the_owed_resume_until_a_new_turn_starts() {
        let start = Instant::now();
        let mut hold = RuntimeHold::default();
        hold.observe_at(&snapshot(1), true, start);

        hold.stop_by_user();
        // The stopped turn's own last events do not lift it.
        hold.observe_at(&turn_started(), true, start);
        hold.observe_at(&result(), true, start);
        assert!(!hold.owes_resume_at(start, false));
        assert!(hold.holds_runtime_at(start, false), "the task still runs");

        hold.observe_at(&turn_started(), false, start);
        assert!(hold.owes_resume_at(start, false));
    }

    #[test]
    fn a_wakeup_is_owed_until_its_turn_starts() {
        let start = Instant::now();
        let delay = Duration::from_secs(60);
        let mut hold = RuntimeHold::default();
        hold.observe_at(&wakeup(delay), false, start);
        hold.observe_at(&turn_started(), false, start + Duration::from_secs(1));
        assert!(
            hold.owes_resume_at(start + delay, false),
            "an earlier turn is not the wake-up"
        );

        hold.observe_at(&turn_started(), false, start + delay);
        assert!(!hold.owes_resume_at(start + delay, false));
    }

    fn other() -> RuntimeEvent {
        RuntimeEvent::new(RuntimeEventMetadata::default(), RuntimeEventKind::Other)
    }

    fn snapshot(live: usize) -> RuntimeEvent {
        RuntimeEvent::background_work_signal(live)
    }

    fn wakeup(due_in: Duration) -> RuntimeEvent {
        other().with_scheduled_wakeup(Some(ScheduledWakeup::Scheduled {
            tool_use_id: "toolu_wake".into(),
            earliest_in: due_in,
            due_in,
        }))
    }

    fn tool_result(tool_use_id: &str, is_error: bool) -> RuntimeEvent {
        RuntimeEvent::new(
            RuntimeEventMetadata::default(),
            RuntimeEventKind::UserMessage {
                message: RuntimeUserMessage {
                    content: vec![RuntimeUserContentBlock::ToolResult {
                        tool_use_id: Some(tool_use_id.into()),
                        is_error,
                        content: Value::Null,
                    }],
                },
                parent_tool_use_id: None,
            },
        )
    }

    #[test]
    fn an_overdue_timer_needs_a_fresh_turn_before_a_reply_can_settle() {
        let start = Instant::now();
        let late = start + Duration::from_secs(90);
        let mut hold = RuntimeHold::default();
        hold.observe_at(&wakeup(Duration::from_secs(60)), true, start);
        hold.observe_at(&result(), true, late);
        assert!(hold.awaits_reply_turn());
        hold.observe_at(&turn_started(), false, late);
        hold.observe_at(&result(), true, late);
        assert!(!hold.awaits_reply_turn());
    }

    /// Claude Code feeds the notice of a task that settles during a
    /// foreground step to the running turn, and opens no turn after it.
    #[test]
    fn a_notice_the_turn_took_in_owes_no_resume_turn() {
        let start = Instant::now();
        let mut hold = RuntimeHold::default();
        hold.observe_at(&snapshot(1), true, start);
        hold.observe_at(&snapshot(0), true, start);
        hold.observe_at(&notices(1), true, start);
        hold.observe_at(&result(), true, start);
        assert!(!hold.awaits_reply_turn());
        assert!(!hold.owes_resume_at(start, false));
    }

    #[test]
    fn notices_taken_together_cover_every_task_that_settled() {
        let start = Instant::now();
        let mut hold = RuntimeHold::default();
        hold.observe_at(&snapshot(2), true, start);
        hold.observe_at(&snapshot(1), true, start);
        hold.observe_at(&snapshot(0), true, start);
        hold.observe_at(&notices(2), true, start);
        hold.observe_at(&result(), true, start);
        assert!(!hold.awaits_reply_turn());
    }

    #[test]
    fn a_notice_still_queued_leaves_the_resume_owed() {
        let start = Instant::now();
        for second_notice_first in [false, true] {
            let mut hold = RuntimeHold::default();
            hold.observe_at(&snapshot(2), true, start);
            hold.observe_at(&snapshot(1), true, start);
            if second_notice_first {
                hold.observe_at(&snapshot(0), true, start);
                hold.observe_at(&notices(1), true, start);
            } else {
                hold.observe_at(&notices(1), true, start);
                hold.observe_at(&snapshot(0), true, start);
            }
            hold.observe_at(&result(), true, start);
            assert!(hold.awaits_reply_turn(), "one notice is still queued");
        }
    }

    #[test]
    fn a_notice_opening_a_resume_turn_covers_no_later_task() {
        let start = Instant::now();
        let mut hold = RuntimeHold::default();
        hold.observe_at(&notices(1), false, start);
        hold.observe_at(&turn_started(), false, start);
        hold.observe_at(&snapshot(1), true, start);
        hold.observe_at(&snapshot(0), true, start);
        hold.observe_at(&result(), true, start);
        assert!(hold.awaits_reply_turn());
    }

    #[test]
    fn a_resume_turn_that_never_starts_is_overdue_after_the_deadline() {
        let start = Instant::now();
        let mut hold = RuntimeHold::default();
        hold.observe_at(&snapshot(1), true, start);
        hold.observe_at(&snapshot(0), true, start);
        hold.observe_at(&result(), true, start);
        assert!(!hold.resume_turn_overdue_at(start + RESUME_TURN_DEADLINE / 2));
        assert!(hold.resume_turn_overdue_at(start + RESUME_TURN_DEADLINE));
        hold.observe_at(&turn_started(), false, start + RESUME_TURN_DEADLINE);
        assert!(!hold.resume_turn_overdue_at(start + RESUME_TURN_DEADLINE));
    }

    /// The notice opened the resume turn between turns, which the provider
    /// has not announced yet: that turn will report, so the reply must wait
    /// for it (within the two hours any deferred reply waits at most).
    #[test]
    fn a_resume_turn_its_notice_opened_is_never_overdue() {
        let start = Instant::now();
        let mut hold = RuntimeHold::default();
        hold.observe_at(&snapshot(1), true, start);
        hold.observe_at(&result(), true, start);
        hold.observe_at(&snapshot(0), false, start);
        hold.observe_at(&notices(1), false, start);
        assert!(!hold.resume_turn_overdue_at(start + RESUME_TURN_DEADLINE * 2));
        assert!(hold.awaits_reply_turn());
        hold.observe_at(&turn_started(), false, start + RESUME_TURN_DEADLINE * 2);
        hold.observe_at(&result(), true, start + RESUME_TURN_DEADLINE * 2);
        hold.observe_at(&snapshot(1), false, start + RESUME_TURN_DEADLINE * 2);
        hold.observe_at(&snapshot(0), false, start + RESUME_TURN_DEADLINE * 2);
        assert!(hold.resume_turn_overdue_at(start + RESUME_TURN_DEADLINE * 3));
    }

    #[test]
    fn a_pending_wakeup_is_never_overdue() {
        let start = Instant::now();
        let mut hold = RuntimeHold::default();
        hold.observe_at(&wakeup(RESUME_TURN_DEADLINE * 2), true, start);
        hold.observe_at(&snapshot(1), true, start);
        hold.observe_at(&snapshot(0), false, start);
        assert!(!hold.resume_turn_overdue_at(start + RESUME_TURN_DEADLINE));
    }

    #[test]
    fn deferred_reply_protects_the_runtime_but_stop_vetoes_recovery() {
        let mut hold = RuntimeHold::default();
        assert!(hold.holds_runtime(true));
        assert!(hold.owes_resume(true));
        hold.stop_by_user();
        assert!(!hold.owes_resume(true));
        assert!(!hold.owes_resume(false));
    }

    #[test]
    fn a_fresh_runtime_holds_nothing() {
        assert!(!RuntimeHold::default().holds_runtime(false));
    }

    #[test]
    fn a_live_task_holds_the_runtime() {
        let mut hold = RuntimeHold::default();
        hold.observe(&snapshot(1), false);
        assert!(hold.holds_runtime(false));
    }

    #[test]
    fn events_without_a_snapshot_leave_the_count_alone() {
        let mut hold = RuntimeHold::default();
        hold.observe(&snapshot(2), false);
        hold.observe(
            &RuntimeEvent::new(RuntimeEventMetadata::default(), RuntimeEventKind::Result),
            false,
        );
        assert!(hold.holds_runtime(false));
    }

    #[test]
    fn draining_keeps_a_grace_for_the_resume_turn_then_releases() {
        let start = Instant::now();
        let mut hold = RuntimeHold::default();
        hold.observe_at(&snapshot(1), false, start);
        hold.observe_at(&snapshot(0), false, start);

        assert!(hold.holds_runtime_at(start + RESUME_GRACE - Duration::from_millis(1), false));
        assert!(!hold.holds_runtime_at(start + RESUME_GRACE, false));
    }

    fn notices(count: usize) -> RuntimeEvent {
        RuntimeEvent::background_notice_signal(count)
    }

    fn result() -> RuntimeEvent {
        RuntimeEvent::new(RuntimeEventMetadata::default(), RuntimeEventKind::Result)
    }

    /// Claude Code queues the notice of a task that settles while a turn is
    /// still producing its reply, and opens the resume turn only once that
    /// turn's `Result` is out — possibly long after the drain.
    #[test]
    fn a_task_settled_during_a_turn_keeps_the_grace_after_that_turn_ends() {
        let start = Instant::now();
        let mut hold = RuntimeHold::default();
        hold.observe_at(&snapshot(1), true, start);
        hold.observe_at(&snapshot(0), true, start + Duration::from_secs(1));
        let turn_end = start + Duration::from_secs(40);
        hold.observe_at(&result(), false, turn_end);

        assert!(hold.holds_runtime_at(turn_end + RESUME_GRACE - Duration::from_millis(1), false));
        assert!(!hold.holds_runtime_at(turn_end + RESUME_GRACE, false));
    }

    #[test]
    fn only_the_first_result_after_a_drain_restarts_the_grace() {
        let start = Instant::now();
        let mut hold = RuntimeHold::default();
        hold.observe_at(&snapshot(1), true, start);
        hold.observe_at(&snapshot(0), true, start);
        hold.observe_at(&result(), false, start + Duration::from_secs(20));
        let resume_end = start + Duration::from_secs(60);
        hold.observe_at(&result(), false, resume_end);

        assert!(!hold.holds_runtime_at(resume_end, false));
    }

    /// An idle drain makes the provider open the resume turn at once; that
    /// turn's `Result` owes nothing, so a settings respawn isn't deferred.
    #[test]
    fn the_result_of_a_resume_after_an_idle_drain_starts_no_grace() {
        let start = Instant::now();
        let mut hold = RuntimeHold::default();
        hold.observe_at(&snapshot(1), false, start);
        hold.observe_at(&snapshot(0), false, start);
        let resume_end = start + Duration::from_secs(30);
        hold.observe_at(&result(), false, resume_end);

        assert!(!hold.holds_runtime_at(resume_end, false));
    }

    #[test]
    fn a_result_without_a_settled_task_holds_nothing() {
        let start = Instant::now();
        let mut hold = RuntimeHold::default();
        hold.observe_at(&result(), false, start);
        assert!(!hold.holds_runtime_at(start, false));
    }

    #[test]
    fn an_empty_snapshot_without_prior_tasks_does_not_start_a_grace() {
        let start = Instant::now();
        let mut hold = RuntimeHold::default();
        hold.observe_at(&snapshot(0), false, start);
        assert!(!hold.holds_runtime_at(start, false));
    }

    #[test]
    fn a_wakeup_holds_until_it_is_due_plus_the_grace() {
        let start = Instant::now();
        let delay = Duration::from_secs(120);
        let mut hold = RuntimeHold::default();
        hold.observe_at(&wakeup(delay), false, start);

        assert!(hold.holds_runtime_at(start + delay, false));
        assert!(!hold.holds_runtime_at(start + delay + RESUME_GRACE, false));
    }

    #[test]
    fn a_newer_wakeup_replaces_the_pending_one() {
        let start = Instant::now();
        let mut hold = RuntimeHold::default();
        hold.observe_at(&wakeup(Duration::from_secs(3600)), false, start);
        hold.observe_at(&wakeup(Duration::from_secs(60)), false, start);
        assert!(!hold.holds_runtime_at(start + Duration::from_secs(120), false));
    }

    #[test]
    fn a_cancelled_wakeup_releases_the_runtime() {
        let mut hold = RuntimeHold::default();
        hold.observe(&wakeup(Duration::from_secs(600)), false);
        hold.observe(
            &other().with_scheduled_wakeup(Some(ScheduledWakeup::Cancelled)),
            false,
        );
        assert!(!hold.holds_runtime(false));
    }

    #[test]
    fn a_rejected_scheduling_call_releases_the_runtime() {
        let mut hold = RuntimeHold::default();
        hold.observe(&wakeup(Duration::from_secs(600)), false);
        hold.observe(&tool_result("toolu_other", true), false);
        assert!(
            hold.holds_runtime(false),
            "another tool's failure is unrelated"
        );
        hold.observe(&tool_result("toolu_wake", false), false);
        assert!(
            hold.holds_runtime(false),
            "an accepted call arms the wake-up"
        );
        hold.observe(&tool_result("toolu_wake", true), false);
        assert!(!hold.holds_runtime(false));
    }
}
