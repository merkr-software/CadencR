//! When the side channel polls the root session's usage.
//!
//! The root usage poll re-reads the whole message history, so it runs only
//! around a turn: the adapter's hooks open the window when a prompt goes out
//! or a tool call moves, and shorten it to a drain when the prompt settles.
//! Outside the window an idle session makes no request at all.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

use tokio::sync::Notify;

/// How long one sign of turn activity keeps usage polling on. A turn that
/// streams longer without a tool call still gets its usage from the drain.
const ACTIVE_WINDOW: Duration = Duration::from_secs(60);
/// How long usage keeps being polled after the turn settles or after a poll
/// saw new usage: OpenCode may persist a turn's last tokens a moment late.
const DRAIN_WINDOW: Duration = Duration::from_secs(3);

#[derive(Default)]
pub(in crate::domain::agents::opencode::acp) struct UsagePollWindow {
    until: Mutex<Option<Instant>>,
    /// Bumped by every signal, so a waiter tells a new one from the permit
    /// an older signal left in `wake`.
    signals: AtomicU64,
    wake: Notify,
}

impl UsagePollWindow {
    /// A prompt went out or a tool call moved: poll for the next minute.
    pub(in crate::domain::agents::opencode::acp) fn extend_activity(&self) {
        self.open_until(Instant::now() + ACTIVE_WINDOW, true);
    }

    /// The prompt settled (or the listener just started): drain briefly, so
    /// the turn's final usage still lands, then stop.
    pub(in crate::domain::agents::opencode::acp) fn settle(&self) {
        self.open_until(Instant::now() + DRAIN_WINDOW, false);
    }

    /// Poll briefly without cutting a turn already open: the listener
    /// starting (a resumed session reports the usage it holds), a poll that
    /// saw new usage, or a sub-agent finishing (the root may continue).
    pub(super) fn drain(&self, now: Instant) {
        self.open_until(now + DRAIN_WINDOW, true);
    }

    pub(super) fn is_open(&self, now: Instant) -> bool {
        self.lock().is_some_and(|until| now < until)
    }

    /// How long the window stays open from `now` (zero once closed).
    pub(super) fn remaining(&self, now: Instant) -> Duration {
        self.lock()
            .map_or(Duration::ZERO, |until| until.saturating_duration_since(now))
    }

    /// Resolves at the next activity or settle, including one signalled
    /// since the last wait.
    pub(super) async fn wait_for_activity(&self) {
        self.wake.notified().await;
    }

    /// The signal count, to compare in [`Self::signalled_within`].
    pub(super) fn mark(&self) -> u64 {
        self.signals.load(Ordering::Acquire)
    }

    /// Whether a signal newer than `mark` arrives within `pause`.
    pub(super) async fn signalled_within(&self, mark: u64, pause: Duration) -> bool {
        let deadline = tokio::time::Instant::now() + pause;
        while self.mark() == mark {
            tokio::select! {
                () = tokio::time::sleep_until(deadline) => return false,
                () = self.wake.notified() => {}
            }
        }
        true
    }

    /// `extend` keeps a later deadline already set; otherwise `deadline`
    /// replaces it (a settle shortens an active window to the drain).
    fn open_until(&self, deadline: Instant, extend: bool) {
        {
            let mut until = self.lock();
            *until = match *until {
                Some(current) if extend && current > deadline => Some(current),
                _ => Some(deadline),
            };
        }
        self.signals.fetch_add(1, Ordering::Release);
        self.wake.notify_one();
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Option<Instant>> {
        // The guarded value is a plain deadline: a panic elsewhere cannot
        // leave it inconsistent.
        self.until.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn closed_until_a_turn_shows_activity() {
        let window = UsagePollWindow::default();
        assert!(!window.is_open(Instant::now()));
        window.extend_activity();
        assert!(window.is_open(Instant::now()));
        assert!(window.is_open(Instant::now() + ACTIVE_WINDOW - Duration::from_secs(1)));
        assert!(!window.is_open(Instant::now() + ACTIVE_WINDOW + Duration::from_secs(1)));
    }

    #[test]
    fn remaining_counts_down_to_zero() {
        let window = UsagePollWindow::default();
        assert_eq!(window.remaining(Instant::now()), Duration::ZERO);
        window.settle();
        let now = Instant::now();
        assert!(window.remaining(now) <= DRAIN_WINDOW);
        assert!(window.remaining(now) > Duration::ZERO);
        assert_eq!(window.remaining(now + DRAIN_WINDOW), Duration::ZERO);
    }

    #[test]
    fn a_settled_turn_drains_then_closes() {
        let window = UsagePollWindow::default();
        window.extend_activity();
        window.settle();
        let now = Instant::now();
        assert!(window.is_open(now));
        assert!(!window.is_open(now + DRAIN_WINDOW + Duration::from_millis(10)));
    }

    #[test]
    fn new_usage_extends_the_drain_but_never_shortens_a_turn() {
        let window = UsagePollWindow::default();
        window.settle();
        let later = Instant::now() + Duration::from_secs(2);
        window.drain(later);
        assert!(window.is_open(later + DRAIN_WINDOW - Duration::from_millis(10)));

        let window = UsagePollWindow::default();
        window.extend_activity();
        window.drain(Instant::now());
        assert!(window.is_open(Instant::now() + ACTIVE_WINDOW - Duration::from_secs(1)));
    }

    #[tokio::test(start_paused = true)]
    async fn only_a_signal_after_the_mark_ends_a_pause() {
        let window = UsagePollWindow::default();
        // This signal's leftover permit must not cut the next pause short.
        window.settle();
        let mark = window.mark();
        let started = tokio::time::Instant::now();
        assert!(!window.signalled_within(mark, Duration::from_secs(2)).await);
        assert_eq!(started.elapsed(), Duration::from_secs(2));

        let mark = window.mark();
        let waiter = window.signalled_within(mark, Duration::from_secs(2));
        tokio::pin!(waiter);
        assert!(tokio::time::timeout(Duration::from_millis(10), &mut waiter)
            .await
            .is_err());
        window.extend_activity();
        assert!(waiter.await);
    }

    #[tokio::test]
    async fn activity_signalled_before_the_wait_is_not_lost() {
        let window = UsagePollWindow::default();
        window.extend_activity();
        tokio::time::timeout(Duration::from_secs(1), window.wait_for_activity())
            .await
            .expect("pending activity wakes the listener");
    }
}
