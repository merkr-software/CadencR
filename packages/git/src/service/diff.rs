use std::path::Path;

use crate::commands::{self, ChangedPath};
use crate::error::AppError;
use crate::feature_dir::resolve_project_root;
use crate::file_size::classify_content_bytes;
use crate::models::*;
use crate::state::GitState;

use super::{resolve_feature_git_dir, resolve_feature_git_path, FeatureGitDir};

pub async fn get_branch(
    state: &GitState,
    params: GetBranchParams,
) -> Result<BranchResponse, AppError> {
    let project_path = resolve_project_root(&state.read_pool, params.project_id).await?;
    commands::project_branch(&project_path).await
}

pub async fn get_stats(state: &GitState, params: GetStatsParams) -> Result<GitStats, AppError> {
    let Some(dir) = resolve_feature_git_dir(state, params.feature_id).await? else {
        return Ok(GitStats::default());
    };
    dir.checked(commands::get_stats(
        &dir.root,
        &params.mode,
        params.target_branch.as_deref(),
    ))
    .await
}

pub async fn get_diff(state: &GitState, params: GetDiffParams) -> Result<DiffResponse, AppError> {
    let Some(dir) = resolve_feature_git_dir(state, params.feature_id).await? else {
        return Ok(DiffResponse::default());
    };

    if let Some(ref commit_sha) = params.commit_sha {
        let diff = dir
            .checked(commands::get_commit_diff(&dir.root, commit_sha))
            .await?;
        return Ok(DiffResponse {
            diff,
            ..DiffResponse::default()
        });
    }
    dir.checked(commands::get_diff(
        &dir.root,
        &params.mode,
        params.target_branch.as_deref(),
    ))
    .await
}

pub async fn get_changed_files(
    state: &GitState,
    params: GetChangedFilesParams,
) -> Result<Vec<ChangedFile>, AppError> {
    let Some(dir) = resolve_feature_git_dir(state, params.feature_id).await? else {
        return Ok(vec![]);
    };
    dir.checked(commands::get_changed_files(
        &dir.root,
        &params.mode,
        params.target_branch.as_deref(),
        params.commit_sha.as_deref(),
    ))
    .await
}

/// Uncommitted files of a resolved checkout, named without line counts.
pub async fn uncommitted_paths(dir: &FeatureGitDir) -> Result<Vec<ChangedPath>, AppError> {
    dir.checked(commands::uncommitted_paths(&dir.root)).await
}

/// Files a resolved checkout committed since it left `branch`, named without
/// line counts.
pub async fn branch_changed_paths(
    dir: &FeatureGitDir,
    branch: &str,
) -> Result<Vec<ChangedPath>, AppError> {
    dir.checked(commands::branch_changed_paths(&dir.root, branch))
        .await
}

/// Per-file unified diff. Backs the diff pane's lazy per-file fetch so opening
/// the Git tab on a large working tree no longer ships one multi-MB blob.
pub async fn get_file_diff(
    state: &GitState,
    params: GetFileDiffParams,
) -> Result<DiffResponse, AppError> {
    let Some(dir) = resolve_feature_git_dir(state, params.feature_id).await? else {
        return Ok(DiffResponse::default());
    };
    let diff = dir
        .checked(commands::get_file_diff(
            &dir.root,
            &params.mode,
            params.target_branch.as_deref(),
            params.commit_sha.as_deref(),
            &params.file_path,
            params.old_file_path.as_deref(),
        ))
        .await?;
    Ok(DiffResponse {
        diff,
        ..DiffResponse::default()
    })
}

/// Resolve which (old_ref, new_ref) pair the diff endpoints should use for a
/// given request. `None` for `new_ref` means "the working tree". Shared by
/// `get_file_content` and `get_file_content_batch` so both endpoints stay in
/// lock-step.
///
/// Priority for the comparison base in the "vs target" mode:
///
///   1. an explicit, non-empty `target_branch` from the caller — the user
///      picked it, we use it verbatim,
///   2. otherwise `workflow_service::resolve_target_branch` (consults the
///      stored feature setting, then the fallback chain pinned to
///      `origin/HEAD`),
///   3. otherwise the literal `"main"` last-resort label.
///
/// Bug fix: step 1 used to be silently overridden by `get_original_branch`,
/// which meant that an explicit pick from the picker (e.g. `origin/main`)
/// was discarded in favor of the original-branch fallback. The file-content
/// diff then used a different base than the stats endpoint and the user saw
/// inconsistent diffs.
pub(super) async fn resolve_diff_refs(
    state: &GitState,
    feature_id: i64,
    mode: &str,
    target_branch: Option<&str>,
    commit_sha: Option<&str>,
    path: &Path,
) -> Result<(String, Option<String>), AppError> {
    if let Some(sha) = commit_sha {
        return Ok((format!("{sha}^"), Some(sha.to_string())));
    }
    // `"uncommitted"` is an explicit alias for the working-tree-vs-HEAD diff;
    // the new Git tab segmented control persists this value, but the existing
    // `"worktree"` value remains supported for older clients.
    if mode == "worktree" || mode == "uncommitted" {
        return Ok(("HEAD".to_string(), None));
    }
    if let Some(explicit) = target_branch.and_then(|t| {
        let trimmed = t.trim();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        }
    }) {
        return Ok((explicit, Some("HEAD".to_string())));
    }
    let base = crate::workflow_service::resolve_target_branch(state, feature_id, path).await?;
    Ok((base, Some("HEAD".to_string())))
}

/// Always returns the full content even for large text files — the
/// single-file endpoint is the explicit "user opted in" path. Binary
/// content is still suppressed (no useful textual diff to show).
pub async fn get_file_content(
    state: &GitState,
    params: GetFileContentParams,
) -> Result<FileContent, AppError> {
    crate::workflow_service::validate_file_mutation_path(&params.file_path)?;
    let git_path = resolve_feature_git_path(state, params.feature_id).await?;
    let git_path = match git_path {
        Some(p) => p,
        None => {
            return Ok(FileContent {
                old_content: None,
                new_content: None,
                old_size: 0,
                new_size: 0,
                is_binary: false,
                is_large: false,
            })
        }
    };
    let path = Path::new(&git_path);
    let (old_ref, new_ref) = resolve_diff_refs(
        state,
        params.feature_id,
        &params.mode,
        params.target_branch.as_deref(),
        params.commit_sha.as_deref(),
        path,
    )
    .await?;

    if new_ref.is_none() {
        commands::ensure_worktree_side_is_a_file(&path.join(&params.file_path)).await?;
    }

    // A side absent from its tree is an addition or deletion; any other read
    // failure is an error rather than that false diff.
    let sides = tokio::try_join!(
        commands::get_diff_side_bytes(path, &params.file_path, Some(&old_ref)),
        commands::get_diff_side_bytes(path, &params.file_path, new_ref.as_deref()),
    );
    let (old_content, new_content) = match sides {
        Ok(sides) => sides,
        Err(error) => {
            return Err(commands::content_read_error(
                path,
                &old_ref,
                &new_ref,
                &params.commit_sha,
                error,
            )
            .await)
        }
    };
    // A file deleted from the working tree keeps `new_content: None` so the UI
    // can offer deletion guidance.
    let worktree_missing = new_ref.is_none() && new_content.is_none();

    let mut content: FileContent = classify_content_bytes(
        params.file_path,
        old_content.unwrap_or_default(),
        new_content.unwrap_or_default(),
        /* keep_large_content */ true,
    )
    .into();
    if worktree_missing {
        content.new_content = None;
    }
    Ok(content)
}

pub async fn get_file_content_batch(
    state: &GitState,
    body: GetFileContentBatchBody,
) -> Result<Vec<FileContentBatchItem>, AppError> {
    let git_path = resolve_feature_git_path(state, body.feature_id).await?;
    let git_path = match git_path {
        Some(p) => p,
        None => return Ok(vec![]),
    };
    if body.file_paths.is_empty() {
        return Ok(vec![]);
    }
    let path = Path::new(&git_path);
    let (old_ref, new_ref) = resolve_diff_refs(
        state,
        body.feature_id,
        &body.mode,
        body.target_branch.as_deref(),
        body.commit_sha.as_deref(),
        path,
    )
    .await?;

    let batch =
        commands::get_file_content_batch(path, &body.file_paths, &old_ref, new_ref.as_deref())
            .await;
    match batch {
        Ok(items) => Ok(items),
        Err(error) => {
            Err(
                commands::content_read_error(path, &old_ref, &new_ref, &body.commit_sha, error)
                    .await,
            )
        }
    }
}

pub async fn get_commit_log(
    state: &GitState,
    params: GetCommitLogParams,
) -> Result<CommitLogResponse, AppError> {
    let git_path = resolve_feature_git_path(state, params.feature_id).await?;
    let git_path = match git_path {
        Some(p) => p,
        None => {
            return Ok(CommitLogResponse {
                commits: vec![],
                is_on_base_branch: true,
            })
        }
    };
    let path = Path::new(&git_path);

    // The revision is only `HEAD` while the feature's own branch is the one
    // checked out here — a removed worktree or a moved project checkout would
    // otherwise list a different branch's commits under this feature.
    let scope = super::resolve_feature_scope(&state.read_pool, params.feature_id, path).await?;
    let Some(branch_name) = scope.branch else {
        return Ok(CommitLogResponse {
            commits: vec![],
            is_on_base_branch: true,
        });
    };

    // Use the same target-branch resolution as the status snapshot so the
    // commit-log view and the "ahead of target" badge are always counting
    // the same thing. Critical for the `main` (stale local) vs
    // `origin/main` (remote tip) divergence: if the user picked
    // `origin/main` as their target, both UIs must compare against
    // `origin/main`, not silently fall back to local `main` here.
    let base_branch =
        crate::workflow_service::resolve_target_branch(state, params.feature_id, path).await?;

    let head_rev = &scope.revision;

    if branch_name == base_branch {
        let commits = commands::get_recent_commits(path, params.limit, head_rev).await?;
        return Ok(CommitLogResponse {
            commits,
            is_on_base_branch: true,
        });
    }

    let commits = commands::get_commit_log(path, &base_branch, head_rev).await?;
    Ok(CommitLogResponse {
        commits,
        is_on_base_branch: false,
    })
}

/// The diff viewer deletes pending review comments whose file is missing from
/// this map, so it must only describe the directory those comments were made
/// in: a feature whose recorded worktree is gone gets an error, never the main
/// checkout's SHAs.
pub async fn get_file_blob_shas(
    state: &GitState,
    params: GetFileBlobShasParams,
) -> Result<Vec<FileBlobSha>, AppError> {
    let Some(dir) =
        crate::feature_dir::resolve_feature_dir(&state.read_pool, params.feature_id).await?
    else {
        return Ok(vec![]);
    };
    dir.checked_read(async |git_path| {
        collect_feature_blob_shas(state, params.feature_id, git_path).await
    })
    .await
}

async fn collect_feature_blob_shas(
    state: &GitState,
    feature_id: i64,
    git_path: &Path,
) -> Result<Vec<FileBlobSha>, AppError> {
    let cwd = git_path.display();
    match tokio::fs::metadata(git_path).await {
        Ok(metadata) if metadata.is_dir() => {}
        Ok(_) => {
            return Err(AppError::Conflict(format!(
                "The feature's directory {cwd} is not a directory"
            )))
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Err(AppError::Conflict(format!(
                "The feature's directory {cwd} is not available"
            )))
        }
        Err(error) => {
            return Err(AppError::internal(format!(
                "Failed to inspect the feature's directory {cwd}: {error}",
            )))
        }
    }
    // A missing directory (renamed project, unmounted volume) is refused above;
    // an existing one without Git has no blob SHAs, and comments made there
    // carry no SHA either, so nothing is retired.
    if !crate::shared::git_context::has_git_metadata(git_path).await? {
        return Ok(vec![]);
    }
    let base_branch =
        crate::workflow_service::resolve_target_branch(state, feature_id, git_path).await?;
    let blobs = commands::get_file_blob_shas(git_path, &base_branch).await?;
    let files = blobs.shas.into_iter().map(|(path, sha)| (path, Some(sha)));
    let folders = blobs.unhashed_folders.into_iter().map(|path| (path, None));
    Ok(files
        .chain(folders)
        .map(|(file_path, sha)| FileBlobSha { file_path, sha })
        .collect())
}

pub async fn list_files(
    state: &GitState,
    params: ListFilesParams,
) -> Result<Vec<String>, AppError> {
    let git_path = resolve_feature_git_path(state, params.feature_id).await?;
    let git_path = match git_path {
        Some(p) => p,
        None => return Ok(vec![]),
    };
    commands::list_files(Path::new(&git_path)).await
}

#[cfg(test)]
mod tests {
    use super::super::test_support::setup_diff_refs_schema;
    use super::super::SETTING_WORKTREE_BRANCH;
    use super::*;
    use crate::repository;

    /// An explicit `target_branch` from the caller must win over any fallback.
    /// Regression test for the bug where the original-branch fallback silently
    /// overrode the user's explicit pick.
    #[tokio::test]
    async fn resolve_diff_refs_honors_explicit_target_branch() {
        let pool = setup_diff_refs_schema().await;
        sqlx::query("INSERT INTO features (id, project_id, title) VALUES (1, 1, 'feat')")
            .execute(&pool)
            .await
            .unwrap();
        // Configure a worktree branch *and* a different stored target so we
        // can prove the explicit param is what wins, not either of those.
        repository::set_feature_setting(&pool, 1, SETTING_WORKTREE_BRANCH, "feature/x")
            .await
            .unwrap();
        repository::set_feature_setting(&pool, 1, "target_branch", "develop")
            .await
            .unwrap();

        let state = GitState::with_pool(pool);
        let dir = tempfile::tempdir().unwrap();

        let (old_ref, new_ref) =
            resolve_diff_refs(&state, 1, "target", Some("origin/main"), None, dir.path())
                .await
                .unwrap();
        assert_eq!(old_ref, "origin/main");
        assert_eq!(new_ref.as_deref(), Some("HEAD"));
    }

    /// Blank/whitespace `target_branch` from the caller must NOT short-circuit
    /// the resolver — fall through to `resolve_target_branch`, which will use
    /// the stored setting.
    #[tokio::test]
    async fn resolve_diff_refs_blank_explicit_target_falls_through_to_setting() {
        let pool = setup_diff_refs_schema().await;
        sqlx::query("INSERT INTO features (id, project_id, title) VALUES (1, 1, 'feat')")
            .execute(&pool)
            .await
            .unwrap();
        repository::set_feature_setting(&pool, 1, "target_branch", "develop")
            .await
            .unwrap();

        let state = GitState::with_pool(pool);
        let dir = tempfile::tempdir().unwrap();

        let (old_ref, new_ref) =
            resolve_diff_refs(&state, 1, "target", Some("   "), None, dir.path())
                .await
                .unwrap();
        assert_eq!(old_ref, "develop");
        assert_eq!(new_ref.as_deref(), Some("HEAD"));
    }

    /// `mode == "uncommitted"` always means working-tree-vs-HEAD regardless
    /// of any target-branch arg. Both `"worktree"` and `"uncommitted"` must
    /// behave the same.
    #[tokio::test]
    async fn resolve_diff_refs_uncommitted_mode_uses_head_vs_worktree() {
        let pool = setup_diff_refs_schema().await;
        sqlx::query("INSERT INTO features (id, project_id, title) VALUES (1, 1, 'feat')")
            .execute(&pool)
            .await
            .unwrap();
        let state = GitState::with_pool(pool);
        let dir = tempfile::tempdir().unwrap();

        for mode in ["worktree", "uncommitted"] {
            let (old_ref, new_ref) =
                resolve_diff_refs(&state, 1, mode, Some("origin/main"), None, dir.path())
                    .await
                    .unwrap();
            assert_eq!(old_ref, "HEAD", "mode={mode} must compare against HEAD");
            assert!(
                new_ref.is_none(),
                "mode={mode} must compare against working tree (None)"
            );
        }
    }

    /// The viewer deletes comments whose file is missing from the map, so an
    /// unavailable directory must be an error, never an empty success.
    #[tokio::test]
    async fn blob_shas_refuse_unavailable_feature_directories() {
        let pool = setup_diff_refs_schema().await;
        let root = tempfile::tempdir().unwrap();
        let repo = root.path().join("repo");
        std::fs::create_dir_all(&repo).unwrap();
        crate::shared::git_cli::run_git(&["init", "-q"], &repo)
            .await
            .unwrap();
        let residual = root.path().join("gone-worktree");
        std::fs::create_dir_all(&residual).unwrap();
        sqlx::query(
            "INSERT INTO projects (id, name, path) VALUES (1, 'repo', ?), (2, 'gone', '/nonexistent/cadencr-project')",
        )
        .bind(repo.to_string_lossy().as_ref())
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO features (id, project_id, title) VALUES (1, 1, 'dead worktree'), (2, 2, 'missing project')",
        )
        .execute(&pool)
        .await
        .unwrap();
        repository::set_feature_setting(&pool, 1, "worktree_path", &residual.to_string_lossy())
            .await
            .unwrap();
        let state = GitState::with_pool(pool);

        let worktree_error = get_file_blob_shas(&state, GetFileBlobShasParams { feature_id: 1 })
            .await
            .unwrap_err();
        assert!(crate::feature_dir::is_worktree_unavailable(&worktree_error));
        let project_error = get_file_blob_shas(&state, GetFileBlobShasParams { feature_id: 2 })
            .await
            .unwrap_err();
        assert!(
            matches!(project_error, AppError::Conflict(_)),
            "{project_error:?}"
        );
    }
}
