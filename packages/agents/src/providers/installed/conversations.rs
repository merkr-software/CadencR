//! The conversations a provider's native agent saved, read for the importer.
//!
//! Two sources, in this order:
//!
//! - the optional `conversations` command, for a package whose
//!   `host-integration` declares `conversationHistory` ([`command`]);
//! - standard ACP, for a connector that advertises both
//!   `sessionCapabilities.list` and `loadSession` ([`acp`]).
//!
//! A package with neither does not support import. Knowing the second takes a
//! launch of the connector: it happens when the import screen asks, never at
//! startup nor in a passive read, and once per installation ([`support`]).
//! See `docs/PROVIDER_SPEC/PROVIDER_PACKAGE.md#conversations-command`.

mod acp;
mod command;
mod stream;
mod support;
mod validate;

use std::path::{Path, PathBuf};

use super::host_integration::HostIntegration;
use super::installation::LocalExecutable;
use crate::adapter::{RuntimeError, SavedConversation, SavedTranscript};

use acp::AcpHistory;
use command::ConversationsCommand;
pub use support::ConversationSupport;

pub(super) use command::{conversations_args, parse_list, parse_missing};

/// Where one installation's conversations are read.
pub(super) enum ConversationSource<'a> {
    Command(ConversationsCommand<'a>),
    Acp(AcpHistory<'a>),
}

#[bon::bon]
impl<'a> ConversationSource<'a> {
    #[builder]
    pub(super) fn new(
        provider_id: &'a str,
        executable: &'a LocalExecutable,
        integration: &HostIntegration,
        support: &'a ConversationSupport,
        subagent_tool_names: &'a [String],
    ) -> Self {
        if integration.conversation_history {
            return Self::Command(ConversationsCommand {
                executable,
                listed: support,
            });
        }
        Self::Acp(AcpHistory {
            provider_id,
            executable,
            exclude_launcher_ports: integration.exclude_launcher_ports,
            subagent_tool_names,
            support,
        })
    }

    pub(super) async fn is_supported(&self) -> Result<bool, RuntimeError> {
        match self {
            Self::Command(_) => Ok(true),
            Self::Acp(history) => history.is_supported().await,
        }
    }

    /// Session ids are the native agent's.
    pub(super) async fn list(
        &self,
        directories: &[PathBuf],
    ) -> Result<Vec<SavedConversation>, RuntimeError> {
        if directories.is_empty() {
            return Ok(Vec::new());
        }
        match self {
            Self::Command(command) => command.list(directories).await,
            Self::Acp(history) => history.list(directories).await,
        }
    }

    pub(super) async fn read(
        &self,
        cwd: &Path,
        session_id: &str,
    ) -> Result<Option<SavedTranscript>, RuntimeError> {
        validate::session_id(session_id).map_err(RuntimeError::new)?;
        if !cwd.is_absolute() {
            return Err(RuntimeError::new(
                "reading a conversation needs an absolute directory",
            ));
        }
        match self {
            Self::Command(command) => command.read(cwd, session_id).await,
            Self::Acp(history) => history.read(cwd, session_id).await,
        }
    }
}
