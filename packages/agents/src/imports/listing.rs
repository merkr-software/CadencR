//! What a provider saved for a project, whichever provider: each conversation
//! once, with the folder it ran in.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use chrono::{DateTime, Utc};
use dashmap::DashMap;
use sqlx::SqlitePool;

use super::locations::ProjectFolders;
use super::models::{ImportLocation, ImportLocationKind};
use super::types::is_naming_request;
use crate::adapter::{ConversationHistorySource, RuntimeError, SavedConversation};
use crate::error::AppError;

#[derive(Debug, Clone)]
pub(super) struct Listed {
    pub conversation: SavedConversation,
    pub location: ImportLocation,
}

pub(super) fn source_error(error: RuntimeError) -> AppError {
    AppError::internal(error.to_string())
}

/// The project's importable conversations, most recent first. The source only
/// searches the folders given to it, and one that answers with another folder
/// is not believed.
pub(super) async fn list(
    source: &dyn ConversationHistorySource,
    project_path: &str,
) -> Result<Vec<Listed>, AppError> {
    let folders = ProjectFolders::of(project_path).await?;
    let saved = source
        .list_conversations(&folders.directories())
        .await
        .map_err(source_error)?;
    let mut listed: Vec<Listed> = saved
        .into_iter()
        .filter(|conversation| !conversation.title.as_deref().is_some_and(is_naming_request))
        .filter_map(|conversation| {
            let location = folders.location_of(&conversation.cwd)?.clone();
            Some(Listed {
                conversation,
                location,
            })
        })
        .collect();
    listed.sort_by_key(|listed| std::cmp::Reverse(last_activity(&listed.conversation)));
    // A session can be saved twice, as in two folders it was resumed in: the
    // latest is its current state.
    let mut seen = HashSet::new();
    listed.retain(|listed| seen.insert(listed.conversation.session_id.clone()));
    Ok(listed)
}

/// Providers write their dates in different forms of RFC 3339, which do not
/// compare as text.
fn last_activity(conversation: &SavedConversation) -> Option<DateTime<Utc>> {
    let date = conversation.updated_at.as_deref()?;
    let date = DateTime::parse_from_rfc3339(date).ok()?;
    Some(date.with_timezone(&Utc))
}

/// Provider sessions any conversation of Cadencr holds or held, in every
/// project: a conversation whose context was cut goes on in a new session,
/// and its earlier ones are still its own.
pub(super) async fn known_session_ids(
    pool: &SqlitePool,
    provider: &str,
) -> Result<HashSet<String>, AppError> {
    let ids: Vec<String> = sqlx::query_scalar(
        "SELECT runtime_session_id FROM agent_sessions
         WHERE runtime_provider = ?1 AND runtime_session_id IS NOT NULL
         UNION
         SELECT earlier.runtime_session_id FROM session_runtime_ids earlier
         JOIN agent_sessions s ON s.id = earlier.session_id
         WHERE s.runtime_provider = ?1",
    )
    .bind(provider)
    .fetch_all(pool)
    .await?;
    Ok(ids.into_iter().collect())
}

/// The worktree conversations of the last list of each project and provider.
/// An import lists again, where a conversation whose worktree was removed
/// meanwhile is absent: this tells it from one that never existed.
#[derive(Clone, Default)]
pub struct SeenWorktrees(Arc<DashMap<(i64, String), HashMap<String, ImportLocation>>>);

impl SeenWorktrees {
    pub(super) fn remember(&self, project_id: i64, provider: &str, listed: &[Listed]) {
        let worktrees = listed
            .iter()
            .filter(|listed| listed.location.kind == ImportLocationKind::Worktree)
            .map(|listed| {
                (
                    listed.conversation.session_id.clone(),
                    listed.location.clone(),
                )
            })
            .collect();
        self.0.insert((project_id, provider.to_owned()), worktrees);
    }

    pub(super) fn location(
        &self,
        project_id: i64,
        provider: &str,
        session_id: &str,
    ) -> Option<ImportLocation> {
        self.0
            .get(&(project_id, provider.to_owned()))?
            .get(session_id)
            .cloned()
    }
}

/// A source with fixed conversations, as an installed plugin's would be.
#[cfg(test)]
pub(super) mod fake {
    use std::path::{Path, PathBuf};

    use async_trait::async_trait;

    use super::*;
    use crate::adapter::SavedTranscript;
    use crate::imports::types::ImportedMessage;

    pub struct FakeSource(pub Vec<SavedTranscript>);

    pub fn transcript(id: &str, cwd: &Path, prompt: &str, updated_at: &str) -> SavedTranscript {
        SavedTranscript {
            conversation: SavedConversation::builder(id, cwd)
                .title(prompt)
                .model("model")
                .updated_at(updated_at)
                .build(),
            messages: vec![ImportedMessage {
                role: "user".into(),
                content: prompt.into(),
                message_type: "text".into(),
                tool_name: None,
                tool_use_id: None,
                model: None,
                created_at: Some(updated_at.into()),
            }],
        }
    }

    #[async_trait]
    impl ConversationHistorySource for FakeSource {
        async fn list_conversations(
            &self,
            _directories: &[PathBuf],
        ) -> Result<Vec<SavedConversation>, RuntimeError> {
            let all = self.0.iter().map(|saved| saved.conversation.clone());
            Ok(all.collect())
        }

        async fn read_conversation(
            &self,
            _profile: Option<&str>,
            cwd: &Path,
            session_id: &str,
        ) -> Result<Option<SavedTranscript>, RuntimeError> {
            let found = self.0.iter().find(|saved| {
                saved.conversation.session_id == session_id && saved.conversation.cwd == cwd
            });
            Ok(found.cloned())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::fake::{transcript, FakeSource};
    use super::*;

    #[tokio::test]
    async fn each_conversation_of_the_project_is_listed_once_latest_first() {
        let root = tempfile::tempdir().unwrap();
        let project = root.path();
        let naming = "Now name this session. User's first message: \"x\"";
        let source = FakeSource(vec![
            transcript("twice", project, "old", "2026-01-01T00:00:00Z"),
            // Later than the next one, though it sorts first as text.
            transcript("other", project, "other", "2026-01-02T00:30:00+01:00"),
            transcript("twice", project, "new", "2026-01-01T23:00:00.500Z"),
            transcript("naming", project, naming, "2026-01-03T00:00:00Z"),
            transcript("else", &project.join("x"), "x", "2026-01-03T00:00:00Z"),
        ]);
        let rows: Vec<_> = list(&source, project.to_str().unwrap())
            .await
            .unwrap()
            .into_iter()
            .map(|row| (row.conversation.session_id, row.conversation.title.unwrap()))
            .collect();
        let expected = [("other", "other"), ("twice", "new")];
        assert_eq!(
            rows,
            expected.map(|(id, title)| (id.to_string(), title.to_string()))
        );
    }

    #[tokio::test]
    async fn sessions_of_every_project_and_their_earlier_ones_are_known() {
        let pool = crate::shared::test_db::single_connection_pool().await;
        for sql in [
            "INSERT INTO projects (id, name, path) VALUES (1, 'a', '/a'), (2, 'b', '/b')",
            "INSERT INTO features (id, project_id, title) VALUES (1, 1, 'a'), (2, 2, 'b')",
            "INSERT INTO agent_sessions (id, feature_id, agent_type, runtime_provider, runtime_session_id) \
             VALUES (1, 1, 'session', 'p', 'one'), (2, 2, 'session', 'p', 'two'), (3, 2, 'session', 'q', 'three')",
            "INSERT INTO session_runtime_ids (session_id, runtime_session_id) VALUES (2, 'before-two')",
        ] {
            sqlx::query(sql).execute(&pool).await.unwrap();
        }
        let known = known_session_ids(&pool, "p").await.unwrap();
        let expected = ["one", "two", "before-two"].map(String::from);
        assert_eq!(known, HashSet::from(expected));
    }
}
