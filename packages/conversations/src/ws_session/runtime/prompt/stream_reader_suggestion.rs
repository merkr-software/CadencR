//! The next message an agent suggests once its turn is over.

use axum::extract::ws::Message;
use tracing::{debug, warn};

use super::prompt_suggestions::prompt_suggestions_enabled;
use super::stream_reader_task::StreamReaderTask;
use crate::error::AppError;
use crate::prompt_queue::store::{has_pending, Pick};
use crate::ws_session::protocol::{SessionPromptSuggestionPayload, WsSessionEvent};

/// Far above a next message. The composer shows the start of a suggestion: it
/// must not put a page nobody read in the draft.
const MAX_CHARS: usize = 500;

impl StreamReaderTask {
    /// Offer `text` to every device viewing the conversation, unless it no
    /// longer answers its state. A lost suggestion costs nothing, a wrong one
    /// does: any doubt drops it.
    pub(super) async fn offer_prompt_suggestion(&self, text: &str) {
        let text = text.trim();
        if text.is_empty() || text.chars().count() > MAX_CHARS {
            return;
        }
        match self.awaits_a_prompt().await {
            Ok(true) => {}
            Ok(false) => {
                debug!(self.db_session_id, "dropped an outdated prompt suggestion");
                return;
            }
            Err(error) => {
                warn!(self.db_session_id, %error, "dropped a prompt suggestion");
                return;
            }
        }
        let event = WsSessionEvent::PromptSuggestion(SessionPromptSuggestionPayload {
            session_id: self.db_session_id.to_string(),
            text: text.to_string(),
        });
        match event.envelope() {
            Ok(envelope) => {
                self.publish(Message::Text(String::from(envelope).into()))
                    .await;
            }
            Err(error) => warn!(self.db_session_id, %error, "could not send a prompt suggestion"),
        }
    }

    /// The conversation is at rest: no turn, gate or background work (all
    /// busy states), no message waiting to go, and suggestions still wanted.
    async fn awaits_a_prompt(&self) -> Result<bool, AppError> {
        Ok(prompt_suggestions_enabled()?
            && !self.session_status_tx.is_busy(self.db_session_id)
            && !has_pending(&self.app_state.read_pool, self.db_session_id, Pick::Next).await?)
    }
}

#[cfg(test)]
mod tests {
    use super::super::stream_reader_idle::tests::{idle_task, reader_state};
    use super::*;
    use crate::session_status::PendingKind;
    use crate::ws_session::persistence::WsSessionPersistence;
    use crate::ws_session::protocol::WsEnvelope;
    use cadencr_agents::adapter::RuntimeEvent;
    use tokio::sync::mpsc;

    struct Conversation {
        task: StreamReaderTask,
        inbox: mpsc::UnboundedReceiver<Message>,
        _runtime: cadencr_agents::adapter::RuntimeSessionHandle,
    }

    impl Conversation {
        async fn at_rest(setting: &str) -> Self {
            let (task, runtime, _) = idle_task().await;
            cadencr_base::settings_store::global_set("prompt_suggestions_enabled", setting)
                .await
                .unwrap();
            let (viewer, inbox) = mpsc::unbounded_channel();
            task.feature_senders.register(task.feature_id, viewer).await;
            Self {
                task,
                inbox,
                _runtime: runtime,
            }
        }

        /// What the viewers receive once the agent suggests `text`.
        async fn suggest(&mut self, text: &str) -> Option<WsEnvelope> {
            let mut persistence = WsSessionPersistence::with_session_id(
                self.task.write_pool.clone(),
                self.task.feature_id,
                Some(self.task.db_session_id),
            );
            let event = RuntimeEvent::prompt_suggested(None, text.to_string());
            self.task
                .handle_runtime_event(&mut reader_state(), None, &mut persistence, event)
                .await;
            let message = self.inbox.try_recv().ok()?;
            assert!(self.inbox.try_recv().is_err(), "one message at most");
            Some(serde_json::from_str(message.to_text().unwrap()).unwrap())
        }
    }

    #[tokio::test]
    async fn a_suggestion_reaches_the_viewers_and_leaves_the_conversation_at_rest() {
        let mut conversation = Conversation::at_rest("true").await;

        let envelope = conversation.suggest("  run the tests\n").await.unwrap();

        assert_eq!(envelope.action, "prompt_suggestion");
        let id = conversation.task.db_session_id;
        assert_eq!(
            envelope.payload,
            serde_json::json!({ "session_id": id.to_string(), "text": "run the tests" })
        );
        assert!(!conversation.task.session_status_tx.is_busy(id));
        assert!(conversation.suggest("  ").await.is_none());
        let endless = "a".repeat(MAX_CHARS + 1);
        assert!(conversation.suggest(&endless).await.is_none());
    }

    #[tokio::test]
    async fn a_suggestion_is_dropped_when_switched_off_since_the_agent_started() {
        let mut conversation = Conversation::at_rest("false").await;
        assert!(conversation.suggest("run the tests").await.is_none());
    }

    #[tokio::test]
    async fn a_suggestion_is_dropped_once_a_turn_runs_or_waits_on_the_user() {
        let mut conversation = Conversation::at_rest("true").await;
        let id = conversation.task.db_session_id;
        let status = conversation.task.session_status_tx.clone();

        status.broadcast_running(id, 1);
        assert!(conversation.suggest("run the tests").await.is_none());
        status.broadcast_gate(id, 1, PendingKind::Question, "gate-1".into());
        assert!(conversation.suggest("run the tests").await.is_none());
        status.forget_session(id, 1);
        while conversation.inbox.try_recv().is_ok() {}
        assert!(conversation.suggest("run the tests").await.is_some());
    }

    #[tokio::test]
    async fn a_suggestion_is_dropped_when_a_message_already_waits_to_go() {
        let mut conversation = Conversation::at_rest("true").await;
        sqlx::query(
            "INSERT INTO agent_session_prompt_queue (session_id, content) VALUES (?, 'next')",
        )
        .bind(conversation.task.db_session_id)
        .execute(&conversation.task.write_pool)
        .await
        .unwrap();
        assert!(conversation.suggest("run the tests").await.is_none());
    }
}
