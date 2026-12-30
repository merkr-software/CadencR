//! What the readers of saved conversations share.

use std::path::Path;

pub use cadencr_agent_api::history::ImportedMessage;

use crate::adapter::{RuntimeError, SavedConversation};
use crate::runtime::{AUTO_NAME_USER_PROMPT_PREFIX, PR_TEXT_USER_PROMPT_PREFIX};

/// Maximum number of characters we keep in a derived provider-import title.
pub const DERIVED_TITLE_MAX_CHARS: usize = 80;

pub fn truncate_title(text: &str) -> String {
    let single_line: String = text.lines().next().unwrap_or("").trim().chars().collect();
    if single_line.chars().count() <= DERIVED_TITLE_MAX_CHARS {
        return single_line;
    }
    let prefix: String = single_line
        .chars()
        .take(DERIVED_TITLE_MAX_CHARS - 1)
        .collect();
    format!("{prefix}…")
}

/// The title shown for a conversation, whichever provider saved it.
pub fn display_title(conversation: &SavedConversation) -> String {
    conversation
        .title
        .as_deref()
        .map(|title| truncate_title(title.trim_start()))
        .filter(|title| !title.is_empty())
        .unwrap_or_else(|| {
            let prefix: String = conversation.session_id.chars().take(8).collect();
            format!("Session {prefix}")
        })
}

/// Whether `text` opens one of the runs Cadencr asks of the naming model. The
/// system prompt is user-editable, so only the fixed request identifies them.
pub fn is_naming_request(text: &str) -> bool {
    let text = text.trim_start();
    text.starts_with(AUTO_NAME_USER_PROMPT_PREFIX) || text.starts_with(PR_TEXT_USER_PROMPT_PREFIX)
}

pub(super) fn read_error(path: &Path, error: &std::io::Error) -> RuntimeError {
    RuntimeError::Generic(format!("read {}: {error}", path.display()))
}

/// Run a blocking read of saved conversations off the async threads.
pub(super) async fn read_blocking<T: Send + 'static>(
    read: impl FnOnce() -> Result<T, RuntimeError> + Send + 'static,
) -> Result<T, RuntimeError> {
    tokio::task::spawn_blocking(read)
        .await
        .map_err(|error| RuntimeError::Generic(format!("history read failed: {error}")))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cadencr_s_own_runs_are_recognised() {
        for prefix in [AUTO_NAME_USER_PROMPT_PREFIX, PR_TEXT_USER_PROMPT_PREFIX] {
            assert!(is_naming_request(&format!("\n{prefix} And so on.")));
        }
        assert!(!is_naming_request("Now write this pull request"));
    }

    #[test]
    fn a_title_is_one_short_line() {
        assert_eq!(truncate_title("hello"), "hello");
        assert_eq!(truncate_title("first\nsecond"), "first");
        let long = truncate_title(&"a".repeat(200));
        assert_eq!(long.chars().count(), DERIVED_TITLE_MAX_CHARS);
        assert!(long.ends_with('…'));
    }

    #[test]
    fn an_untitled_conversation_shows_its_id() {
        let titled = |title: Option<&str>| {
            display_title(
                &SavedConversation::builder("0123456789", "/repo")
                    .maybe_title(title)
                    .build(),
            )
        };
        assert_eq!(titled(Some("\n  Fix it\nnow")), "Fix it");
        assert_eq!(titled(Some("  ")), "Session 01234567");
        assert_eq!(titled(None), "Session 01234567");
    }
}
