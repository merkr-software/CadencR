//! What a merge left conflicted, and the deletion of merged branches.
//! Branch-resolution lives in [`super::merge`].

use std::path::Path;

use crate::error::AppError;
use crate::models::MergeResult;
use crate::shared::git_cli::{
    git_output_error, run_git_background, run_git_output_background, run_git_safe_refs,
};

/// Paths with unmerged index entries — the authoritative, locale-independent
/// conflict list for an in-progress merge, rebase, squash, or stash apply.
pub async fn unmerged_paths(repo_path: &Path) -> Result<Vec<String>, AppError> {
    let output = run_git_background(
        &["diff", "--name-only", "--diff-filter=U", "-z", "--"],
        repo_path,
    )
    .await?;
    Ok(crate::shared::git_z::paths(&output))
}

/// Return true when `branch_name` is fully contained in `target_branch`.
/// `merge-base --is-ancestor` exits 1 for "not an ancestor"; any other
/// failure (missing ref, broken repository) is an error, not a verdict.
pub async fn is_branch_merged(
    repo_path: &Path,
    branch_name: &str,
    target_branch: &str,
) -> Result<bool, AppError> {
    crate::shared::git_cli::guard_positionals(&[branch_name, target_branch])?;
    let args = ["merge-base", "--is-ancestor", branch_name, target_branch];
    let output = run_git_output_background(&args, repo_path).await?;
    match output.status.code() {
        Some(0) => Ok(true),
        Some(1) => Ok(false),
        _ => Err(git_output_error(&args, &output)),
    }
}

/// Delete a local branch after the service layer has applied the target-branch
/// safety policy. `git branch -d` cannot enforce that policy: it checks the
/// branch's configured upstream (or the current `HEAD`) instead of the feature's
/// selected target branch.
pub async fn force_delete_branch(
    repo_path: &Path,
    branch_name: &str,
) -> Result<MergeResult, AppError> {
    match run_git_safe_refs(&["branch"], &["-D"], &[branch_name], repo_path).await {
        Ok(_) => Ok(MergeResult {
            success: true,
            error: None,
            conflict_files: None,
            warning: None,
        }),
        Err(e) => Ok(MergeResult {
            success: false,
            error: Some(e.to_string()),
            conflict_files: None,
            warning: None,
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shared::git_cli::run_git;

    async fn commit_all(repo: &Path, message: &str) {
        run_git(&["add", "-A"], repo).await.unwrap();
        run_git(&["commit", "-q", "-m", message], repo)
            .await
            .unwrap();
    }

    /// `main` and `feat` diverge with a content conflict (`content.txt`), a
    /// modify/delete conflict (`gone.txt`), and a rename/rename conflict
    /// (`moved.txt`). Only the first ever printed "Merge conflict in".
    async fn diverged_repo() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path();
        for args in [
            &["init", "-q", "-b", "main"][..],
            &["config", "user.email", "test@example.com"][..],
            &["config", "user.name", "Test"][..],
            &["config", "commit.gpgsign", "false"][..],
        ] {
            run_git(args, repo).await.unwrap();
        }
        std::fs::write(repo.join("content.txt"), "base\n").unwrap();
        std::fs::write(repo.join("gone.txt"), "base\n").unwrap();
        std::fs::write(repo.join("moved.txt"), "rename me\n").unwrap();
        commit_all(repo, "base").await;
        run_git(&["checkout", "-q", "-b", "feat"], repo)
            .await
            .unwrap();
        std::fs::write(repo.join("content.txt"), "feat\n").unwrap();
        std::fs::remove_file(repo.join("gone.txt")).unwrap();
        run_git(&["mv", "moved.txt", "feat-name.txt"], repo)
            .await
            .unwrap();
        commit_all(repo, "feat").await;
        run_git(&["checkout", "-q", "main"], repo).await.unwrap();
        std::fs::write(repo.join("content.txt"), "main\n").unwrap();
        std::fs::write(repo.join("gone.txt"), "main edit\n").unwrap();
        run_git(&["mv", "moved.txt", "main-name.txt"], repo)
            .await
            .unwrap();
        commit_all(repo, "main").await;
        dir
    }

    #[tokio::test]
    async fn unmerged_paths_follow_the_index_after_a_real_merge() {
        let dir = diverged_repo().await;
        assert!(run_git(&["merge", "--no-edit", "feat"], dir.path())
            .await
            .is_err());

        let mut paths = unmerged_paths(dir.path()).await.unwrap();
        paths.sort();

        assert!(paths.contains(&"content.txt".to_string()), "{paths:?}");
        assert!(paths.contains(&"gone.txt".to_string()), "{paths:?}");
    }

    #[tokio::test]
    async fn branch_merged_check_separates_verdicts_from_failures() {
        let dir = diverged_repo().await;
        let repo = dir.path();

        assert!(!is_branch_merged(repo, "feat", "main").await.unwrap());
        run_git(&["branch", "contained", "main~1"], repo)
            .await
            .unwrap();
        assert!(is_branch_merged(repo, "contained", "main").await.unwrap());
        assert!(is_branch_merged(repo, "feat", "no-such-branch")
            .await
            .is_err());
    }
}
