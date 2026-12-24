//! A turn whose agent went quiet: shown as a degraded stream (the
//! "Reconnecting…" line Claude's `api_retry` and Codex's `willRetry` use)
//! once the agent owes output and has sent nothing for [`STALL_THRESHOLD`],
//! cleared by its next event. Display only: the turn is never ended or
//! retried, so a Stop works as usual.
//!
//! The runtime decides when the agent owes output: a turn is outstanding and
//! nothing legitimately silent runs (a tool call, a question to the user).

use std::time::Duration;

use tokio::time::Instant;

use super::{RuntimeEvent, RuntimeStreamStatus};

/// How long an agent that owes output may stay silent before the stream reads
/// as degraded. Measured on 440 local Codex rollouts (Oct–Dec 2026, ~260k
/// gaps between events with no tool call outstanding): p99 24 s, p99.9 88 s,
/// and the model's longest silent generations (a large patch, long reasoning)
/// reach ~190 s. Live streams send deltas those rollouts do not record, so
/// 90 s marks only the rarest genuine silences, briefly, as degraded.
pub(crate) const STALL_THRESHOLD: Duration = Duration::from_secs(90);

/// How often a runtime re-checks a quiet turn: the status appears at most
/// this late past the threshold.
const STALL_CHECK_INTERVAL: Duration = Duration::from_secs(5);

/// How long after its output broke (stdout closed, a request failed) an
/// agent's exit may take to be reaped. A dying process closes its pipes as
/// it exits and the reaper reports the exit within milliseconds; output that
/// broke with the process alive waits this long once before failing.
pub(crate) const PROCESS_EXIT_GRACE: Duration = Duration::from_secs(3);

/// The timer a runtime checks a quiet turn on. A check missed while the
/// loop was busy runs once, late, rather than in a burst.
pub(crate) fn stall_check_interval() -> tokio::time::Interval {
    let mut interval = tokio::time::interval(STALL_CHECK_INTERVAL);
    interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    interval
}

#[derive(Debug)]
pub(crate) struct StallWatch {
    threshold: Duration,
    quiet_since: Instant,
    degraded: bool,
}

impl StallWatch {
    pub(crate) fn new(threshold: Duration) -> Self {
        Self {
            threshold,
            quiet_since: Instant::now(),
            degraded: false,
        }
    }

    /// The agent sent something: restart the clock, and clear the status if
    /// it was shown.
    pub(crate) fn activity(&mut self, now: Instant) -> Option<RuntimeEvent> {
        self.quiet_since = now;
        std::mem::take(&mut self.degraded)
            .then(|| RuntimeEvent::stream_status_event(RuntimeStreamStatus::Recovered))
    }

    /// The provider said why its agent is quiet: show that until the next
    /// event, in place of the generic reason [`Self::check`] would give.
    pub(crate) fn explain(&mut self, reason: String) -> RuntimeEvent {
        self.degraded = true;
        RuntimeEvent::stream_status_event(RuntimeStreamStatus::Degraded { reason })
    }

    /// The same, at a periodic check: an event that was no output (a setting
    /// that changed) cleared the reason, and it still holds.
    pub(crate) fn explain_again(&mut self, now: Instant, reason: String) -> Option<RuntimeEvent> {
        let quiet = now.duration_since(self.quiet_since) >= STALL_CHECK_INTERVAL;
        (quiet && !self.degraded).then(|| self.explain(reason))
    }

    /// A periodic check. `owes_output` is false while nothing is expected
    /// from the agent (no turn, a tool running, a question pending): the
    /// clock then restarts, so a turn that resumes after a long tool call or
    /// a slow answer is measured from that moment.
    pub(crate) fn check(&mut self, now: Instant, owes_output: bool) -> Option<RuntimeEvent> {
        if !owes_output {
            self.quiet_since = now;
            return None;
        }
        if self.degraded || now.duration_since(self.quiet_since) < self.threshold {
            return None;
        }
        Some(self.explain(format!(
            "No response from the agent for {} s",
            self.threshold.as_secs()
        )))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn status(event: Option<RuntimeEvent>) -> Option<RuntimeStreamStatus> {
        event.and_then(|event| event.stream_status().cloned())
    }

    #[test]
    fn a_quiet_turn_degrades_once_and_recovers_on_the_next_event() {
        let start = Instant::now();
        let mut watch = StallWatch::new(Duration::from_secs(90));
        watch.activity(start);
        assert!(watch.check(start + Duration::from_secs(89), true).is_none());
        assert!(matches!(
            status(watch.check(start + Duration::from_secs(90), true)),
            Some(RuntimeStreamStatus::Degraded { reason }) if reason.contains("90 s")
        ));
        assert!(watch
            .check(start + Duration::from_secs(200), true)
            .is_none());
        assert!(matches!(
            status(watch.activity(start + Duration::from_secs(201))),
            Some(RuntimeStreamStatus::Recovered)
        ));
        assert!(watch.activity(start + Duration::from_secs(202)).is_none());
    }

    #[test]
    fn time_spent_not_owing_output_never_counts() {
        let start = Instant::now();
        let mut watch = StallWatch::new(Duration::from_secs(90));
        watch.activity(start);
        // A tool runs for ten minutes, then the agent owes output again.
        assert!(watch
            .check(start + Duration::from_secs(600), false)
            .is_none());
        assert!(watch
            .check(start + Duration::from_secs(605), true)
            .is_none());
        assert!(watch
            .check(start + Duration::from_secs(689), true)
            .is_none());
        assert!(watch
            .check(start + Duration::from_secs(690), true)
            .is_some());
    }
}
