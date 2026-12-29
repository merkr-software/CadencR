//! Orchestration layer: list importable conversations and persist them as
//! `features` + `agent_sessions` + `agent_messages`. It knows no provider:
//! each one's `ConversationHistorySource` reads its own history.

use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::Arc;

use sqlx::SqlitePool;
use tokio::sync::OnceCell;

use crate::adapter::{ConversationHistorySource, SavedTranscript};
use crate::error::AppError;
use crate::providers::{provider_model_catalog_entry, runtime_adapter, ProviderAdapterHandle};

use super::listing::{self, known_session_ids, source_error, Listed, SeenWorktrees};
use super::locations::is_available;
use super::models::{
    ImportConversationSummary, ImportProviderStatus, ImportSupport, SkipReason, SkippedRecord,
};
pub use super::persistence::ImportOutcome;
use super::persistence::{persist_conversation, NewConversation};
use super::types::display_title;

/// Look up a project's filesystem `path`. The caller uses it to derive the
/// provider's on-disk conversation directory.
pub async fn project_path(pool: &SqlitePool, project_id: i64) -> Result<String, AppError> {
    let row: Option<(String,)> = sqlx::query_as("SELECT path FROM projects WHERE id = ?")
        .bind(project_id)
        .fetch_optional(pool)
        .await?;
    row.map(|r| r.0)
        .ok_or_else(|| AppError::NotFound(format!("project {project_id} not found")))
}

/// A registered provider whose saved conversations can be read.
#[derive(Clone)]
pub struct HistoryProvider {
    pub id: String,
    adapter: ProviderAdapterHandle,
}

impl HistoryProvider {
    pub fn find(provider: &str) -> Option<Self> {
        let adapter = runtime_adapter(provider)?;
        adapter.conversation_history()?;
        Some(Self {
            id: provider.to_owned(),
            adapter,
        })
    }

    /// An installed plugin always has a source, so it is asked whether it can
    /// really read conversations.
    pub async fn require(provider: &str) -> Result<Self, AppError> {
        let unsupported =
            || AppError::BadRequest(format!("Unsupported import provider '{provider}'"));
        let found = Self::find(provider).ok_or_else(unsupported)?;
        match found.source().is_supported().await {
            Ok(true) => Ok(found),
            Ok(false) => Err(unsupported()),
            Err(error) => Err(source_error(error)),
        }
    }

    pub(super) fn source(&self) -> &dyn ConversationHistorySource {
        self.adapter
            .conversation_history()
            .expect("checked when the provider was found")
    }
}

/// Every registered provider, those without import included.
pub async fn list_import_providers() -> Vec<ImportProviderStatus> {
    let registry = crate::providers::provider_registry();
    let checks = registry.provider_ids().into_iter().map(|provider| async {
        let adapter = registry.adapter(&provider);
        let source = adapter.as_ref().and_then(|it| it.conversation_history());
        let (support, message) = match source {
            None => (ImportSupport::Unsupported, None),
            Some(source) => match source.is_supported().await {
                Ok(true) => (ImportSupport::Supported, None),
                Ok(false) => (ImportSupport::Unsupported, None),
                Err(error) => (ImportSupport::Error, Some(error.to_string())),
            },
        };
        ImportProviderStatus {
            provider,
            support,
            message,
        }
    });
    futures::future::join_all(checks).await
}

pub async fn list_provider_conversations(
    pool: &SqlitePool,
    seen: &SeenWorktrees,
    project_id: i64,
    provider: &HistoryProvider,
) -> Result<Vec<ImportConversationSummary>, AppError> {
    let (project_path, known) = tokio::try_join!(
        project_path(pool, project_id),
        known_session_ids(pool, &provider.id)
    )?;
    let listed = listing::list(provider.source(), &project_path).await?;
    seen.remember(project_id, &provider.id, &listed);
    Ok(listed
        .into_iter()
        .map(|listed| summary(listed, &known))
        .collect())
}

fn summary(listed: Listed, known: &HashSet<String>) -> ImportConversationSummary {
    let Listed {
        conversation,
        location,
    } = listed;
    ImportConversationSummary {
        already_imported: known.contains(&conversation.session_id),
        title: display_title(&conversation),
        source_session_id: conversation.session_id,
        message_count: None,
        modified_at: conversation.updated_at,
        location,
    }
}

/// One import of several conversations. Where each one ran comes from a list
/// made now by the service, never from the client.
pub struct ImportRun {
    read_pool: SqlitePool,
    write_pool: SqlitePool,
    project_id: i64,
    project_path: String,
    provider: HistoryProvider,
    listed: HashMap<String, Listed>,
    seen: SeenWorktrees,
    default_model: OnceCell<Option<String>>,
}

#[bon::bon]
impl ImportRun {
    #[builder(finish_fn = prepare)]
    pub async fn new(
        read_pool: &SqlitePool,
        write_pool: SqlitePool,
        project_id: i64,
        provider: HistoryProvider,
        seen: SeenWorktrees,
    ) -> Result<Arc<Self>, AppError> {
        let project_path = project_path(read_pool, project_id).await?;
        let listed = listing::list(provider.source(), &project_path)
            .await?
            .into_iter()
            .map(|listed| (listed.conversation.session_id.clone(), listed))
            .collect();
        Ok(Arc::new(Self {
            read_pool: read_pool.clone(),
            write_pool,
            project_id,
            project_path,
            provider,
            listed,
            seen,
            default_model: OnceCell::new(),
        }))
    }

    pub async fn import(&self, session_id: &str) -> Result<ImportOutcome, AppError> {
        let skip = |reason| {
            Ok(ImportOutcome::Skipped(SkippedRecord {
                source_session_id: session_id.to_string(),
                reason,
            }))
        };
        let Some(Listed {
            conversation,
            location,
        }) = self.listed.get(session_id)
        else {
            return skip(self.absence(session_id).await?);
        };
        // An imported conversation becomes a session of the active profile.
        let source = self.provider.source();
        let transcript = match source
            .read_conversation(None, &conversation.cwd, session_id)
            .await
        {
            Ok(Some(transcript)) if transcript.messages.is_empty() => {
                return skip(SkipReason::Empty)
            }
            Ok(Some(transcript)) => transcript,
            Ok(None) => return skip(SkipReason::NotFound),
            Err(error) => {
                let provider = &self.provider.id;
                tracing::warn!(%error, %provider, "failed to load session for import");
                return skip(SkipReason::ParseError);
            }
        };
        // Reading may have taken a while.
        if !is_available(&self.project_path, location).await? {
            return skip(SkipReason::WorktreeMissing);
        }
        let next_model = match &transcript.conversation.model {
            Some(model) => Some(model.as_str()),
            None => self.default_model().await,
        };
        persist_conversation(
            &self.write_pool,
            NewConversation {
                project_id: self.project_id,
                provider: &self.provider.id,
                location,
                next_model: next_model.map(str::to_owned),
                transcript,
            },
        )
        .await
    }

    /// What continues a conversation whose history names no model: an installed
    /// provider refuses to start without one.
    async fn default_model(&self) -> Option<&str> {
        let model = self.default_model.get_or_init(|| async {
            let provider = &self.provider.id;
            let cwd = Path::new(&self.project_path);
            provider_model_catalog_entry(&self.read_pool, Some(cwd), provider, None, None)
                .await
                .inspect_err(|error| {
                    tracing::warn!(%error, %provider, "no default model for imported conversations");
                })
                .ok()
                .flatten()
                .map(|model| model.id)
        });
        model.await.as_deref()
    }

    /// Why a conversation the client asked for is not in the list.
    async fn absence(&self, session_id: &str) -> Result<SkipReason, AppError> {
        let seen = self
            .seen
            .location(self.project_id, &self.provider.id, session_id);
        Ok(match seen {
            Some(location) if !is_available(&self.project_path, &location).await? => {
                SkipReason::WorktreeMissing
            }
            _ => SkipReason::NotFound,
        })
    }
}

/// Read a conversation of `provider` that Cadencr already holds, to sync it.
pub(super) async fn read_transcript(
    provider: &HistoryProvider,
    profile: Option<&str>,
    cwd: &str,
    session_id: &str,
) -> Result<Option<SavedTranscript>, AppError> {
    provider
        .source()
        .read_conversation(profile, Path::new(cwd), session_id)
        .await
        .map_err(source_error)
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use async_trait::async_trait;

    use super::super::listing::fake::{transcript, FakeSource};
    use super::super::models::ImportLocationKind;
    use super::*;
    use crate::adapter::catalog::ProviderCatalogEntry;
    use crate::adapter::{
        AgentRuntimeAdapter, AgentRuntimeSession, RuntimeError, RuntimeSpawnConfig,
    };
    use crate::shared::git_cli::run_git;

    const PROVIDER: &str = "some-plugin";

    /// An installed provider the service knows nothing of but its history.
    struct FakeAdapter(FakeSource);

    #[async_trait]
    impl AgentRuntimeAdapter for FakeAdapter {
        fn catalog_entry(&self) -> ProviderCatalogEntry {
            unreachable!("an import reads no catalog")
        }

        async fn spawn(
            &self,
            _content: serde_json::Value,
            _config: RuntimeSpawnConfig,
        ) -> Result<Box<dyn AgentRuntimeSession>, RuntimeError> {
            unreachable!("an import runs no agent")
        }

        fn conversation_history(&self) -> Option<&dyn ConversationHistorySource> {
            Some(&self.0)
        }
    }

    struct Fixture {
        _root: tempfile::TempDir,
        project: PathBuf,
        worktree: PathBuf,
        pool: SqlitePool,
        seen: SeenWorktrees,
    }

    impl Fixture {
        /// A project (id 1) whose repository has one linked worktree.
        async fn new() -> Self {
            let root = tempfile::tempdir().unwrap();
            let project = cadencr_git::commands::canonical_dir(root.path()).join("repo");
            let worktree = project.with_file_name("wt");
            std::fs::create_dir(&project).unwrap();
            let commit = [
                "-c",
                "user.name=T",
                "-c",
                "user.email=t@example.com",
                "-c",
                "commit.gpgsign=false",
                "commit",
                "--allow-empty",
                "-qm",
                "init",
            ];
            let add = [
                "worktree",
                "add",
                "-qb",
                "feat/a",
                worktree.to_str().unwrap(),
            ];
            for args in [["init", "-q"].as_slice(), &commit, &add] {
                run_git(args, &project).await.unwrap();
            }
            let pool = crate::shared::test_db::single_connection_pool().await;
            sqlx::query("INSERT INTO projects (id, name, path) VALUES (1, 'p', ?)")
                .bind(project.to_str().unwrap())
                .execute(&pool)
                .await
                .unwrap();
            Self {
                _root: root,
                project,
                worktree,
                pool,
                seen: SeenWorktrees::default(),
            }
        }

        fn provider(&self) -> HistoryProvider {
            let at = "2026-01-01T00:00:00Z";
            let mut empty = transcript("empty", &self.project, "empty", at);
            empty.messages.clear();
            let saved: Vec<SavedTranscript> = vec![
                transcript("here", &self.project, "In the project", at),
                transcript("there", &self.worktree, "In the worktree", at),
                transcript("elsewhere", Path::new("/other"), "Another project", at),
                empty,
            ];
            HistoryProvider {
                id: PROVIDER.into(),
                adapter: ProviderAdapterHandle::owned(FakeAdapter(FakeSource(saved))),
            }
        }

        async fn list(&self) -> Vec<ImportConversationSummary> {
            let mut rows = list_provider_conversations(&self.pool, &self.seen, 1, &self.provider())
                .await
                .unwrap();
            rows.sort_by(|a, b| a.source_session_id.cmp(&b.source_session_id));
            rows
        }

        async fn prepare(&self) -> Arc<ImportRun> {
            ImportRun::builder()
                .read_pool(&self.pool)
                .write_pool(self.pool.clone())
                .project_id(1)
                .provider(self.provider())
                .seen(self.seen.clone())
                .prepare()
                .await
                .unwrap()
        }

        async fn remove_worktree(&self) {
            let path = self.worktree.to_str().unwrap();
            run_git(&["worktree", "remove", path], &self.project)
                .await
                .unwrap();
        }
    }

    async fn skipped(run: &ImportRun, id: &str) -> SkipReason {
        match run.import(id).await.unwrap() {
            ImportOutcome::Skipped(record) => record.reason,
            ImportOutcome::Imported(_) => panic!("{id} was imported"),
        }
    }

    #[tokio::test]
    async fn any_provider_with_a_history_lists_and_imports_where_it_ran() {
        let fixture = Fixture::new().await;
        let rows = fixture.list().await;
        let ids: Vec<_> = rows
            .iter()
            .map(|row| row.source_session_id.as_str())
            .collect();
        assert_eq!(ids, ["empty", "here", "there"]);
        assert_eq!(rows[1].location.kind, ImportLocationKind::Project);
        assert_eq!(rows[2].location.kind, ImportLocationKind::Worktree);
        assert_eq!(rows[2].location.branch.as_deref(), Some("feat/a"));
        assert_eq!(rows[2].title, "In the worktree");

        let run = fixture.prepare().await;
        for id in ["here", "there"] {
            let outcome = run.import(id).await.unwrap();
            assert!(matches!(outcome, ImportOutcome::Imported(_)), "{id}");
        }
        let paths: Vec<String> =
            sqlx::query_scalar("SELECT value FROM feature_settings WHERE key = 'worktree_path'")
                .fetch_all(&fixture.pool)
                .await
                .unwrap();
        assert_eq!(paths, [fixture.worktree.to_str().unwrap()]);

        let known: Vec<_> = fixture
            .list()
            .await
            .iter()
            .map(|row| row.already_imported)
            .collect();
        assert_eq!(known, [false, true, true]);
        assert!(matches!(
            skipped(&run, "here").await,
            SkipReason::AlreadyImported
        ));
        assert!(matches!(skipped(&run, "empty").await, SkipReason::Empty));
        // Neither an unknown id nor one of another project says where it is.
        for id in ["elsewhere", "unknown"] {
            assert!(matches!(skipped(&run, id).await, SkipReason::NotFound));
        }
    }

    #[tokio::test]
    async fn a_worktree_removed_since_the_list_is_said_to_be_missing() {
        let fixture = Fixture::new().await;
        fixture.list().await;
        let prepared_before = fixture.prepare().await;
        fixture.remove_worktree().await;
        let prepared_after = fixture.prepare().await;
        for run in [prepared_before, prepared_after] {
            assert!(matches!(
                skipped(&run, "there").await,
                SkipReason::WorktreeMissing
            ));
        }
        let ids: Vec<_> = fixture
            .list()
            .await
            .into_iter()
            .map(|row| row.source_session_id)
            .collect();
        assert_eq!(ids, ["empty", "here"], "its conversations are not listed");
    }

    #[tokio::test]
    async fn every_registered_provider_has_an_import_status() {
        let statuses = list_import_providers().await;
        let ids: Vec<_> = statuses
            .iter()
            .map(|status| status.provider.clone())
            .collect();
        assert_eq!(ids, crate::providers::provider_registry().provider_ids());
        for builtin in ["claude_code", "codex_cli", "opencode"] {
            let status = statuses.iter().find(|status| status.provider == builtin);
            assert_eq!(status.unwrap().support, ImportSupport::Supported);
            assert!(HistoryProvider::find(builtin).is_some());
        }
        assert!(HistoryProvider::require("no-such-provider").await.is_err());
    }
}
