//! How long, and on what, an agent's `project_ask_ui` call waits.

use std::time::Duration;

use tokio::sync::{broadcast, oneshot};

use super::model::{UiAskCancelReason, UiAskResult};
use crate::domain::session_status::{AgentStatus, SessionStatusBroadcaster, SessionStatusEvent};

/// How long an ask waits for the user before the agent gets `timeout`.
pub(crate) const UI_ASK_TIMEOUT: Duration = Duration::from_secs(30 * 60);

/// Wait for the user's answer, the end of `session_id`'s turn (the agent was
/// stopped: `interrupted`) or `timeout`, whichever comes first. `status` must
/// be subscribed before the ask was shown, so a turn ending at once is seen.
pub(crate) async fn wait_for_answer(
    answer: oneshot::Receiver<UiAskResult>,
    mut status: broadcast::Receiver<SessionStatusEvent>,
    broadcaster: &SessionStatusBroadcaster,
    session_id: i64,
    timeout: Duration,
) -> UiAskResult {
    tokio::select! {
        answered = answer => answered.unwrap_or_else(|_| {
            // Only the waiter's own ticket withdraws an ask without
            // answering it, after this returns; were it to happen sooner,
            // no answer can come any more.
            UiAskResult::cancelled(UiAskCancelReason::Interrupted)
        }),
        () = turn_ended(&mut status, broadcaster, session_id) => {
            UiAskResult::cancelled(UiAskCancelReason::Interrupted)
        }
        () = tokio::time::sleep(timeout) => UiAskResult::cancelled(UiAskCancelReason::Timeout),
    }
}

/// Resolves once `session_id` goes idle.
async fn turn_ended(
    status: &mut broadcast::Receiver<SessionStatusEvent>,
    broadcaster: &SessionStatusBroadcaster,
    session_id: i64,
) {
    loop {
        match status.recv().await {
            Ok(event) if event.session_id == session_id && event.status == AgentStatus::Idle => {
                return;
            }
            Ok(_) => {}
            // Events were missed: the live book still knows whether the
            // session works (the ask's own gate keeps it busy).
            Err(broadcast::error::RecvError::Lagged(_)) => {
                if !broadcaster.is_busy(session_id) {
                    return;
                }
            }
            // The broadcaster lives as long as the service: nothing more
            // will be said, so only the answer or the timeout can end it.
            Err(broadcast::error::RecvError::Closed) => std::future::pending::<()>().await,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::session_status::PendingKind;

    fn broadcaster(capacity: usize) -> SessionStatusBroadcaster {
        let (tx, _) = broadcast::channel(capacity);
        SessionStatusBroadcaster::new(tx)
    }

    fn submitted() -> UiAskResult {
        UiAskResult::Submitted {
            button: Some("ok".into()),
            values: None,
        }
    }

    #[tokio::test]
    async fn the_answer_ends_the_wait() {
        let status = broadcaster(16);
        let (tx, rx) = oneshot::channel();
        tx.send(submitted()).unwrap();

        let result = wait_for_answer(rx, status.subscribe(), &status, 7, UI_ASK_TIMEOUT).await;

        assert_eq!(result, submitted());
    }

    #[tokio::test]
    async fn the_turn_ending_interrupts_the_wait() {
        let status = broadcaster(16);
        let (_tx, rx) = oneshot::channel();
        let receiver = status.subscribe();
        status.broadcast_gate(7, 1, PendingKind::Question, "ask".into());
        // Another session going idle does not end this one's ask.
        status.broadcast_running(9, 1);
        status.broadcast(9, 1, AgentStatus::Idle, None);
        status.broadcast(7, 1, AgentStatus::Idle, None);

        let result = wait_for_answer(rx, receiver, &status, 7, UI_ASK_TIMEOUT).await;

        assert_eq!(
            result,
            UiAskResult::cancelled(UiAskCancelReason::Interrupted)
        );
    }

    #[tokio::test]
    async fn nobody_answering_times_out() {
        let status = broadcaster(16);
        let (_tx, rx) = oneshot::channel();
        status.broadcast_gate(7, 1, PendingKind::Question, "ask".into());

        let result = wait_for_answer(
            rx,
            status.subscribe(),
            &status,
            7,
            Duration::from_millis(20),
        )
        .await;

        assert_eq!(result, UiAskResult::cancelled(UiAskCancelReason::Timeout));
    }

    #[tokio::test]
    async fn missed_events_fall_back_to_the_live_book() {
        let status = broadcaster(1);
        let (_tx, rx) = oneshot::channel();
        let receiver = status.subscribe();
        status.broadcast_gate(7, 1, PendingKind::Question, "ask".into());
        status.broadcast(7, 1, AgentStatus::Idle, None);
        // Overflows the one-slot channel: the idle event above is lost.
        status.broadcast_running(9, 1);

        let result = wait_for_answer(rx, receiver, &status, 7, UI_ASK_TIMEOUT).await;

        assert_eq!(
            result,
            UiAskResult::cancelled(UiAskCancelReason::Interrupted)
        );
    }

    #[tokio::test]
    async fn missed_events_keep_waiting_while_the_session_works() {
        let status = broadcaster(1);
        let (_tx, rx) = oneshot::channel();
        let receiver = status.subscribe();
        status.broadcast_gate(7, 1, PendingKind::Question, "ask".into());
        status.broadcast_running(9, 1);
        status.broadcast_running(10, 1);

        let result = wait_for_answer(rx, receiver, &status, 7, Duration::from_millis(20)).await;

        assert_eq!(result, UiAskResult::cancelled(UiAskCancelReason::Timeout));
    }
}
