//! The asks waiting on the user, in memory, keyed by request id.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard};

use chrono::{DateTime, SecondsFormat, Utc};
use tokio::sync::{broadcast, oneshot};

use super::model::{UiAskCancelReason, UiAskDto, UiAskResult, UiAsksChangedEvent};
use crate::shared::discard::IgnoreClosed;

/// What an agent asks the user.
#[derive(Debug)]
pub struct NewUiAsk {
    pub session_id: i64,
    pub feature_id: i64,
    pub title: Option<String>,
    pub spec: serde_json::Value,
}

#[derive(Debug)]
struct PendingUiAsk {
    ask: NewUiAsk,
    created_at: DateTime<Utc>,
    /// Registration order, so asks raised in the same instant still list
    /// oldest first.
    seq: u64,
    answer: oneshot::Sender<UiAskResult>,
}

#[derive(Debug, Default)]
struct Asks {
    next_seq: u64,
    pending: HashMap<String, PendingUiAsk>,
}

/// No pending ask has that request id in that conversation (never raised,
/// already answered, or its agent stopped waiting).
#[derive(Debug, PartialEq, Eq)]
pub struct UiAskNotFound;

/// Process-wide registry of pending asks. Each entry belongs to the control
/// request waiting on it, through the [`UiAskTicket`] that removes it. Every
/// ask added or removed is announced on `subscribe()` with its conversation,
/// so each device lists the asks again: two asks can wait in one session
/// while it shows a single gate, which then does not change when one ends.
#[derive(Debug)]
pub struct UiAskRegistry {
    asks: Mutex<Asks>,
    changes: broadcast::Sender<UiAsksChangedEvent>,
}

impl Default for UiAskRegistry {
    fn default() -> Self {
        Self::new()
    }
}

impl UiAskRegistry {
    pub fn new() -> Self {
        let (changes, _) = broadcast::channel(32);
        Self {
            asks: Mutex::new(Asks::default()),
            changes,
        }
    }

    /// Every change to the pending asks, as the conversation it concerns.
    pub fn subscribe(&self) -> broadcast::Receiver<UiAsksChangedEvent> {
        self.changes.subscribe()
    }

    fn notify(&self, feature_id: i64) {
        // No subscriber is fine: no device is connected right now.
        self.changes
            .send(UiAsksChangedEvent { feature_id })
            .ignore_closed();
    }

    /// Record `ask` under a fresh request id. The receiver gets the user's
    /// answer; dropping the ticket withdraws the ask.
    pub fn register(
        self: &Arc<Self>,
        ask: NewUiAsk,
    ) -> (UiAskTicket, oneshot::Receiver<UiAskResult>) {
        let request_id = uuid::Uuid::new_v4().to_string();
        let session_id = ask.session_id;
        let feature_id = ask.feature_id;
        let (answer, receiver) = oneshot::channel();
        let mut asks = self.lock();
        let seq = asks.next_seq;
        asks.next_seq += 1;
        asks.pending.insert(
            request_id.clone(),
            PendingUiAsk {
                ask,
                created_at: Utc::now(),
                seq,
                answer,
            },
        );
        drop(asks);
        self.notify(feature_id);
        let ticket = UiAskTicket {
            registry: Arc::clone(self),
            request_id,
            session_id,
        };
        (ticket, receiver)
    }

    /// The asks pending in `feature_id`, oldest first.
    pub fn pending_for_feature(&self, feature_id: i64) -> Vec<UiAskDto> {
        let asks = self.lock();
        let mut pending: Vec<(&String, &PendingUiAsk)> = asks
            .pending
            .iter()
            .filter(|(_, pending)| pending.ask.feature_id == feature_id)
            .collect();
        pending.sort_by_key(|(_, pending)| pending.seq);
        pending
            .into_iter()
            .map(|(request_id, pending)| UiAskDto {
                request_id: request_id.clone(),
                session_id: pending.ask.session_id,
                title: pending.ask.title.clone(),
                spec: pending.ask.spec.clone(),
                created_at: pending
                    .created_at
                    .to_rfc3339_opts(SecondsFormat::Millis, true),
            })
            .collect()
    }

    /// The request id of the oldest ask still pending in `session_id`: the one
    /// its session shows once a newer ask closes.
    pub fn oldest_in_session(&self, session_id: i64) -> Option<String> {
        self.lock()
            .pending
            .iter()
            .filter(|(_, pending)| pending.ask.session_id == session_id)
            .min_by_key(|(_, pending)| pending.seq)
            .map(|(request_id, _)| request_id.clone())
    }

    /// End every ask pending in `session_id` with `cancelled` and `reason`,
    /// so each waiting agent's call returns at once. Returns how many agents
    /// were still waiting.
    pub fn cancel_session(&self, session_id: i64, reason: UiAskCancelReason) -> usize {
        let cancelled = {
            let mut asks = self.lock();
            let (cancelled, kept): (HashMap<_, _>, HashMap<_, _>) =
                std::mem::take(&mut asks.pending)
                    .into_iter()
                    .partition(|(_, pending)| pending.ask.session_id == session_id);
            asks.pending = kept;
            cancelled
        };
        if let Some(pending) = cancelled.values().next() {
            self.notify(pending.ask.feature_id);
        }
        // A waiter that left between its last poll and its ticket's drop
        // gets nothing, as for an answer.
        cancelled
            .into_values()
            .map(|pending| pending.answer.send(UiAskResult::cancelled(reason)))
            .filter(Result::is_ok)
            .count()
    }

    /// The person wrote to the agent instead of answering the widgets it
    /// waits on in `project_ask_ui`: each call returns `cancelled`/`user` and
    /// the agent reads the prompt next. The call would otherwise hold it (a
    /// steer reaches the agent only once its tool call returns) until the
    /// ask times out.
    pub fn supersede_with_prompt(&self, session_id: i64) {
        let cancelled = self.cancel_session(session_id, UiAskCancelReason::User);
        if cancelled > 0 {
            tracing::info!(
                session_id,
                cancelled,
                "a user prompt cancelled the interactive asks it supersedes"
            );
        }
    }

    /// Hand `result` to the agent waiting on `request_id`, which must belong
    /// to `feature_id`. The first answer wins: the ask is gone afterwards.
    pub fn answer(
        &self,
        feature_id: i64,
        request_id: &str,
        result: UiAskResult,
    ) -> Result<(), UiAskNotFound> {
        let pending = {
            let mut asks = self.lock();
            match asks.pending.get(request_id) {
                Some(pending) if pending.ask.feature_id == feature_id => {
                    asks.pending.remove(request_id)
                }
                _ => None,
            }
        }
        .ok_or(UiAskNotFound)?;
        self.notify(feature_id);
        // The waiter left between its last poll and its ticket's drop: the
        // answer reaches nobody, so it is not reported as delivered.
        pending.answer.send(result).map_err(|_| UiAskNotFound)
    }

    fn withdraw(&self, request_id: &str) {
        let removed = self.lock().pending.remove(request_id);
        if let Some(pending) = removed {
            self.notify(pending.ask.feature_id);
        }
    }

    fn lock(&self) -> MutexGuard<'_, Asks> {
        // Plain data changed in single steps: a panic elsewhere cannot leave
        // it half-written.
        self.asks
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

/// The waiting side of one ask. Dropping it withdraws the ask, so an agent
/// whose tool call was cancelled leaves nothing behind.
#[derive(Debug)]
pub struct UiAskTicket {
    registry: Arc<UiAskRegistry>,
    request_id: String,
    session_id: i64,
}

impl UiAskTicket {
    pub fn request_id(&self) -> &str {
        &self.request_id
    }

    /// Withdraw the ask now, idempotent, and name the oldest ask still
    /// pending in its session: the one its session shows in its place.
    pub fn withdraw_for_next(&self) -> Option<String> {
        self.withdraw();
        self.registry.oldest_in_session(self.session_id)
    }

    /// Withdraw the ask now; idempotent.
    pub fn withdraw(&self) {
        self.registry.withdraw(&self.request_id);
    }
}

impl Drop for UiAskTicket {
    fn drop(&mut self) {
        self.withdraw();
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::domain::ui_asks::model::UiAskCancelReason;

    fn ask(session_id: i64, feature_id: i64, title: &str) -> NewUiAsk {
        NewUiAsk {
            session_id,
            feature_id,
            title: Some(title.to_string()),
            spec: json!({ "root": "main", "elements": {} }),
        }
    }

    fn submitted(button: &str) -> UiAskResult {
        UiAskResult::Submitted {
            button: Some(button.to_string()),
            values: None,
        }
    }

    #[tokio::test]
    async fn an_answer_reaches_the_waiter_once() {
        let registry = Arc::new(UiAskRegistry::new());
        let (ticket, receiver) = registry.register(ask(7, 1, "Pick"));
        let request_id = ticket.request_id().to_string();

        assert_eq!(registry.answer(1, &request_id, submitted("a")), Ok(()));
        assert_eq!(receiver.await.unwrap(), submitted("a"));
        assert_eq!(
            registry.answer(1, &request_id, submitted("b")),
            Err(UiAskNotFound)
        );
        assert!(registry.pending_for_feature(1).is_empty());
    }

    #[tokio::test]
    async fn a_user_cancel_is_an_answer_too() {
        let registry = Arc::new(UiAskRegistry::new());
        let (ticket, receiver) = registry.register(ask(7, 1, "Pick"));
        let cancelled = UiAskResult::cancelled(UiAskCancelReason::User);

        assert_eq!(
            registry.answer(1, ticket.request_id(), cancelled.clone()),
            Ok(())
        );
        assert_eq!(receiver.await.unwrap(), cancelled);
    }

    #[test]
    fn another_conversation_can_neither_see_nor_answer_an_ask() {
        let registry = Arc::new(UiAskRegistry::new());
        let (ticket, _receiver) = registry.register(ask(7, 1, "Pick"));

        assert!(registry.pending_for_feature(2).is_empty());
        assert_eq!(
            registry.answer(2, ticket.request_id(), submitted("a")),
            Err(UiAskNotFound)
        );
        assert_eq!(
            registry.answer(1, "unknown", submitted("a")),
            Err(UiAskNotFound)
        );
        // Still pending for its own conversation.
        assert_eq!(registry.pending_for_feature(1).len(), 1);
    }

    #[test]
    fn dropping_the_ticket_withdraws_the_ask() {
        let registry = Arc::new(UiAskRegistry::new());
        let (ticket, _receiver) = registry.register(ask(7, 1, "Pick"));
        let request_id = ticket.request_id().to_string();

        drop(ticket);

        assert!(registry.pending_for_feature(1).is_empty());
        assert_eq!(
            registry.answer(1, &request_id, submitted("a")),
            Err(UiAskNotFound)
        );
    }

    #[test]
    fn an_answer_nobody_waits_for_is_not_delivered() {
        let registry = Arc::new(UiAskRegistry::new());
        let (ticket, receiver) = registry.register(ask(7, 1, "Pick"));
        drop(receiver);

        assert_eq!(
            registry.answer(1, ticket.request_id(), submitted("a")),
            Err(UiAskNotFound)
        );
    }

    #[test]
    fn closing_an_ask_names_the_oldest_left_in_its_session() {
        let registry = Arc::new(UiAskRegistry::new());
        let (first, _first_rx) = registry.register(ask(7, 1, "First"));
        let (_other, _other_rx) = registry.register(ask(8, 1, "Other session"));
        let (second, _second_rx) = registry.register(ask(7, 1, "Second"));
        let (third, _third_rx) = registry.register(ask(7, 1, "Third"));

        assert_eq!(
            registry.oldest_in_session(7).as_deref(),
            Some(first.request_id())
        );
        assert_eq!(
            third.withdraw_for_next().as_deref(),
            Some(first.request_id())
        );
        assert_eq!(
            first.withdraw_for_next().as_deref(),
            Some(second.request_id())
        );
        assert_eq!(second.withdraw_for_next(), None);
        assert_eq!(registry.oldest_in_session(7), None);
        assert!(registry.oldest_in_session(8).is_some());
    }

    #[tokio::test]
    async fn cancelling_a_session_ends_only_its_asks() {
        let registry = Arc::new(UiAskRegistry::new());
        let (first, first_rx) = registry.register(ask(7, 1, "First"));
        let (second, second_rx) = registry.register(ask(7, 1, "Second"));
        let (other, mut other_rx) = registry.register(ask(8, 1, "Other session"));
        let (_gone, gone_rx) = registry.register(ask(7, 1, "Abandoned"));
        drop(gone_rx);

        let cancelled = registry.cancel_session(7, UiAskCancelReason::User);

        assert_eq!(cancelled, 2, "the abandoned ask reached nobody");
        for receiver in [first_rx, second_rx] {
            assert_eq!(
                receiver.await.unwrap(),
                UiAskResult::cancelled(UiAskCancelReason::User)
            );
        }
        assert!(other_rx.try_recv().is_err(), "another session's ask waits");
        let listed = registry.pending_for_feature(1);
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].request_id, other.request_id());
        assert_eq!(
            registry.answer(1, first.request_id(), submitted("a")),
            Err(UiAskNotFound)
        );
        assert_eq!(second.withdraw_for_next(), None);
        assert_eq!(registry.cancel_session(7, UiAskCancelReason::User), 0);
    }

    #[test]
    fn every_ask_raised_or_ended_is_announced_with_its_conversation() {
        let registry = Arc::new(UiAskRegistry::new());
        let mut changes = registry.subscribe();
        let mut announced = || {
            let mut features = Vec::new();
            while let Ok(event) = changes.try_recv() {
                features.push(event.feature_id);
            }
            features
        };

        let (answered, _answered_rx) = registry.register(ask(7, 1, "Answered"));
        let (withdrawn, _withdrawn_rx) = registry.register(ask(8, 2, "Withdrawn"));
        let (_cancelled, _cancelled_rx) = registry.register(ask(9, 3, "Cancelled"));
        assert_eq!(announced(), vec![1, 2, 3]);

        assert_eq!(
            registry.answer(1, answered.request_id(), submitted("a")),
            Ok(())
        );
        withdrawn.withdraw();
        registry.supersede_with_prompt(9);
        assert_eq!(announced(), vec![1, 2, 3]);

        // Ending an ask already gone says nothing new.
        drop(answered);
        drop(withdrawn);
        assert_eq!(registry.cancel_session(9, UiAskCancelReason::User), 0);
        assert_eq!(announced(), Vec::<i64>::new());
    }

    #[test]
    fn pending_asks_list_oldest_first_with_their_spec() {
        let registry = Arc::new(UiAskRegistry::new());
        let (first, _first_rx) = registry.register(ask(7, 1, "First"));
        let (_other, _other_rx) = registry.register(ask(9, 2, "Elsewhere"));
        let (second, _second_rx) = registry.register(ask(8, 1, "Second"));

        let listed = registry.pending_for_feature(1);

        assert_eq!(listed.len(), 2);
        assert_eq!(listed[0].request_id, first.request_id());
        assert_eq!(listed[0].session_id, 7);
        assert_eq!(listed[0].title.as_deref(), Some("First"));
        assert_eq!(listed[0].spec["root"], "main");
        assert!(DateTime::parse_from_rfc3339(&listed[0].created_at).is_ok());
        assert_eq!(listed[1].request_id, second.request_id());
    }
}
