//! The importer's access to a provider package's saved conversations.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use async_trait::async_trait;

use super::super::conversations::ConversationSource;
use super::super::host_integration::HostIntegration;
use super::super::managed::ManagedSessionScope;
use super::GenericAcpAdapter;
use crate::adapter::{ConversationHistorySource, RuntimeError, SavedConversation, SavedTranscript};

impl GenericAcpAdapter {
    fn history(
        &self,
        integration: &HostIntegration,
    ) -> Result<ConversationSource<'_>, RuntimeError> {
        Ok(ConversationSource::builder()
            .provider_id(self.installation.provider_id())
            .executable(self.launchable().map_err(RuntimeError::new)?)
            .integration(integration)
            .support(&self.conversation_support)
            .subagent_tool_names(&self.installation.agent().subagent_tool_names)
            .build())
    }

    async fn integration(&self) -> Arc<HostIntegration> {
        self.host_integration
            .ensure_loaded(&self.installation)
            .await
    }

    fn scope(&self) -> Result<Option<&ManagedSessionScope>, RuntimeError> {
        let scope = self.session_scope.as_ref().map_err(RuntimeError::new)?;
        Ok(scope.as_ref())
    }
}

/// An imported conversation resumes with the id a live session would have
/// persisted.
fn bind(scope: Option<&ManagedSessionScope>, conversation: &mut SavedConversation) {
    if let Some(scope) = scope {
        conversation.session_id = scope.bind(&conversation.session_id);
    }
}

#[async_trait]
impl ConversationHistorySource for GenericAcpAdapter {
    async fn is_supported(&self) -> Result<bool, RuntimeError> {
        if self.host_integration.failure().is_some() {
            // Asked again: try again.
            self.host_integration.invalidate();
        }
        let integration = self.integration().await;
        let supported = self.history(&integration)?.is_supported().await?;
        // "No" would be a guess while the package's own answer is unknown.
        match self.host_integration.failure() {
            Some(failure) if !supported => Err(RuntimeError::new(failure)),
            _ => Ok(supported),
        }
    }

    async fn list_conversations(
        &self,
        directories: &[PathBuf],
    ) -> Result<Vec<SavedConversation>, RuntimeError> {
        let scope = self.scope()?;
        let integration = self.integration().await;
        let mut listed = self.history(&integration)?.list(directories).await?;
        for conversation in &mut listed {
            bind(scope, conversation);
        }
        Ok(listed)
    }

    /// A package has no host-managed profiles: its history is the native
    /// CLI's.
    async fn read_conversation(
        &self,
        _profile: Option<&str>,
        cwd: &Path,
        session_id: &str,
    ) -> Result<Option<SavedTranscript>, RuntimeError> {
        let scope = self.scope()?;
        let native = match scope {
            Some(scope) => scope.native(session_id).map_err(RuntimeError::new)?,
            None => session_id.to_string(),
        };
        let integration = self.integration().await;
        let mut read = self.history(&integration)?.read(cwd, &native).await?;
        if let Some(transcript) = &mut read {
            bind(scope, &mut transcript.conversation);
        }
        Ok(read)
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::adapter::AgentRuntimeAdapter;
    use crate::providers::installed::installation::HostInstallation;
    use crate::providers::installed::test_fixtures::{descriptor, descriptor_json, write_script};

    fn adapter(directory: &Path, body: &str) -> GenericAcpAdapter {
        let command = write_script(directory, "provider", &format!("#!/bin/sh\n{body}\n"));
        let json = descriptor_json("history-package", &command.to_string_lossy());
        let path = Path::new("/p/history-package.json");
        let installation = HostInstallation::from_descriptor(descriptor(json), path).unwrap();
        GenericAcpAdapter::new(Arc::new(installation))
    }

    #[tokio::test]
    async fn a_declared_command_is_supported_without_starting_the_agent() {
        let directory = tempfile::tempdir().unwrap();
        let log = directory.path().join("calls");
        let body = format!(
            "echo \"$1\" >> '{}'\n[ \"$1\" = host-integration ] && echo '{{\"conversationHistory\":true}}'",
            log.display()
        );
        let adapter = adapter(directory.path(), &body);
        let history = adapter.conversation_history().unwrap();
        assert!(!log.exists(), "nothing runs before the importer asks");
        assert!(history.is_supported().await.unwrap());
        assert!(history.is_supported().await.unwrap());
        assert_eq!(std::fs::read_to_string(log).unwrap(), "host-integration\n");
    }

    #[tokio::test]
    async fn an_unknown_declaration_is_an_error_until_it_answers() {
        let directory = tempfile::tempdir().unwrap();
        let ready = directory.path().join("ready");
        // Without the command, the agent is asked: it lists nothing either.
        let agent = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../service/tests/fixtures/fake_acp_history_agent.py");
        let body = format!(
            "if [ \"$1\" = host-integration ]; then\n  [ -f '{}' ] && exit 1\n  echo broken; exit 0\nfi\n\
             exec '{}' \"$@\" --workspace / --no-list",
            ready.display(),
            agent.display()
        );
        let adapter = adapter(directory.path(), &body);
        let history = adapter.conversation_history().unwrap();
        let error = history.is_supported().await.unwrap_err().to_string();
        assert!(error.contains("host-integration"), "{error}");
        std::fs::write(&ready, "").unwrap();
        assert!(!history.is_supported().await.unwrap());
    }
}
