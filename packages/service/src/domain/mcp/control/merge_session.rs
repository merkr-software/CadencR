//! `project_merge_session`: merge a current-project session's branch into its
//! target branch (the base its worktree was created from), the way the Merge
//! dialog does. An orchestrating agent calls it on each worker's session once
//! the worker has committed, then runs its checks in the returned checkout:
//! the one where the target branch is checked out, so at the merged commit. A
//! target checked out nowhere is merged in the project checkout, which then
//! goes back to its own branch: there is no such checkout, and it says so.
//!
//! The merge itself is `git::workflow_service::merge_feature_branch`: it only
//! takes committed work, refuses a dirty target checkout, and rolls a
//! conflicting merge back. A conflict is a result, not an error: the agent
//! gets the files and the commands to resolve it.

use std::path::Path;

use axum::{extract::State, Json};
use serde::{Deserialize, Serialize};

use super::audit::{audit_outcome, elapsed_ms, record_tool_audit, ToolAudit};
use super::schedule_scope::require_conversation;
use super::scope::{resolve_session_scope, SessionScope};
use crate::app_state::AppState;
use crate::domain::git::commands::has_uncommitted_changes;
use crate::domain::git::service::resolve_feature_git_dir;
use crate::domain::git::workflow_service::{merge_feature_branch_report, MergeFeatureBranchBody};
use crate::error::AppError;
use crate::shared::git_cli::run_git;

const TOOL_NAME: &str = "project_merge_session";

/// One merge at a time from agents: a lead merging several workers in
/// parallel tool calls would otherwise hit the target checkout's Git mutation
/// guard and get a busy error instead of a merge.
static AGENT_MERGES: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[derive(Debug, Deserialize)]
pub(super) struct MergeSessionRequest {
    source_feature_id: i64,
    source_session_id: i64,
    session_id: i64,
}

#[derive(Debug, Serialize)]
pub(super) struct MergeSessionResponse {
    pub(super) session_id: i64,
    pub(super) feature_id: i64,
    pub(super) merged: bool,
    pub(super) source_branch: String,
    pub(super) target_branch: String,
    /// The target branch's commit after the merge.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) merged_commit: Option<String>,
    /// Where the target branch is checked out (at `merged_commit`): run checks
    /// there. Null when it is checked out nowhere.
    pub(super) checkout: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) conflict_files: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) warning: Option<String>,
    /// The session's worktree still has changes that were not committed, so
    /// they are not part of this merge.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub(super) uncommitted_changes_left: bool,
}

pub(super) async fn merge_session_handler(
    State(state): State<AppState>,
    Json(body): Json<MergeSessionRequest>,
) -> Result<Json<MergeSessionResponse>, AppError> {
    let started_at = std::time::Instant::now();
    let source = resolve_session_scope(&state.write_pool, body.source_session_id).await?;
    let (target, result) = match resolve_target(&state, &source, &body).await {
        Ok(target) => {
            let result = merge(&state, &target).await;
            (Some(target), result)
        }
        Err(error) => (None, Err(error)),
    };
    audit(&state, &source, target.as_ref(), &result, started_at).await?;
    result.map(Json)
}

async fn resolve_target(
    state: &AppState,
    source: &SessionScope,
    body: &MergeSessionRequest,
) -> Result<SessionScope, AppError> {
    require_conversation(source, body.source_feature_id)?;
    let target = resolve_session_scope(&state.write_pool, body.session_id).await?;
    if target.project_id != source.project_id {
        return Err(AppError::BadRequest(format!(
            "session {} does not belong to the current project",
            body.session_id
        )));
    }
    Ok(target)
}

pub(super) async fn merge(
    state: &AppState,
    target: &SessionScope,
) -> Result<MergeSessionResponse, AppError> {
    let _one_at_a_time = AGENT_MERGES.lock().await;
    let source_dir = resolve_feature_git_dir(state, target.feature_id)
        .await?
        .map(|dir| dir.root);
    let report = merge_feature_branch_report(
        state,
        MergeFeatureBranchBody {
            feature_id: target.feature_id,
            project_id: Some(target.project_id),
            mode: None,
            save_as_default: false,
        },
    )
    .await;
    let uncommitted = match source_dir.as_deref() {
        Some(dir) => has_uncommitted_changes(dir).await?,
        None => false,
    };
    let report = report.map_err(|error| with_uncommitted_hint(error, uncommitted, source_dir))?;
    let mut result = report.result;
    let landing = landing(
        &report.target_checkout,
        &report.target_branch,
        result.success,
    )
    .await;
    let (merged_commit, checkout) = match landing {
        Ok(landing) => landing,
        Err(error) => {
            let problem = format!(
                "Could not read where '{}' is now: {error}",
                report.target_branch
            );
            result.warning = Some(match result.warning.take() {
                Some(warning) => format!("{warning} {problem}"),
                None => problem,
            });
            (None, None)
        }
    };
    let error = result.error.map(|error| match &result.conflict_files {
        Some(_) => conflict_hint(
            &error,
            target.session_id,
            checkout.as_deref(),
            &report.source_branch,
            &report.target_branch,
        ),
        None => error,
    });
    Ok(MergeSessionResponse {
        session_id: target.session_id,
        feature_id: target.feature_id,
        merged: result.success,
        source_branch: report.source_branch,
        target_branch: report.target_branch,
        merged_commit,
        checkout,
        conflict_files: result.conflict_files,
        error,
        warning: result.warning,
        uncommitted_changes_left: uncommitted,
    })
}

/// A refused merge of a session that left its work uncommitted: say so, since
/// "nothing to merge" alone sends the agent looking in the wrong place.
fn with_uncommitted_hint(
    error: AppError,
    uncommitted: bool,
    source_dir: Option<std::path::PathBuf>,
) -> AppError {
    match (error, source_dir) {
        (AppError::BadRequest(message), Some(dir)) if uncommitted => AppError::BadRequest(format!(
            "{message}. Its worktree {} has uncommitted changes: commit them there, then merge again.",
            dir.display()
        )),
        (error, _) => error,
    }
}

/// The target branch's commit after a merge, and the checkout where the merge
/// ran only while it is on the target branch: a target checked out nowhere is
/// merged in the project checkout, which then switches back to its own branch.
async fn landing(
    dir: &Path,
    target_branch: &str,
    merged: bool,
) -> Result<(Option<String>, Option<String>), AppError> {
    let head = run_git(&["rev-parse", "--abbrev-ref", "HEAD"], dir).await?;
    let checkout = (head.trim() == target_branch).then(|| dir.to_string_lossy().into_owned());
    if !merged {
        return Ok((None, checkout));
    }
    let target_ref = format!("refs/heads/{target_branch}^{{commit}}");
    let commit = run_git(&["rev-parse", "--verify", &target_ref], dir).await?;
    Ok((Some(commit.trim().to_string()), checkout))
}

fn conflict_hint(
    error: &str,
    session_id: i64,
    checkout: Option<&str>,
    source_branch: &str,
    target_branch: &str,
) -> String {
    let place = match checkout {
        Some(checkout) => format!("in {}", Path::new(checkout).display()),
        None => format!(
            "in a clean checkout of '{target_branch}' (`git worktree add <dir> {target_branch}`)"
        ),
    };
    format!(
        "{error} Nothing was merged: the attempt was rolled back. Either resolve it yourself \
         ({place}: `git merge --no-ff {source_branch}`, fix the conflicted files, run the \
         checks, commit), or ask session {session_id} to merge '{target_branch}' into its branch, \
         resolve and commit, then call {TOOL_NAME} again."
    )
}

async fn audit(
    state: &AppState,
    source: &SessionScope,
    target: Option<&SessionScope>,
    result: &Result<MergeSessionResponse, AppError>,
    started_at: std::time::Instant,
) -> Result<(), AppError> {
    let (status, error, size) = audit_outcome(result);
    record_tool_audit(
        &state.write_pool,
        ToolAudit {
            server_name: "cadencr-project",
            tool_name: TOOL_NAME,
            source_session_id: Some(source.session_id),
            source_feature_id: Some(source.feature_id),
            source_project_id: Some(source.project_id),
            target_session_id: target.map(|target| target.session_id),
            target_feature_id: target.map(|target| target.feature_id),
            target_project_id: target.map(|target| target.project_id),
            status,
            result_size_bytes: size,
            latency_ms: elapsed_ms(started_at),
            error: error.as_deref(),
        },
    )
    .await
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use axum::http::StatusCode;
    use serde_json::{json, Value};
    use sqlx::SqlitePool;

    use crate::app_state::AppState;
    use crate::domain::mcp::control::schedule_scope::test_support::{post, session};
    use crate::shared::git_cli::run_git;

    const PATH: &str = "/internal/mcp/project/merge-session";

    /// A `main` repository registered as project 1, a lead conversation on it
    /// and a worker conversation whose worktree is on `feature/w1`.
    struct Fixture {
        state: AppState,
        pool: SqlitePool,
        repo: tempfile::TempDir,
        _worktrees: tempfile::TempDir,
        worker_tree: std::path::PathBuf,
        lead_feature: i64,
        lead_session: i64,
        worker_session: i64,
    }

    async fn git(repo: &Path, args: &[&str]) {
        run_git(args, repo).await.unwrap();
    }

    async fn commit(repo: &Path, file: &str, content: &str) {
        tokio::fs::write(repo.join(file), content).await.unwrap();
        git(repo, &["add", file]).await;
        git(repo, &["commit", "-q", "-m", file]).await;
    }

    async fn fixture() -> Fixture {
        let repo = tempfile::tempdir().unwrap();
        for args in [
            &["init", "-q", "-b", "main"][..],
            &["config", "user.email", "test@example.com"][..],
            &["config", "user.name", "Test"][..],
            &["config", "commit.gpgsign", "false"][..],
        ] {
            git(repo.path(), args).await;
        }
        commit(repo.path(), "api.ts", "one\ntwo\nthree\n").await;
        let worktrees = tempfile::tempdir().unwrap();
        let worker_tree = worktrees.path().join("w1");
        let worker_arg = worker_tree.to_string_lossy().to_string();
        git(
            repo.path(),
            &[
                "worktree",
                "add",
                "-q",
                "-b",
                "feature/w1",
                &worker_arg,
                "main",
            ],
        )
        .await;

        let pool = SqlitePool::connect("sqlite::memory:").await.unwrap();
        crate::shared::migrate::run_migrations(
            &crate::shared::migrate::MigrationContext::pool_only(&pool),
        )
        .await
        .unwrap();
        sqlx::query("INSERT INTO projects (id, name, path) VALUES (1, 'ledger', ?)")
            .bind(repo.path().to_string_lossy().as_ref())
            .execute(&pool)
            .await
            .unwrap();
        let feature = |title: &'static str| {
            let pool = pool.clone();
            async move {
                sqlx::query_scalar::<_, i64>(
                    "INSERT INTO features (project_id, title) VALUES (1, ?) RETURNING id",
                )
                .bind(title)
                .fetch_one(&pool)
                .await
                .unwrap()
            }
        };
        let lead_feature = feature("Lead").await;
        let worker_feature = feature("Worker").await;
        for (key, value) in [
            ("worktree_mode", "new"),
            ("worktree_path", worker_arg.as_str()),
            ("worktree_branch", "feature/w1"),
            ("target_branch", "main"),
        ] {
            crate::domain::git::repository::set_feature_setting(&pool, worker_feature, key, value)
                .await
                .unwrap();
        }
        let lead_session = session(&pool, lead_feature).await;
        let worker_session = session(&pool, worker_feature).await;
        Fixture {
            state: AppState::with_pool(pool.clone()),
            pool,
            repo,
            _worktrees: worktrees,
            worker_tree,
            lead_feature,
            lead_session,
            worker_session,
        }
    }

    async fn merge(fixture: &Fixture) -> (StatusCode, Value) {
        post(
            fixture.state.clone(),
            PATH,
            json!({
                "source_feature_id": fixture.lead_feature,
                "source_session_id": fixture.lead_session,
                "session_id": fixture.worker_session,
            }),
        )
        .await
    }

    #[tokio::test]
    async fn merges_the_worker_branch_into_its_base_and_names_the_checkout() {
        let fixture = fixture().await;
        commit(&fixture.worker_tree, "rate-limiter.ts", "limiter\n").await;

        let (code, body) = merge(&fixture).await;

        assert_eq!(code, StatusCode::OK, "{body}");
        assert_eq!(body["merged"], true, "{body}");
        assert_eq!(body["source_branch"], "feature/w1");
        assert_eq!(body["target_branch"], "main");
        let checkout = std::fs::canonicalize(fixture.repo.path()).unwrap();
        assert_eq!(
            std::fs::canonicalize(body["checkout"].as_str().unwrap()).unwrap(),
            checkout
        );
        assert!(fixture.repo.path().join("rate-limiter.ts").exists());
        assert_eq!(
            body["merged_commit"],
            head(fixture.repo.path(), "main").await
        );
        assert!(body.get("uncommitted_changes_left").is_none());
        let audited: (String, i64) = sqlx::query_as(
            "SELECT status, target_session_id FROM mcp_tool_audit_log WHERE tool_name = ?",
        )
        .bind(super::TOOL_NAME)
        .fetch_one(&fixture.pool)
        .await
        .unwrap();
        assert_eq!(audited, ("ok".to_string(), fixture.worker_session));
    }

    async fn head(repo: &Path, rev: &str) -> String {
        run_git(&["rev-parse", rev], repo)
            .await
            .unwrap()
            .trim()
            .to_string()
    }

    /// `main` checked out nowhere, the project checkout on `develop`: the
    /// merge runs there on `main`, then the checkout goes back to `develop`,
    /// so it is no place to test the merge.
    #[tokio::test]
    async fn a_target_checked_out_nowhere_returns_the_commit_and_no_checkout() {
        let fixture = fixture().await;
        git(fixture.repo.path(), &["checkout", "-q", "-b", "develop"]).await;
        commit(fixture.repo.path(), "develop.ts", "develop\n").await;
        let develop = head(fixture.repo.path(), "HEAD").await;
        commit(&fixture.worker_tree, "rate-limiter.ts", "limiter\n").await;

        let (code, body) = merge(&fixture).await;

        assert_eq!(code, StatusCode::OK, "{body}");
        assert_eq!(body["merged"], true, "{body}");
        let merged = head(fixture.repo.path(), "main").await;
        assert_eq!(body["merged_commit"], merged.as_str());
        assert_ne!(merged, develop);
        assert_eq!(body["checkout"], Value::Null, "{body}");
        assert_eq!(head(fixture.repo.path(), "HEAD").await, develop);
        let tree = run_git(&["ls-tree", "--name-only", &merged], fixture.repo.path()).await;
        assert!(tree.unwrap().contains("rate-limiter.ts"));
    }

    #[tokio::test]
    async fn a_conflict_is_rolled_back_and_reported_with_how_to_resolve_it() {
        let fixture = fixture().await;
        commit(&fixture.worker_tree, "api.ts", "one\nworker\nthree\n").await;
        commit(fixture.repo.path(), "api.ts", "one\nlead\nthree\n").await;

        let (code, body) = merge(&fixture).await;

        assert_eq!(code, StatusCode::OK, "{body}");
        assert_eq!(body["merged"], false);
        assert_eq!(body["conflict_files"], json!(["api.ts"]));
        let error = body["error"].as_str().unwrap();
        assert!(error.contains("git merge --no-ff feature/w1"), "{error}");
        assert!(error.contains("project_merge_session again"), "{error}");
        let api = std::fs::read_to_string(fixture.repo.path().join("api.ts")).unwrap();
        assert_eq!(api, "one\nlead\nthree\n");
    }

    #[tokio::test]
    async fn uncommitted_work_is_named_when_nothing_was_committed() {
        let fixture = fixture().await;
        tokio::fs::write(fixture.worker_tree.join("dates.ts"), "fix\n")
            .await
            .unwrap();

        let (code, body) = merge(&fixture).await;

        assert_eq!(code, StatusCode::BAD_REQUEST, "{body}");
        let error = body["error"].as_str().unwrap();
        assert!(error.contains("nothing to merge"), "{error}");
        assert!(error.contains("has uncommitted changes"), "{error}");
    }

    #[tokio::test]
    async fn refuses_a_session_of_another_project() {
        let fixture = fixture().await;
        sqlx::query("INSERT INTO projects (id, name, path) VALUES (2, 'other', '/tmp/other')")
            .execute(&fixture.pool)
            .await
            .unwrap();
        let other_feature: i64 = sqlx::query_scalar(
            "INSERT INTO features (project_id, title) VALUES (2, 'Other') RETURNING id",
        )
        .fetch_one(&fixture.pool)
        .await
        .unwrap();
        let other_session = session(&fixture.pool, other_feature).await;

        let (code, body) = post(
            fixture.state.clone(),
            PATH,
            json!({
                "source_feature_id": fixture.lead_feature,
                "source_session_id": fixture.lead_session,
                "session_id": other_session,
            }),
        )
        .await;

        assert_eq!(code, StatusCode::BAD_REQUEST, "{body}");
        assert!(body["error"]
            .as_str()
            .unwrap()
            .contains("does not belong to the current project"));
    }
}
