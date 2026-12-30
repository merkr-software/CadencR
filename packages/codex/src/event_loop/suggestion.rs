//! Asking for the next message once a turn's end is told.

use std::sync::Arc;

use super::{EventLoop, NotificationState};

impl EventLoop {
    pub(super) async fn notification_then_suggestion(
        &self,
        method: String,
        params: serde_json::Value,
        state: &mut NotificationState,
    ) -> bool {
        let root = &self.turns.root_thread_id;
        let (suggestions, client) = (&self.suggestions, &self.client);
        let ended = suggestions.observe(client, &method, &params, root).await;
        if !self.notification(method, params, state).await {
            return false;
        }
        // An active goal goes on with a turn of its own, and a sub-agent still
        // at work holds back the turn's end.
        let at_rest = !self.goal.is_active() && state.lifecycle.children.is_empty();
        if let Some(turn) = ended.filter(|_| at_rest) {
            let events = self.tx.downgrade();
            let suggestions = Arc::clone(suggestions);
            tokio::spawn(suggestions.suggest(client.clone(), root.clone(), turn, events));
        }
        true
    }
}
