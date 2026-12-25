//! What a conversation tells about its account's usage limits: live figures
//! from its agent, and turns that ended, some of them on a spent limit.

use tracing::warn;

use super::stream_reader_task::StreamReaderTask;
use super::stream_reader_turn_state::StreamTurnState;
use crate::domain::agents::adapter::{QuotaSnapshot, RuntimeEvent};
use crate::domain::quotas::{after_turn, EndedTurn, QuotaAccount};

/// The error code of a failed turn, from its error event or its result.
pub(super) fn failure_code(turn: &StreamTurnState, result: &RuntimeEvent) -> Option<String> {
    turn.provider_error_code()
        .map(ToOwned::to_owned)
        .or_else(|| result.result_error().map(|error| error.code.clone()))
}

impl StreamReaderTask {
    pub(super) async fn record_quota_update(&self, update: &QuotaSnapshot) {
        let profile = self.running_profile().await;
        match QuotaAccount::resolve(&self.runtime_provider, profile.as_deref()) {
            Ok((account, _)) => self.app_state.quotas.update(&account, update),
            Err(error) => {
                warn!(self.db_session_id, %error, "dropped a usage limit update: unknown account");
            }
        }
    }

    pub(super) async fn check_quota_after_turn(&self, failure: Option<Option<String>>) {
        after_turn(
            &self.app_state,
            EndedTurn {
                provider: self.runtime_provider.clone(),
                profile: self.running_profile().await,
                feature_id: self.feature_id,
                session_id: self.db_session_id,
                failure,
            },
        );
    }

    /// The profile the running agent was started with: the conversation may
    /// already have another selected for its next turn.
    async fn running_profile(&self) -> Option<String> {
        let sessions = self.sdk_sessions.lock().await;
        let handle = sessions.get(&self.db_session_id)?;
        handle
            .spawned_claude_profile
            .clone()
            .or_else(|| handle.config.claude_profile.clone())
    }
}
