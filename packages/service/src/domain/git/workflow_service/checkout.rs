//! `POST /api/git/checkout/validate` and `POST /api/git/checkout` — switch
//! the project repo to a branch chosen by the user in the branch picker.
//!
//! - **validate**: heuristic dry-run (no HEAD movement, no `post-checkout`
//!   hooks). Reads the dirty tracked-file set first and intersects it with
//!   `git diff --name-only HEAD <ref>`; returns a git-style overwrite error
//!   when non-empty. The clean working tree short-circuits before the diff
//!   even runs.
//! - **checkout**: authoritative `git checkout`. `run_git_capture` returns
//!   git's verbatim stderr (home-dir scrubbed) in `AppError::GitRejected`
//!   on failure — returned as a 4xx `{error, code}` the toast surfaces as-is
//!   (dirty-tree overlap → 409 `GIT_LOCAL_CHANGES_CONFLICT`, unknown branch →
//!   422 `GIT_REF_NOT_FOUND`). A checkout another machine asks for
//!   (`refuse_work_in_progress`) also never overwrites an ignored file here
//!   (`--no-overwrite-ignore`): Git's default replaces one the target branch
//!   tracks, a `.env` nothing else holds.

use std::collections::HashSet;
use std::path::{Path, PathBuf};

use axum::extract::{Json, State};

use crate::app_state::AppState;
use crate::domain::features::service::ensure_belongs_to_project;
use crate::domain::git::feature_dir::resolve_feature_dir_in_project;
use crate::domain::git::models::{CheckoutBody, CheckoutValidateBody, SuccessResponse};
use crate::domain::git::mutation_guard::GitMutationPermit;
use crate::domain::git::porcelain::parse_porcelain_v2_entries;
use crate::domain::git::repository;
use crate::domain::workflow::worktree::only_remote_branch;
use crate::error::AppError;
use crate::shared::git_cli::{run_git_capture, run_git_safe, run_git_safe_refs};
use crate::shared::git_z;

use super::checkout_guard::LaunchCheckout;
use super::{local_branch_exists, remote_branch_exists};

/// Git refuses a switch that would overwrite an ignored file, as it does an
/// untracked one. The user's own branch picker keeps Git's default.
pub(crate) const KEEP_IGNORED: &str = "--no-overwrite-ignore";

// Handlers live alongside the service implementation so the routes catalog
// stays under the 400-line cap. `routes.rs` re-exports both.

#[utoipa::path(
    post,
    path = "/api/git/checkout",
    request_body = CheckoutBody,
    responses((status = 200, body = SuccessResponse))
)]
pub async fn checkout_branch_handler(
    State(state): State<AppState>,
    Json(body): Json<CheckoutBody>,
) -> Result<Json<SuccessResponse>, AppError> {
    Ok(Json(checkout(&state, body).await?))
}

#[utoipa::path(
    post,
    path = "/api/git/checkout/validate",
    request_body = CheckoutValidateBody,
    responses((status = 200, body = SuccessResponse))
)]
pub async fn validate_checkout_handler(
    State(state): State<AppState>,
    Json(body): Json<CheckoutValidateBody>,
) -> Result<Json<SuccessResponse>, AppError> {
    Ok(Json(validate_checkout(&state, body).await?))
}

async fn validate_checkout(
    state: &AppState,
    body: CheckoutValidateBody,
) -> Result<SuccessResponse, AppError> {
    let (project_path, resolved) = prepare(state, body.project_id, &body.branch).await?;
    let repo = Path::new(&project_path);

    // Clean working tree → checkout is always safe. Skips the (expensive on
    // large repos) tree-diff entirely for the common case.
    //
    // TODO(#26): this `git status` is a read but still goes through the
    // default (potentially lock-taking) path. The race window is narrow
    // here (single user-initiated call, not a polling loop), so we accept
    // it for now rather than duplicate `run_git_safe_refs` into a
    // `_background` variant. Revisit if a real-world race ever surfaces.
    let status =
        run_git_safe_refs(&["status"], &["--porcelain=v2", "-z", "-uno"], &[], repo).await?;
    let dirty_files = parse_porcelain_dirty_files(&status);
    if dirty_files.is_empty() {
        return Ok(SuccessResponse::ok());
    }

    // `--` ends the revisions: a branch named like a tracked folder is
    // otherwise ambiguous with that path, and Git refuses.
    crate::shared::git_cli::guard_positionals(&[&resolved])?;
    let diff = run_git_safe(
        &[
            "diff",
            "--name-only",
            "--no-renames",
            "-z",
            "HEAD",
            &resolved,
        ],
        &[],
        &[],
        repo,
    )
    .await?;
    let diff_files: HashSet<String> = git_z::paths(&diff).into_iter().collect();
    let overlap: Vec<String> = dirty_files
        .into_iter()
        .filter(|p| diff_files.contains(p))
        .collect();
    if overlap.is_empty() {
        return Ok(SuccessResponse::ok());
    }
    let mut overlap = overlap;
    overlap.sort();
    overlap.dedup();
    Err(AppError::git_rejected(format_overwrite_error(&overlap)))
}

pub(super) async fn checkout(
    state: &AppState,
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

async fn switch(state: &AppState, body: CheckoutBody) -> Result<Switched, AppError> {
    let project_path = repository::get_project_path(&state.read_pool, body.project_id).await?;
    let feature_dir = if let Some(feature_id) = body.feature_id {
        ensure_belongs_to_project(&state.read_pool, feature_id, body.project_id).await?;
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
pub(crate) async fn checkout_project_branch(
    state: &AppState,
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

/// Validate inputs, look up the project path, and resolve the user-supplied
/// branch name to the local name we'll hand to `git checkout` (DWIM strips
/// the leading `<remote>/` when the pick is a remote-tracking ref).
async fn prepare(
    state: &AppState,
    project_id: i64,
    branch: &str,
) -> Result<(String, String), AppError> {
    let project_path = repository::get_project_path(&state.read_pool, project_id).await?;
    let resolved = validated_ref(Path::new(&project_path), branch).await?;
    Ok((project_path, resolved))
}

async fn validated_ref(repo: &Path, branch: &str) -> Result<String, AppError> {
    if branch.trim().is_empty() {
        return Err(AppError::BadRequest("branch is required".into()));
    }
    resolve_ref(repo, branch).await
}

pub(crate) async fn resolve_ref(repo: &Path, branch: &str) -> Result<String, AppError> {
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

/// Paths of a `git status --porcelain=v2 -z -uno` (tracked-only) listing.
/// Both sides of a rename are kept so the diff intersection catches the move
/// whichever side the target branch touches.
fn parse_porcelain_dirty_files(porcelain: &str) -> Vec<String> {
    parse_porcelain_v2_entries(porcelain)
        .into_iter()
        .flat_map(|entry| entry.old_path.into_iter().chain([entry.path]))
        .collect()
}

fn format_overwrite_error(files: &[String]) -> String {
    let mut msg = String::from(
        "error: Your local changes to the following files would be overwritten by checkout:\n",
    );
    for file in files {
        msg.push('\t');
        msg.push_str(file);
        msg.push('\n');
    }
    msg.push_str("Please commit your changes or stash them before you switch branches.");
    msg
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shared::git_cli::run_git;

    /// Real `status -z` output: before `-z`, the accented rename came back
    /// C-quoted and never matched the target branch's diff.
    #[tokio::test]
    async fn parses_modified_and_renamed_entries_verbatim() {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path();
        std::fs::create_dir_all(repo.join("src")).unwrap();
        for name in ["src/a.rs", "src/b c.rs", "old/résumé.rs"] {
            std::fs::create_dir_all(repo.join(name).parent().unwrap()).unwrap();
            std::fs::write(repo.join(name), name).unwrap();
        }
        for args in [
            &["init", "-q", "-b", "main"][..],
            &["add", "-A"],
            &[
                "-c",
                "user.email=t@e",
                "-c",
                "user.name=T",
                "commit",
                "-qm",
                "seed",
            ],
            &["mv", "old/résumé.rs", "new résumé.rs"],
        ] {
            run_git(args, repo).await.unwrap();
        }
        std::fs::write(repo.join("src/a.rs"), "edited").unwrap();
        std::fs::write(repo.join("src/b c.rs"), "edited").unwrap();
        let status = run_git(&["status", "--porcelain=v2", "-z", "-uno"], repo)
            .await
            .unwrap();
        let mut dirty = parse_porcelain_dirty_files(&status);
        dirty.sort();
        assert_eq!(
            dirty,
            vec!["new résumé.rs", "old/résumé.rs", "src/a.rs", "src/b c.rs"],
            "rename entries must emit both sides so the diff intersection catches the move",
        );
    }

    #[test]
    fn overwrite_message_matches_git_wording() {
        let msg = format_overwrite_error(&["src/a.rs".into(), "src/b.rs".into()]);
        assert!(
            msg.starts_with("error: Your local changes to the following files would be overwritten by checkout:\n"),
            "{msg}"
        );
        assert!(msg.contains("\tsrc/a.rs\n"));
        assert!(msg.contains("\tsrc/b.rs\n"));
        assert!(
            msg.ends_with("Please commit your changes or stash them before you switch branches."),
            "{msg}"
        );
    }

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
        let state = AppState::with_pool(pool);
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
