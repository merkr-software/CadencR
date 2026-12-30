//! Conversations a provider's own CLI saved on this machine, which the host
//! can import into a project.

use std::path::{Path, PathBuf};

use async_trait::async_trait;

use super::RuntimeError;
use crate::history::ImportedMessage;

/// One saved conversation, described without reading its whole transcript.
#[derive(Debug, Clone, PartialEq, Eq, bon::Builder)]
pub struct SavedConversation {
    /// The id a session resumes with.
    #[builder(start_fn, into)]
    pub session_id: String,
    /// The folder the conversation ran in, as the provider recorded it.
    #[builder(start_fn, into)]
    pub cwd: PathBuf,
    #[builder(into)]
    pub title: Option<String>,
    #[builder(into)]
    pub model: Option<String>,
    /// Git branch the provider recorded, if any.
    #[builder(into)]
    pub branch: Option<String>,
    /// RFC 3339.
    #[builder(into)]
    pub started_at: Option<String>,
    /// RFC 3339, the last activity.
    #[builder(into)]
    pub updated_at: Option<String>,
}

/// A saved conversation with its messages, oldest first.
#[derive(Debug, Clone, PartialEq)]
pub struct SavedTranscript {
    pub conversation: SavedConversation,
    pub messages: Vec<ImportedMessage>,
}

/// Implemented by an adapter whose provider's saved conversations can be read.
#[async_trait]
pub trait ConversationHistorySource: Send + Sync {
    /// Whether this installation can list and read them. An installed plugin
    /// may not: the host then shows it as such, never as "no conversation".
    async fn is_supported(&self) -> Result<bool, RuntimeError> {
        Ok(true)
    }

    /// Top-level conversations that ran in one of `directories` (exact paths),
    /// without sub-agents, and without reading whole transcripts.
    async fn list_conversations(
        &self,
        directories: &[PathBuf],
    ) -> Result<Vec<SavedConversation>, RuntimeError>;

    /// One conversation with its messages; `None` when it does not exist or
    /// ran in another folder. `profile` is the provider profile the session
    /// runs under (none: the active one).
    async fn read_conversation(
        &self,
        profile: Option<&str>,
        cwd: &Path,
        session_id: &str,
    ) -> Result<Option<SavedTranscript>, RuntimeError>;
}
