//! Remember the controls of a newly delivered user message.
use std::time::Instant;

use crate::domain::agents::adapter::AgentRuntimeSession;
use crate::domain::agents::permission_modes::permission_mode_wire;
pub(in crate::domain::ws_session) use crate::domain::agents::selection::PromptedSelection;
use crate::domain::ws_session::runtime::{output::OutputTarget, SdkHandle};

impl SdkHandle {
    /// The controls the active session runs with.
    pub(in crate::domain::ws_session) fn prompted_selection(&self) -> PromptedSelection {
        PromptedSelection {
            provider: self.runtime_provider.clone(),
            model: self.desired_model.clone(),
            profile: self.spawned_claude_profile.clone(),
            thinking_effort: self.spawned_thinking_effort.clone(),
            fast_mode: self.config.fast_mode,
            permission_mode: self.turn_permission_mode().map(permission_mode_wire),
        }
    }
}

pub(in crate::domain::ws_session) struct DeliveredSelection {
    accepted: Instant,
    selection: PromptedSelection,
}

impl DeliveredSelection {
    /// The turn the session accepted can run with other controls than the prompted ones.
    pub(in crate::domain::ws_session) async fn accepted(
        mut selection: PromptedSelection,
        session: &dyn AgentRuntimeSession,
    ) -> Self {
        let accepted = Instant::now();
        if let Some(config) = session.delivered_turn_config().await {
            selection.model = config.model;
            selection.thinking_effort = config.thinking_effort;
            selection.fast_mode = config.fast_mode;
        }
        Self {
            accepted,
            selection,
        }
    }

    pub(in crate::domain::ws_session) async fn remember(
        self,
        (pool, session_id): (&sqlx::SqlitePool, i64),
        output: &impl OutputTarget,
        correlation_id: &str,
    ) {
        // Follow-ups release their runtime guard before writing. A different conversation
        // can finish saving a newer delivery in the meantime.
        static LAST_SAVED: tokio::sync::Mutex<Option<Instant>> =
            tokio::sync::Mutex::const_new(None);
        let mut last = LAST_SAVED.lock().await;
        if last.is_some_and(|time| time > self.accepted) {
            return;
        }
        let saved = match self.selection.without_spawned_mode(pool, session_id).await {
            Ok(selection) => selection.remember().await,
            Err(error) => Err(error),
        };
        match saved {
            Ok(()) => *last = Some(self.accepted),
            Err(error) => output.report_warning(
                "LAST_USED_MODEL_SAVE_FAILED",
                &format!("Couldn't remember the settings for new conversations: {error}"),
                correlation_id,
            ),
        }
    }
}
