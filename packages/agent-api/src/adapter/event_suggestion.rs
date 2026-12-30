use serde_json::json;

use super::event_types::{RuntimeEvent, RuntimeEventKind, RuntimeEventMetadata};

impl RuntimeEvent {
    /// What the provider suggests the user sends next, once the turn is over.
    pub fn prompt_suggested(session_id: Option<String>, text: String) -> Self {
        Self::new(
            RuntimeEventMetadata {
                session_id,
                raw: json!({ "type": "prompt_suggested" }),
                ..RuntimeEventMetadata::default()
            },
            RuntimeEventKind::PromptSuggested { text },
        )
    }

    pub fn prompt_suggestion(&self) -> Option<&str> {
        match &self.kind {
            RuntimeEventKind::PromptSuggested { text } => Some(text),
            _ => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_suggestion_stays_out_of_the_transcript_and_ends_no_turn() {
        let event = RuntimeEvent::prompt_suggested(Some("s".into()), "run the tests".into());
        assert_eq!(event.prompt_suggestion(), Some("run the tests"));
        assert_eq!(event.session_id(), Some("s"));
        assert!(event.is_operational_only());
        assert!(!event.is_result());

        let other = RuntimeEvent::new(RuntimeEventMetadata::default(), RuntimeEventKind::Other);
        assert_eq!(other.prompt_suggestion(), None);
    }
}
