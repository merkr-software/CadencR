//! `project_get_worktree_status` with session ids: the checkout each session
//! works in and the files it changed there. The service answers it because it
//! owns the resolution of a conversation's directory and runs Git; the tool
//! records the audit row like any other read.
//!
//! Two sources name the files. The transcript names what the session wrote
//! with its edit tools. Git names what is uncommitted or not merged yet,
//! shell commands included, but not who wrote it: its files are the
//! session's only in a worktree no other session works in. In a shared
//! checkout Git only qualifies the files the transcript names, and the
//! others are counted, never attributed.

mod files;
mod git;
mod transcript;

use std::path::{Path, PathBuf};

use axum::{extract::State, Json};
use futures::StreamExt;
use serde::{Deserialize, Serialize};

use self::files::{ChangedFiles, FileReport, Roots};
use self::git::{read_git, Listings};
use self::transcript::session_writes;
use super::schedule_scope::require_conversation;
use super::scope::{resolve_session_scope, SessionScope};
use crate::domain::git::feature_dir::is_worktree_unavailable;
use crate::domain::git::repository::get_feature_setting;
use crate::domain::git::service::{
    is_own_worktree, normalize_git_path, resolve_feature_git_dir, FeatureGitDir,
    SETTING_WORKTREE_BRANCH, SETTING_WORKTREE_PATH,
};
use crate::domain::mcp::state::McpControlContext;
use crate::domain::mcp::tools::helpers::{shares, MAX_SESSION_IDS};
use crate::error::AppError;

pub(crate) const WORKTREE_STATUS_ENDPOINT: &str = "/internal/mcp/project/worktree-status";

/// Sessions read at once: each one runs several Git commands.
const CONCURRENT_SESSIONS: usize = 4;
/// Files listed per answer, for all its sessions: past it `total_files` says
/// how many each one has.
const MAX_FILES: usize = 500;

const SHARED_NOTE: &str = "Other work happens in this checkout, so only the files this session wrote with its edit tools are listed. What its shell commands changed cannot be attributed.";
const NO_CHECKOUT_NOTE: &str = "No live worktree to read: the files come from the transcript alone, so what shell commands changed is missing.";

#[derive(Debug, Deserialize)]
pub(super) struct WorktreeStatusRequest {
    source_feature_id: i64,
    source_session_id: i64,
    session_ids: Vec<i64>,
}

#[derive(Debug, Serialize)]
pub(super) struct WorktreeStatusResponse {
    sessions: Vec<SessionChanges>,
}

/// Where the session's files are read from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
enum Checkout {
    /// A worktree only this session works in.
    OwnWorktree,
    /// A worktree another session works in too.
    SharedWorktree,
    /// The project's own directory.
    Project,
    /// Its worktree is gone, or its directory has no Git repository.
    Unavailable,
}

#[derive(Debug, Serialize)]
struct SessionChanges {
    session_id: i64,
    checkout: Checkout,
    /// The branch checked out, else the recorded one.
    branch: Option<String>,
    /// What `committed` files are compared with.
    target_branch: Option<String>,
    files: Vec<FileReport>,
    total_files: usize,
    /// Changed files of a shared checkout this session's edit tools did not
    /// write.
    unattributed_files: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    note: Option<&'static str>,
    /// What Git could not read is missing from `files`.
    #[serde(skip_serializing_if = "Option::is_none")]
    git_error: Option<String>,
}

pub(super) async fn worktree_status_handler(
    State(state): State<McpControlContext>,
    Json(body): Json<WorktreeStatusRequest>,
) -> Result<Json<WorktreeStatusResponse>, AppError> {
    if body.session_ids.len() > MAX_SESSION_IDS {
        return Err(AppError::BadRequest(format!(
            "at most {MAX_SESSION_IDS} sessions per call"
        )));
    }
    let source = resolve_session_scope(&state.read_pool, body.source_session_id).await?;
    require_conversation(&source, body.source_feature_id)?;
    let mut targets = Vec::with_capacity(body.session_ids.len());
    for session_id in body.session_ids {
        let target = resolve_session_scope(&state.read_pool, session_id).await?;
        if target.project_id != source.project_id {
            return Err(AppError::BadRequest(format!(
                "session {session_id} does not belong to the current project"
            )));
        }
        targets.push(target);
    }
    let listings = Listings::default();
    let reads: Vec<_> = targets
        .iter()
        .map(|target| session_changes(&state, &listings, target))
        .collect();
    let sessions: Vec<Result<SessionChanges, AppError>> = futures::stream::iter(reads)
        .buffered(CONCURRENT_SESSIONS)
        .collect()
        .await;
    let mut sessions = sessions.into_iter().collect::<Result<Vec<_>, _>>()?;
    limit_files(&mut sessions, MAX_FILES);
    Ok(Json(WorktreeStatusResponse { sessions }))
}

/// A long list leaves room for the other sessions' files.
fn limit_files(sessions: &mut [SessionChanges], max: usize) {
    let sizes: Vec<usize> = sessions.iter().map(|changes| changes.files.len()).collect();
    for (changes, share) in sessions.iter_mut().zip(shares(&sizes, max)) {
        changes.files.truncate(share);
    }
}

async fn session_changes(
    state: &McpControlContext,
    listings: &Listings,
    target: &SessionScope,
) -> Result<SessionChanges, AppError> {
    let pool = &state.read_pool;
    let writes = session_writes(pool, target.session_id).await?;
    let mut git_error = None;
    let dir = match git_dir(state, target.feature_id).await {
        Ok(dir) => dir,
        Err(error) => {
            git_error = Some(error.to_string());
            None
        }
    };
    let Some(dir) = dir else {
        let recorded = get_feature_setting(pool, target.feature_id, SETTING_WORKTREE_PATH).await?;
        let roots = Roots::of(recorded.map(PathBuf::from).as_deref(), None).await;
        let files = ChangedFiles::written(&roots, writes);
        return Ok(report(target, Checkout::Unavailable, files, git_error));
    };

    let checkout = checkout_kind(pool, target, &dir.root).await?;
    let roots = Roots::of(Some(&dir.root), Some(&dir.cwd)).await;
    let mut files = ChangedFiles::written(&roots, writes);
    let own = checkout == Checkout::OwnWorktree;
    // The project's directory is on whatever branch the user put it on: its
    // commits say nothing about this session.
    let with_commits = checkout != Checkout::Project;
    let git = read_git(state, listings, target.feature_id, &dir, with_commits).await;
    files.add_git(git.committed, git.uncommitted, own);
    files.date_uncommitted(&dir.root).await;
    let git_error = git.error.map(|error| error.to_string());
    let mut changes = report(target, checkout, files, git_error);
    (changes.branch, changes.target_branch) = (git.branch, git.target_branch);
    Ok(changes)
}

/// The checkout of the session's conversation, or `None` when it has none
/// left. One whose worktree was removed would resolve to the project's
/// directory, whose changes are not what it did in its worktree.
async fn git_dir(
    state: &McpControlContext,
    feature_id: i64,
) -> Result<Option<FeatureGitDir>, AppError> {
    let pool = &state.read_pool;
    let path = get_feature_setting(pool, feature_id, SETTING_WORKTREE_PATH).await?;
    let branch = get_feature_setting(pool, feature_id, SETTING_WORKTREE_BRANCH).await?;
    if path.is_none() && branch.is_some() {
        return Ok(None);
    }
    match resolve_feature_git_dir(&state.projects.git, feature_id).await {
        Err(error) if is_worktree_unavailable(&error) => Ok(None),
        dir => dir,
    }
}

async fn checkout_kind(
    pool: &sqlx::SqlitePool,
    target: &SessionScope,
    root: &Path,
) -> Result<Checkout, AppError> {
    if !is_own_worktree(pool, target.feature_id, root).await? {
        return Ok(Checkout::Project);
    }
    Ok(if is_shared(pool, target, root).await? {
        Checkout::SharedWorktree
    } else {
        Checkout::OwnWorktree
    })
}

/// Whether another session works in the worktree at `root`: a second one of
/// the conversation, or a fork or "reuse worktree" conversation. Compared as
/// directories: a monorepo project records a subdirectory of the same
/// worktree.
async fn is_shared(
    pool: &sqlx::SqlitePool,
    target: &SessionScope,
    root: &Path,
) -> Result<bool, AppError> {
    let neighbours: Vec<i64> = sqlx::query_scalar(
        "SELECT DISTINCT s.feature_id FROM agent_sessions s
         JOIN feature_settings place ON place.feature_id = s.feature_id AND place.key = ?1
         WHERE s.id <> ?2 AND (
             s.feature_id = ?3
             OR place.value = (SELECT value FROM feature_settings WHERE feature_id = ?3 AND key = ?1)
             OR substr(place.value, 1, length(?4)) = ?4)",
    )
    .bind(SETTING_WORKTREE_PATH)
    .bind(target.session_id)
    .bind(target.feature_id)
    .bind(normalize_git_path(&root.to_string_lossy()))
    .fetch_all(pool)
    .await?;
    for feature_id in neighbours {
        if is_own_worktree(pool, feature_id, root).await? {
            return Ok(true);
        }
    }
    Ok(false)
}

fn report(
    target: &SessionScope,
    checkout: Checkout,
    files: ChangedFiles,
    git_error: Option<String>,
) -> SessionChanges {
    let (files, unattributed_files) = files.into_reports();
    let total_files = files.len();
    SessionChanges {
        session_id: target.session_id,
        checkout,
        branch: None,
        target_branch: None,
        files,
        total_files,
        unattributed_files,
        note: match checkout {
            Checkout::OwnWorktree => None,
            Checkout::SharedWorktree | Checkout::Project => Some(SHARED_NOTE),
            Checkout::Unavailable => Some(NO_CHECKOUT_NOTE),
        },
        git_error,
    }
}

#[cfg(test)]
mod tests {
    use std::path::{Path, PathBuf};

    use axum::http::StatusCode;
    use serde_json::{json, Value};
    use sqlx::SqlitePool;

    use super::WORKTREE_STATUS_ENDPOINT;
    use crate::domain::git::repository::set_feature_setting;
    use crate::domain::mcp::control::schedule_scope::test_support::{post, session};
    use crate::domain::mcp::state::McpControlContext;
    use crate::domain::sessions::models::FORKED_CONVERSATION_NOTE;
    use crate::shared::git_cli::run_git;

    /// A repository on `main` registered as project 1, a lead conversation in
    /// it and a worker on `feature/w1` in its own worktree.
    struct Fixture {
        pool: SqlitePool,
        repo: tempfile::TempDir,
        worktrees: tempfile::TempDir,
        lead_feature: i64,
        lead: i64,
        worker_feature: i64,
        worker: i64,
    }

    async fn git(repo: &Path, args: &[&str]) {
        run_git(args, repo).await.unwrap();
    }

    async fn write(root: &Path, file: &str, content: &str) {
        let path = root.join(file);
        tokio::fs::create_dir_all(path.parent().unwrap())
            .await
            .unwrap();
        tokio::fs::write(path, content).await.unwrap();
    }

    async fn commit(repo: &Path, file: &str, content: &str) {
        write(repo, file, content).await;
        git(repo, &["add", "."]).await;
        git(repo, &["commit", "-q", "-m", file]).await;
    }

    impl Fixture {
        async fn new() -> Self {
            let repo = tempfile::tempdir().unwrap();
            for args in [
                &["init", "-q", "-b", "main"][..],
                &["config", "user.email", "test@example.com"],
                &["config", "user.name", "Test"],
                &["config", "commit.gpgsign", "false"],
            ] {
                git(repo.path(), args).await;
            }
            write(repo.path(), "old.rs", "one\ntwo\nthree\nfour\n").await;
            commit(repo.path(), "api.rs", "one\n").await;
            let worktrees = tempfile::tempdir().unwrap();
            let tree = worktrees.path().join("w1");
            let tree = tree.to_str().unwrap();
            let add = ["worktree", "add", "-q", "-b", "feature/w1", tree, "main"];
            git(repo.path(), &add).await;

            let pool = crate::shared::test_db::migrated_pool().await;
            sqlx::query("INSERT INTO projects (id, name, path) VALUES (1, 'p', ?)")
                .bind(repo.path().to_str().unwrap())
                .execute(&pool)
                .await
                .unwrap();
            let lead_feature = conversation(&pool, None).await;
            let worker_feature = conversation(&pool, Some(tree)).await;
            Self {
                lead: session(&pool, lead_feature).await,
                worker: session(&pool, worker_feature).await,
                pool,
                repo,
                worktrees,
                lead_feature,
                worker_feature,
            }
        }

        fn tree(&self) -> PathBuf {
            self.worktrees.path().join("w1")
        }

        async fn tool_call(&self, session: i64, tool: &str, input: Value, result: &str) {
            let id = uuid::Uuid::new_v4().to_string();
            for (role, content, kind, name) in [
                ("assistant", input.to_string(), "tool_call", Some(tool)),
                ("tool", "…".to_string(), result, None),
            ] {
                sqlx::query(
                    "INSERT INTO agent_messages
                     (session_id, role, content, message_type, tool_name, tool_use_id, created_at)
                     VALUES (?, ?, ?, ?, ?, ?, '2030-01-01 10:00:00')",
                )
                .bind(session)
                .bind(role)
                .bind(content)
                .bind(kind)
                .bind(name)
                .bind(&id)
                .execute(&self.pool)
                .await
                .unwrap();
            }
        }

        async fn wrote(&self, session: i64, path: &Path) {
            let input = json!({ "file_path": path, "content": "x" });
            self.tool_call(session, "Write", input, "tool_result").await;
        }

        async fn read(&self, sessions: &[i64]) -> (StatusCode, Value) {
            post(
                McpControlContext::quiet(self.pool.clone()),
                WORKTREE_STATUS_ENDPOINT,
                json!({
                    "source_feature_id": self.lead_feature,
                    "source_session_id": self.lead,
                    "session_ids": sessions,
                }),
            )
            .await
        }

        async fn changes(&self, session: i64) -> Value {
            let (status, body) = self.read(&[session]).await;
            assert_eq!(status, StatusCode::OK, "{body}");
            assert_eq!(body["sessions"][0]["session_id"], session);
            body["sessions"][0].clone()
        }
    }

    async fn conversation(pool: &SqlitePool, worktree: Option<&str>) -> i64 {
        let feature = sqlx::query_scalar(
            "INSERT INTO features (project_id, title) VALUES (1, 'c') RETURNING id",
        )
        .fetch_one(pool)
        .await
        .unwrap();
        if let Some(path) = worktree {
            for (key, value) in [
                ("worktree_path", path),
                ("worktree_branch", "feature/w1"),
                ("target_branch", "main"),
            ] {
                set_feature_setting(pool, feature, key, value)
                    .await
                    .unwrap();
            }
        }
        feature
    }

    /// `path change sources`, one line per file.
    fn listed(changes: &Value) -> Vec<String> {
        let files = changes["files"].as_array().unwrap();
        files
            .iter()
            .map(|file| {
                let sources: Vec<_> = file["sources"].as_array().unwrap().iter().collect();
                let sources: Vec<_> = sources.iter().map(|s| s.as_str().unwrap()).collect();
                format!(
                    "{} {} {}",
                    file["path"].as_str().unwrap(),
                    file["change"].as_str().unwrap(),
                    sources.join("+")
                )
            })
            .collect()
    }

    #[tokio::test]
    async fn an_own_worktree_lists_transcript_commits_and_uncommitted_work_once_each() {
        let fixture = Fixture::new().await;
        let tree = fixture.tree();
        commit(&tree, "src/new.rs", "a\n").await;
        git(&tree, &["mv", "old.rs", "renamed.rs"]).await;
        git(&tree, &["commit", "-q", "-m", "rename"]).await;
        write(&tree, "src/new.rs", "a\nb\n").await;
        write(&tree, "by-shell.txt", "x").await;
        // Merged elsewhere since: not this branch's work.
        commit(fixture.repo.path(), "main-only.rs", "x").await;
        fixture
            .wrote(fixture.worker, &tree.join("src/new.rs"))
            .await;
        fixture
            .wrote(fixture.worker, Path::new("./src/../reverted.rs"))
            .await;
        fixture
            .wrote(fixture.worker, Path::new("/elsewhere/notes.md"))
            .await;

        let changes = fixture.changes(fixture.worker).await;

        assert_eq!(
            listed(&changes),
            [
                "/elsewhere/notes.md written tool_call",
                "by-shell.txt added uncommitted",
                "renamed.rs renamed committed",
                "reverted.rs written tool_call",
                "src/new.rs added tool_call+committed+uncommitted",
            ]
        );
        assert_eq!(changes["checkout"], "own_worktree");
        assert_eq!(changes["branch"], "feature/w1");
        assert_eq!(changes["target_branch"], "main");
        assert_eq!(changes["total_files"], 5);
        let file = |index: usize| &changes["files"][index];
        assert_eq!(file(2)["old_path"], "old.rs");
        assert_eq!(file(4)["last_written_at"], "2030-01-01 10:00:00");
        assert!(file(1)["last_written_at"].is_string(), "dated by its mtime");
        assert!(changes.get("git_error").is_none() && changes.get("note").is_none());
    }

    #[tokio::test]
    async fn the_branch_is_the_one_checked_out_now() {
        let fixture = Fixture::new().await;
        git(&fixture.tree(), &["checkout", "-q", "-b", "agent/own"]).await;
        let changes = fixture.changes(fixture.worker).await;
        assert_eq!(changes["branch"], "agent/own");
    }

    #[tokio::test]
    async fn a_shared_checkout_attributes_only_what_the_session_wrote() {
        let fixture = Fixture::new().await;
        for root in [fixture.repo.path(), &fixture.tree()] {
            write(root, "mine.rs", "x").await;
            write(root, "theirs.rs", "x").await;
        }
        fixture
            .wrote(fixture.lead, &fixture.repo.path().join("mine.rs"))
            .await;
        let lead = fixture.changes(fixture.lead).await;
        assert_eq!(lead["checkout"], "project");
        assert_eq!(listed(&lead), ["mine.rs added tool_call+uncommitted"]);
        assert_eq!(lead["unattributed_files"], 1);
        assert!(lead["note"]
            .as_str()
            .unwrap()
            .contains("cannot be attributed"));

        // A second conversation in the worker's worktree.
        let tree = fixture.tree();
        let other = conversation(&fixture.pool, tree.to_str()).await;
        let other = session(&fixture.pool, other).await;
        fixture.wrote(other, &tree.join("theirs.rs")).await;
        fixture.wrote(fixture.worker, &tree.join("mine.rs")).await;
        for (session, file) in [(fixture.worker, "mine.rs"), (other, "theirs.rs")] {
            let changes = fixture.changes(session).await;
            assert_eq!(changes["checkout"], "shared_worktree");
            assert_eq!(
                listed(&changes),
                [format!("{file} added tool_call+uncommitted")]
            );
            assert_eq!(changes["unattributed_files"], 1);
        }
    }

    #[tokio::test]
    async fn failed_calls_and_a_forks_copied_history_are_not_its_work() {
        let fixture = Fixture::new().await;
        let refused = json!({ "file_path": "refused.rs" });
        fixture
            .tool_call(fixture.worker, "Edit", refused, "tool_error")
            .await;
        fixture.wrote(fixture.worker, Path::new("copied.rs")).await;
        sqlx::query("UPDATE agent_messages SET created_at = '2020-01-01 10:00:00'")
            .execute(&fixture.pool)
            .await
            .unwrap();
        assert_eq!(
            listed(&fixture.changes(fixture.worker).await),
            ["copied.rs written tool_call"]
        );

        mark_forked(&fixture).await;
        fixture.wrote(fixture.worker, Path::new("since.rs")).await;
        assert_eq!(
            listed(&fixture.changes(fixture.worker).await),
            ["since.rs written tool_call"]
        );
    }

    #[tokio::test]
    async fn a_fork_of_an_import_dates_the_copied_history_in_its_own_format() {
        let fixture = Fixture::new().await;
        fixture.wrote(fixture.worker, Path::new("copied.rs")).await;
        for sql in [
            "UPDATE agent_messages SET created_at = '2026-12-26T09:00:00.000Z'",
            "UPDATE features SET created_at = '2026-12-26 10:00:00'",
        ] {
            sqlx::query(sql).execute(&fixture.pool).await.unwrap();
        }
        mark_forked(&fixture).await;
        assert_eq!(fixture.changes(fixture.worker).await["total_files"], 0);
    }

    async fn mark_forked(fixture: &Fixture) {
        sqlx::query(
            "INSERT INTO agent_message_origins (message_id, origin_kind, note)
             SELECT MIN(id), 'session_generated', ? FROM agent_messages WHERE session_id = ?",
        )
        .bind(FORKED_CONVERSATION_NOTE)
        .bind(fixture.worker)
        .execute(&fixture.pool)
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn a_monorepo_conversation_in_the_same_worktree_shares_it() {
        let fixture = Fixture::new().await;
        let tree = fixture.tree().canonicalize().unwrap();
        write(&tree, "packages/app/theirs.rs", "x").await;
        // Another folder that only starts with the same name.
        let beside = conversation(&fixture.pool, Some(&format!("{}0", tree.display()))).await;
        session(&fixture.pool, beside).await;
        let alone = fixture.changes(fixture.worker).await;
        assert_eq!(alone["checkout"], "own_worktree");

        let app = tree.join("packages/app");
        let other = conversation(&fixture.pool, app.to_str()).await;
        session(&fixture.pool, other).await;
        let shared = fixture.changes(fixture.worker).await;
        assert_eq!(shared["checkout"], "shared_worktree");
        assert_eq!(shared["total_files"], 0);
        assert_eq!(shared["unattributed_files"], 1);
    }

    #[tokio::test]
    async fn a_renamed_file_keeps_what_its_tool_call_said() {
        let fixture = Fixture::new().await;
        let tree = fixture.tree();
        fixture.wrote(fixture.worker, &tree.join("old.rs")).await;
        git(&tree, &["mv", "old.rs", "new.rs"]).await;
        git(&tree, &["commit", "-q", "-m", "rename"]).await;
        let changes = fixture.changes(fixture.worker).await;
        assert_eq!(listed(&changes), ["new.rs renamed tool_call+committed"]);
        assert_eq!(changes["files"][0]["old_path"], "old.rs");
        assert_eq!(
            changes["files"][0]["last_written_at"],
            "2030-01-01 10:00:00"
        );
    }

    #[tokio::test]
    async fn a_file_recreated_under_a_renamed_ones_name_keeps_its_own_write() {
        let fixture = Fixture::new().await;
        let tree = fixture.tree();
        git(&tree, &["mv", "old.rs", "legacy.rs"]).await;
        git(&tree, &["commit", "-q", "-m", "rename"]).await;
        write(&tree, "old.rs", "fresh").await;
        fixture.wrote(fixture.worker, &tree.join("old.rs")).await;
        assert_eq!(
            listed(&fixture.changes(fixture.worker).await),
            [
                "legacy.rs renamed committed",
                "old.rs added tool_call+uncommitted"
            ]
        );

        // Shared: only the file the session wrote is its own.
        let other = conversation(&fixture.pool, tree.to_str()).await;
        session(&fixture.pool, other).await;
        let shared = fixture.changes(fixture.worker).await;
        assert_eq!(listed(&shared), ["old.rs added tool_call+uncommitted"]);
        assert_eq!(shared["unattributed_files"], 1);
    }

    #[tokio::test]
    async fn a_file_renamed_twice_names_the_one_the_target_branch_has() {
        let fixture = Fixture::new().await;
        let tree = fixture.tree();
        git(&tree, &["mv", "old.rs", "step.rs"]).await;
        git(&tree, &["commit", "-q", "-m", "rename"]).await;
        git(&tree, &["mv", "step.rs", "last.rs"]).await;
        let changes = fixture.changes(fixture.worker).await;
        assert_eq!(listed(&changes), ["last.rs renamed committed+uncommitted"]);
        assert_eq!(changes["files"][0]["old_path"], "old.rs");
    }

    #[tokio::test]
    async fn one_long_list_leaves_room_for_the_other_sessions() {
        let fixture = Fixture::new().await;
        for index in 0..super::MAX_FILES + 10 {
            write(&fixture.tree(), &format!("many/{index}.txt"), "x").await;
        }
        let mine = fixture.repo.path().join("mine.rs");
        fixture.wrote(fixture.lead, &mine).await;
        let (_, body) = fixture.read(&[fixture.worker, fixture.lead]).await;
        let sizes = |index: usize| {
            let changes = &body["sessions"][index];
            let listed = changes["files"].as_array().unwrap().len();
            (listed, changes["total_files"].as_u64().unwrap() as usize)
        };
        assert_eq!(sizes(0), (super::MAX_FILES - 1, super::MAX_FILES + 10));
        assert_eq!(sizes(1), (1, 1));
    }

    #[tokio::test]
    async fn without_its_worktree_a_session_keeps_what_its_transcript_names() {
        let fixture = Fixture::new().await;
        let tree = fixture.tree();
        write(fixture.repo.path(), "in-project.rs", "x").await;
        fixture.wrote(fixture.worker, &tree.join("src/a.rs")).await;
        std::fs::remove_dir_all(&tree).unwrap();

        let gone = fixture.changes(fixture.worker).await;
        assert_eq!(gone["checkout"], "unavailable");
        assert_eq!(listed(&gone), ["src/a.rs written tool_call"]);
        assert!(gone["note"].as_str().unwrap().contains("transcript"));

        // Archiving forgets the path and keeps the branch: the project's own
        // directory must not answer for it.
        sqlx::query("DELETE FROM feature_settings WHERE feature_id = ? AND key = 'worktree_path'")
            .bind(fixture.worker_feature)
            .execute(&fixture.pool)
            .await
            .unwrap();
        let archived = fixture.changes(fixture.worker).await;
        assert_eq!(archived["checkout"], "unavailable");
        assert_eq!(archived["unattributed_files"], 0);
        assert_eq!(archived["total_files"], 1);
    }

    #[tokio::test]
    async fn a_missing_target_branch_hides_only_the_committed_files() {
        let fixture = Fixture::new().await;
        set_feature_setting(
            &fixture.pool,
            fixture.worker_feature,
            "target_branch",
            "gone",
        )
        .await
        .unwrap();
        fixture.wrote(fixture.worker, Path::new("a.rs")).await;
        write(&fixture.tree(), "by-shell.txt", "x").await;
        git(&fixture.tree(), &["checkout", "-q", "-b", "agent/own"]).await;
        let changes = fixture.changes(fixture.worker).await;
        assert_eq!(
            listed(&changes),
            ["a.rs written tool_call", "by-shell.txt added uncommitted"]
        );
        assert_eq!(changes["branch"], "agent/own");
        let error = changes["git_error"].as_str().unwrap();
        assert!(error.contains("'gone' does not exist"), "{error}");
    }

    #[tokio::test]
    async fn sessions_answer_in_order_and_another_projects_are_refused() {
        let fixture = Fixture::new().await;
        let (_, body) = fixture.read(&[fixture.worker, fixture.lead]).await;
        let ids: Vec<_> = body["sessions"]
            .as_array()
            .unwrap()
            .iter()
            .map(|session| session["session_id"].as_i64().unwrap())
            .collect();
        assert_eq!(ids, [fixture.worker, fixture.lead]);

        sqlx::raw_sql(
            "INSERT INTO projects (id, name, path) VALUES (2, 'q', '/tmp/q');
             INSERT INTO features (id, project_id, title) VALUES (900, 2, 'far');",
        )
        .execute(&fixture.pool)
        .await
        .unwrap();
        let far = session(&fixture.pool, 900).await;
        let (status, body) = fixture.read(&[fixture.worker, far]).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
    }
}
