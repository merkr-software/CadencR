//! The user's choice to be shown a suggested next message. A suggestion may
//! cost a model call, so an agent only makes one when the switch is on.

use tracing::warn;

use crate::error::AppError;
use cadencr_agents::adapter::RuntimeSessionHandle;
use cadencr_projects::workspace::repository::setting_disabled_by_default;

const PROMPT_SUGGESTIONS_SETTING_KEY: &str = "prompt_suggestions_enabled";

pub(super) fn prompt_suggestions_enabled() -> Result<bool, AppError> {
    setting_disabled_by_default(PROMPT_SUGGESTIONS_SETTING_KEY)
}

/// The choice for a runtime started for something else than a prompt, which an
/// unreadable setting must not stop: the next prompt reports the failure.
pub(in crate::ws_session) fn prompt_suggestions_or_off() -> bool {
    prompt_suggestions_enabled().unwrap_or_else(|error| {
        warn!(%error, "could not read the prompt suggestions setting; starting without");
        false
    })
}

/// Whether `runtime` was started under the other choice. Providers fix it at
/// launch, so the next prompt respawns the runtime to apply it. Unreadable
/// settings keep the runtime: its spawn path reports them.
pub(super) async fn suggestion_choice_changed(runtime: &RuntimeSessionHandle) -> bool {
    let Some(started_with) = runtime.read().await.prompt_suggestions() else {
        return false;
    };
    prompt_suggestions_enabled()
        .inspect_err(|error| {
            warn!(%error, "could not read the prompt suggestions setting; keeping the runtime");
        })
        .is_ok_and(|wanted| wanted != started_with)
}
