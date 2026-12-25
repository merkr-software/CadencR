//! What a conversation's agent tells of the goal it works towards.

use tracing::warn;

use super::stream_reader_task::StreamReaderTask;
use crate::domain::agents::adapter::{RuntimeEvent, RuntimeGoal};
use crate::domain::goals;

impl StreamReaderTask {
    pub(super) async fn record_goal_update(
        &self,
        known_session: Option<&str>,
        event: &RuntimeEvent,
        goal: Option<&RuntimeGoal>,
    ) {
        let Some(runtime_session) = event.session_id().or(known_session) else {
            warn!(
                self.db_session_id,
                "dropped a goal of an unnamed conversation"
            );
            return;
        };
        let recorded =
            goals::record(&self.app_state, self.db_session_id, runtime_session, goal).await;
        if let Err(error) = recorded {
            warn!(self.db_session_id, %error, "could not store the conversation's goal");
        }
    }
}
