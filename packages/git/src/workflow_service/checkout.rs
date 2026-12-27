//! `POST /api/git/checkout` — switch the project repo to a branch chosen by
//! the user in the branch picker.
//!
//! `run_git_capture` returns git's verbatim stderr (home-dir scrubbed) in
//! `AppError::GitRejected` on failure — returned as a 4xx `{error, code}` the
//! toast surfaces as-is (dirty-tree overlap → 409 `GIT_LOCAL_CHANGES_CONFLICT`,
//! unknown branch → 422 `GIT_REF_NOT_FOUND`). A checkout another machine asks
//! for (`refuse_work_in_progress`) also never overwrites an ignored file here
//! (`--no-overwrite-ignore`): Git's default replaces one the target branch
//! tracks, a `.env` nothing else holds.

use std::path::{Path, PathBuf};

use axum::extract::{Json, State};

use crate::error::AppError;
use crate::feature_dir::{ensure_feature_belongs_to_project, resolve_feature_dir_in_project};
use crate::models::{CheckoutBody, SuccessResponse};
use crate::mutation_guard::GitMutationPermit;
use crate::repository;
use crate::shared::git_cli::run_git_capture;
use crate::state::GitState;

use super::checkout_guard::LaunchCheckout;
use super::{local_branch_exists, only_remote_branch, remote_branch_exists};

/// Git refuses a switch that would overwrite an ignored file, as it does an
/// untracked one. The user's own branch picker keeps Git's default.
pub const KEEP_IGNORED: &str = "--no-overwrite-ignore";

// The handler lives alongside the service implementation so the routes catalog
// stays under the 400-line cap. `routes.rs` re-exports it.

#[utoipa::path(
    post,
    path = "/api/git/checkout",
    request_body = CheckoutBody,
    responses((status = 200, body = SuccessResponse))
)]
pub async fn checkout_branch_handler(
    State(state): State<GitState>,
    Json(body): Json<CheckoutBody>,
) -> Result<Json<SuccessResponse>, AppError> {
    Ok(Json(checkout(&state, body).await?))
}

pub(super) async fn checkout(
    state: &GitState,
    body: CheckoutBody,
) -> Result<SuccessResponse, AppError> {
    switch(state, body).await.map(|_| SuccessResponse::ok())
}

/// A switched checkout, its Git permit still held.
struct Switched {
    _permit: GitMutationPermit,
    repo: PathBuf,
    branch: String,
}

async fn switch(state: &GitState, body: CheckoutBody) -> Result<Switched, AppError> {
    let project_path = repository::get_project_path(&state.read_pool, body.project_id).await?;
    let feature_dir = if let Some(feature_id) = body.feature_id {
        ensure_feature_belongs_to_project(&state.read_pool, feature_id, body.project_id).await?;
        Some(resolve_feature_dir_in_project(&state.read_pool, feature_id, &project_path).await?)
    } else {
        None
    };
    let repo = match &feature_dir {
        Some(dir) => PathBuf::from(dir.cwd()?),
        None => PathBuf::from(project_path),
    };
    let resolved = validated_ref(&repo, &body.branch).await?;
    let permit = state
        .git_mutations
        .try_acquire(&repo)
        .map_err(|error| super::mutation_guard_error(error))?;
    if let Some(dir) = &feature_dir {
        dir.validate().await?;
    }
    if body.refuse_work_in_progress {
        super::checkout_guard::refuse_work_in_progress(&state.read_pool, &repo, &resolved).await?;
    }
    let flags: &[&str] = if body.refuse_work_in_progress {
        &[KEEP_IGNORED]
    } else {
        &[]
    };
    crate::shared::git_cli::in_linked_checkout(
        feature_dir.as_ref().and_then(|dir| dir.linked_binding()),
        &repo,
        run_git_capture(&["checkout"], flags, &[&resolved], &repo),
    )
    .await?;
    Ok(Switched {
        _permit: permit,
        repo,
        branch: resolved,
    })
}

/// Switch the project's own folder (no worktree) to `branch` for a
/// conversation another machine queued "on branch" here: never over work in
/// progress (`checkout_guard`). Hold the [`LaunchCheckout`] until the
/// conversation's first prompt is taken, taken before the Git permit goes.
pub async fn checkout_project_branch(
    state: &GitState,
    project_id: i64,
    branch: &str,
) -> Result<LaunchCheckout, AppError> {
    let body = CheckoutBody {
        project_id,
        feature_id: None,
        branch: branch.to_string(),
        refuse_work_in_progress: true,
    };
    let switched = switch(state, body).await?;
    LaunchCheckout::hold(&switched.repo, &switched.branch).await
}

async fn validated_ref(repo: &Path, branch: &str) -> Result<String, AppError> {
    if branch.trim().is_empty() {
        return Err(AppError::BadRequest("branch is required".into()));
    }
    resolve_ref(repo, branch).await
}

pub async fn resolve_ref(repo: &Path, branch: &str) -> Result<String, AppError> {
    if local_branch_exists(repo, branch).await? {
        return Ok(branch.to_string());
    }
    if let Some((_remote, suffix)) = branch.split_once('/') {
        if !suffix.is_empty() && remote_branch_exists(repo, branch).await? {
            return Ok(suffix.to_string());
        }
    }
    // Only a remote has it (a machine that never checked it out, as the
    // destination of an "On branch" launch): Git creates it from that remote.
    if only_remote_branch(repo, branch).await?.is_some() {
        return Ok(branch.to_string());
    }
    Err(AppError::git_rejected(format!(
        "error: pathspec '{branch}' did not match any file(s) known to git"
    )))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shared::git_cli::run_git;

    #[tokio::test]
    async fn checkout_is_refused_while_the_project_worktree_is_busy() {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path();
        for args in [
            &["init", "-q", "-b", "main"][..],
            &[
                "-c",
                "user.email=t@e",
                "-c",
                "user.name=T",
                "commit",
                "-q",
                "--allow-empty",
                "-m",
                "seed",
            ][..],
            &["branch", "other"][..],
        ] {
            run_git(args, repo).await.unwrap();
        }
        let pool = crate::shared::test_db::single_connection_pool().await;
        sqlx::query("INSERT INTO projects (id, name, path) VALUES (1, 'repo', ?)")
            .bind(repo.to_string_lossy().as_ref())
            .execute(&pool)
            .await
            .unwrap();
        let state = GitState::with_pool(pool);
        let _busy = state.git_mutations.try_acquire(repo).unwrap();

        let error = checkout(
            &state,
            CheckoutBody {
                feature_id: None,
                project_id: 1,
                branch: "other".into(),
                refuse_work_in_progress: false,
            },
        )
        .await
        .unwrap_err();

        assert!(matches!(error, AppError::Conflict(_)), "{error:?}");
        assert_eq!(
            run_git(&["symbolic-ref", "--short", "HEAD"], repo)
                .await
                .unwrap()
                .trim(),
            "main"
        );
    }

    /// A fresh clone has `release` only as `origin/release`: switching to it
    /// creates the branch from there, as `git checkout release` would.
    #[tokio::test]
    async fn a_branch_only_a_remote_has_is_checked_out_from_it() {
        let dir = tempfile::tempdir().unwrap();
        let (origin, clone) = (dir.path().join("origin"), dir.path().join("clone"));
        std::fs::create_dir(&origin).unwrap();
        let commit = ["-c", "user.email=t@e", "-c", "user.name=T", "commit"];
        for args in [
            &["init", "-q", "-b", "main"][..],
            &[&commit[..], &["-q", "--allow-empty", "-m", "seed"]].concat(),
            &["branch", "release"],
        ] {
            run_git(args, &origin).await.unwrap();
        }
        let (from, to) = (origin.to_string_lossy(), clone.to_string_lossy());
        run_git(&["clone", "-q", &from, &to], dir.path())
            .await
            .unwrap();

        assert_eq!(resolve_ref(&clone, "release").await.unwrap(), "release");
        run_git_capture(&["checkout"], &[], &["release"], &clone)
            .await
            .unwrap();
        assert_eq!(
            run_git(&["symbolic-ref", "--short", "HEAD"], &clone)
                .await
                .unwrap()
                .trim(),
            "release"
        );
    }

    #[tokio::test]
    async fn resolve_ref_returns_pathspec_error_for_missing_branch() {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path();
        run_git(&["init", "-q"], repo).await.unwrap();
        let err = resolve_ref(repo, "no-such-branch").await.unwrap_err();
        match err {
            AppError::GitRejected(rejection) => {
                assert_eq!(rejection.kind, crate::error::GitFailureKind::RefNotFound);
                assert!(
                    rejection.message.contains("pathspec 'no-such-branch'"),
                    "{}",
                    rejection.message
                )
            }
            other => panic!("expected GitRejected, got {other:?}"),
        }
    }

    async fn response_body(error: AppError) -> (axum::http::StatusCode, serde_json::Value) {
        use axum::response::IntoResponse;
        let response = error.into_response();
        let status = response.status();
        let bytes = axum::body::to_bytes(response.into_body(), usize::MAX)
            .await
            .unwrap();
        (status, serde_json::from_slice(&bytes).unwrap())
    }

    #[tokio::test]
    async fn conflicting_checkout_is_a_409_with_git_message() {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path();
        for args in [
            &["init", "-q", "-b", "main"][..],
            &["config", "user.email", "test@example.com"],
            &["config", "user.name", "Test"],
            &["config", "commit.gpgsign", "false"],
        ] {
            run_git(args, repo).await.unwrap();
        }
        std::fs::write(repo.join("a.txt"), "main\n").unwrap();
        run_git(&["add", "a.txt"], repo).await.unwrap();
        run_git(&["commit", "-qm", "main"], repo).await.unwrap();
        run_git(&["checkout", "-qb", "other"], repo).await.unwrap();
        std::fs::write(repo.join("a.txt"), "other\n").unwrap();
        run_git(&["commit", "-qam", "other"], repo).await.unwrap();
        run_git(&["checkout", "-q", "main"], repo).await.unwrap();
        std::fs::write(repo.join("a.txt"), "dirty\n").unwrap();

        let error = run_git_capture(&["checkout"], &[], &["other"], repo)
            .await
            .unwrap_err();
        let (status, body) = response_body(error).await;
        assert_eq!(status, axum::http::StatusCode::CONFLICT);
        assert_eq!(body["code"], "GIT_LOCAL_CHANGES_CONFLICT");
        let message = body["error"].as_str().unwrap();
        assert!(
            message.contains("would be overwritten by checkout"),
            "{message}"
        );
        assert!(message.contains("a.txt"), "{message}");
    }

    #[tokio::test]
    async fn missing_branch_is_a_422_with_git_message() {
        let dir = tempfile::tempdir().unwrap();
        run_git(&["init", "-q"], dir.path()).await.unwrap();
        let error = resolve_ref(dir.path(), "no-such-branch").await.unwrap_err();
        let (status, body) = response_body(error).await;
        assert_eq!(status, axum::http::StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(
            body,
            serde_json::json!({
                "error": "error: pathspec 'no-such-branch' did not match any file(s) known to git",
                "code": "GIT_REF_NOT_FOUND"
            })
        );
    }
}
