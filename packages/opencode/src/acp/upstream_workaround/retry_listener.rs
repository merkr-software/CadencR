//! Model requests OpenCode is retrying. `opencode acp` retries a failed request
//! several times, waiting as long as the provider asks (hours, for a usage
//! limit), and sends nothing meanwhile, so the turn looks frozen; its HTTP
//! backend knows the attempt and the provider's message. The ACP event loop
//! shows it as a degraded stream, like Claude's `api_retry` and Codex's
//! `willRetry`, until the agent's next output.

use std::sync::Arc;
use std::time::{Duration, Instant};

use opencode_sdk_rs::{ActiveSession, OpenCodeClient, SessionRetry};
use tokio::sync::watch;

use super::usage_window::UsagePollWindow;

/// An attempt in flight reads as ordinary work, and most fail within moments:
/// only one that lasts this long is taken for going through.
const ATTEMPT_GRACE: Duration = Duration::from_secs(3);

/// Advice of the JavaScript runtime to its developers, appended to a lost
/// connection.
const RUNTIME_ADVICE: &str = " For more information, pass `verbose: true`";

/// What the root session did when the server last answered.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub(super) struct RootActivity {
    pub(super) working: bool,
    pub(super) retrying: bool,
}

struct Shown {
    session: ActiveSession,
    /// Since when its session no longer waits.
    over_since: Option<Instant>,
}

#[derive(bon::Builder)]
pub(super) struct RetryListener {
    client: OpenCodeClient,
    directory: String,
    root_session_id: String,
    /// The reason on display, read by the ACP event loop.
    retries: watch::Sender<Option<String>>,
    usage_window: Arc<UsagePollWindow>,
    #[builder(skip)]
    root: RootActivity,
    #[builder(skip)]
    shown: Option<Shown>,
}

impl RetryListener {
    /// Reads the sessions' statuses while a turn is `expected` or the root was
    /// last seen working. `holds_turn` tells the sub-agents the root waits on
    /// from those running in the background.
    pub(super) async fn follow(
        &mut self,
        expected: bool,
        holds_turn: impl Fn(&str) -> bool,
    ) -> RootActivity {
        if expected || self.root.working {
            let was_retrying = self.root.retrying;
            self.poll(holds_turn).await;
            if was_retrying && !self.root.retrying {
                // Tokens move again, maybe long after the window closed.
                self.usage_window.drain(Instant::now());
            }
        }
        self.root
    }

    async fn poll(&mut self, holds_turn: impl Fn(&str) -> bool) {
        let sessions = self
            .client
            .list_active_sessions(Some(&self.directory))
            .await;
        match sessions {
            Ok(sessions) => self.observe(&sessions, holds_turn, Instant::now()),
            // Nothing learned: neither a recovery nor the turn's end.
            Err(error) => {
                tracing::debug!(%error, "OpenCode retry listener: status request failed")
            }
        }
    }

    fn observe(
        &mut self,
        sessions: &[ActiveSession],
        holds_turn: impl Fn(&str) -> bool,
        now: Instant,
    ) {
        let root = sessions
            .iter()
            .find(|session| session.session_id == self.root_session_id);
        self.root = RootActivity {
            working: root.is_some(),
            retrying: root.is_some_and(|session| session.retry.is_some()),
        };
        let waiting = root
            .into_iter()
            .chain(
                sessions
                    .iter()
                    .filter(|child| holds_turn(&child.session_id)),
            )
            .find_map(|session| Some((session, session.retry.as_ref()?)));
        if let Some((session, retry)) = waiting {
            let on_display = self
                .shown
                .as_ref()
                .is_some_and(|shown| shown.over_since.is_none() && shown.session == *session);
            if !on_display {
                self.retries.send_replace(Some(retry_reason(retry)));
                self.shown = Some(Shown {
                    session: session.clone(),
                    over_since: None,
                });
            }
        } else if let Some(shown) = &mut self.shown {
            let since = *shown.over_since.get_or_insert(now);
            let ended = !sessions
                .iter()
                .any(|session| session.session_id == shown.session.session_id);
            if ended || now.duration_since(since) >= ATTEMPT_GRACE {
                self.retries.send_replace(None);
                self.shown = None;
            }
        }
    }
}

fn retry_reason(retry: &SessionRetry) -> String {
    let message = retry
        .message
        .split_once(RUNTIME_ADVICE)
        .map_or(retry.message.as_str(), |(message, _)| message)
        .trim()
        .trim_end_matches('.');
    format!(
        "OpenCode is retrying: {message} (attempt {})",
        retry.attempt
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    const LIMITED: &str = "Rate limit reached for gpt-x. Please try again in 20s.";

    struct Watched {
        listener: RetryListener,
        reasons: watch::Receiver<Option<String>>,
        now: Instant,
    }

    impl Watched {
        fn new() -> Self {
            let (retries, reasons) = watch::channel(None);
            let listener = RetryListener::builder()
                .client(OpenCodeClient::new(1))
                .directory("/repo".into())
                .root_session_id("root".into())
                .retries(retries)
                .usage_window(Arc::default())
                .build();
            Self {
                listener,
                reasons,
                now: Instant::now(),
            }
        }

        /// What the event loop is told, if anything, `after` the last statuses.
        fn see(&mut self, after: Duration, sessions: &[ActiveSession]) -> Option<Option<String>> {
            self.now += after;
            self.listener
                .observe(sessions, |child| child == "child", self.now);
            let told = self.reasons.has_changed().unwrap();
            told.then(|| self.reasons.borrow_and_update().clone())
        }
    }

    fn busy(session: &str) -> ActiveSession {
        ActiveSession {
            session_id: session.into(),
            retry: None,
        }
    }

    fn retry(session: &str, attempt: u64, message: &str) -> ActiveSession {
        ActiveSession {
            session_id: session.into(),
            retry: Some(SessionRetry {
                attempt,
                message: message.into(),
            }),
        }
    }

    fn told(reason: &str) -> Option<Option<String>> {
        Some(Some(format!("OpenCode is retrying: {reason}")))
    }

    #[test]
    fn an_attempt_in_flight_is_no_recovery_until_it_lasts() {
        let soon = Duration::from_secs(1);
        let first = "Rate limit reached for gpt-x. Please try again in 20s (attempt 1)";
        let second = "Rate limit reached for gpt-x. Please try again in 20s (attempt 2)";
        let mut watched = Watched::new();
        assert_eq!(watched.see(soon, &[busy("root")]), None);
        assert_eq!(watched.see(soon, &[retry("root", 1, LIMITED)]), told(first));
        assert_eq!(watched.see(soon, &[retry("root", 1, LIMITED)]), None);
        assert_eq!(watched.see(soon, &[busy("root")]), None);
        assert_eq!(
            watched.see(soon, &[retry("root", 2, LIMITED)]),
            told(second)
        );
        assert_eq!(watched.see(soon, &[busy("root")]), None);
        assert_eq!(watched.see(ATTEMPT_GRACE, &[busy("root")]), Some(None));
        assert_eq!(watched.see(ATTEMPT_GRACE, &[busy("root")]), None);
    }

    #[test]
    fn the_same_failure_after_some_work_is_told_again() {
        let mut watched = Watched::new();
        let limited = retry("root", 1, "Overloaded");
        let soon = Duration::from_secs(1);
        assert!(watched.see(soon, std::slice::from_ref(&limited)).is_some());
        // The event loop may have cleared it on the output in between.
        assert_eq!(watched.see(soon, &[busy("root")]), None);
        assert_eq!(
            watched.see(soon, &[limited]),
            told("Overloaded (attempt 1)")
        );
    }

    #[test]
    fn the_end_of_the_turn_ends_its_retry_at_once() {
        let mut watched = Watched::new();
        watched.see(Duration::ZERO, &[retry("root", 5, "Overloaded")]);
        assert_eq!(watched.see(Duration::ZERO, &[]), Some(None));
        assert_eq!(watched.listener.root, RootActivity::default());
    }

    #[test]
    fn a_lost_connection_reads_without_the_runtime_s_advice() {
        let message = "Cannot connect to API: ECONNRESET: The socket connection was closed \
                       unexpectedly. For more information, pass `verbose: true` in the second \
                       argument to fetch()";
        assert_eq!(
            Watched::new().see(Duration::ZERO, &[retry("root", 3, message)]),
            told(
                "Cannot connect to API: ECONNRESET: The socket connection was closed \
                 unexpectedly (attempt 3)"
            )
        );
    }

    #[test]
    fn only_a_sub_agent_the_root_waits_on_speaks_for_the_turn() {
        let mut watched = Watched::new();
        let background = [busy("root"), retry("background", 1, "Overloaded")];
        assert_eq!(watched.see(Duration::ZERO, &background), None);

        let child = retry("child", 4, "from the child");
        assert_eq!(
            watched.see(Duration::ZERO, &[child.clone(), busy("root")]),
            told("from the child (attempt 4)")
        );
        assert!(!watched.listener.root.retrying, "the root itself works");
        assert_eq!(
            watched.see(Duration::ZERO, &[child, retry("root", 1, "from the root")]),
            told("from the root (attempt 1)")
        );
    }
}
