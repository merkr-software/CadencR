//! Where a prompt the person did not type came from.

use crate::domain::sessions::models::AgentMessageOrigin;
use crate::domain::ws_session::protocol::{PromptSendPayload, PromptSource};

/// `agent_message_origins.note` of a prompt holding the state of an
/// interactive `cadencr-ui` widget whose submit button the user pressed. The
/// desktop hides such a message (the locked widget shows the answers); the
/// prompt history and the usage counter leave it out.
pub(crate) const UI_SUBMISSION_NOTE: &str = "ui_submission";

/// The origin a prompt is stored and published with: none for a prompt the
/// person typed, `system_generated` for one Cadencr wrote from their action.
pub(crate) fn prompt_origin(payload: &PromptSendPayload) -> Option<AgentMessageOrigin> {
    let note = match payload.source? {
        PromptSource::UiSubmission => UI_SUBMISSION_NOTE,
    };
    Some(AgentMessageOrigin {
        origin_kind: "system_generated".to_string(),
        source_session_id: None,
        source_feature_id: None,
        source_project_id: None,
        source_message_id: None,
        note: Some(note.to_string()),
        created_at: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn payload(source: Option<PromptSource>) -> PromptSendPayload {
        let mut payload: PromptSendPayload =
            serde_json::from_value(serde_json::json!({ "session_id": "1", "text": "{}" })).unwrap();
        payload.source = source;
        payload
    }

    #[test]
    fn only_a_generated_prompt_has_an_origin() {
        assert_eq!(prompt_origin(&payload(None)), None);
        let origin = prompt_origin(&payload(Some(PromptSource::UiSubmission))).unwrap();
        assert_eq!(origin.origin_kind, "system_generated");
        assert_eq!(origin.note.as_deref(), Some(UI_SUBMISSION_NOTE));
        assert_eq!(origin.source_session_id, None);
    }
}
