//! Changed files without line counts, for a caller that only names them.
//! `--numstat` diffs every blob and untracked counts read the files, which on
//! a large branch costs far more than the names.

use std::path::Path;

use super::changed_files::list_worktree_rows;
use super::util::branch_read_error;
use crate::error::AppError;
use crate::porcelain::StatusEntry;
use crate::shared::git_cli::{guard_positionals, run_git_background};
use crate::shared::git_z;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChangedPath {
    pub path: String,
    /// `--name-status` or porcelain code.
    pub status: String,
    pub old_path: Option<String>,
    /// `path` is a whole untracked folder, holding this many files.
    pub folded_files: Option<u32>,
}

/// What `branch...HEAD` changes.
pub(crate) async fn branch_changed_paths(
    worktree_path: &Path,
    branch: &str,
) -> Result<Vec<ChangedPath>, AppError> {
    guard_positionals(&[branch])?;
    let range = format!("{branch}...HEAD");
    let args = ["diff", "--name-status", "-z", range.as_str(), "--"];
    let listing = match run_git_background(&args, worktree_path).await {
        Ok(listing) => listing,
        Err(error) => return Err(branch_read_error(worktree_path, branch, error).await),
    };
    Ok(git_z::name_status(&listing)
        .into_iter()
        .map(|entry| ChangedPath {
            path: entry.path,
            status: entry.status,
            old_path: entry.old_path,
            folded_files: None,
        })
        .collect())
}

/// Staged, unstaged and untracked files, once each. Large untracked folders
/// are one row, as in the changed-files list.
pub(crate) async fn uncommitted_paths(worktree_path: &Path) -> Result<Vec<ChangedPath>, AppError> {
    let args = ["status", "--porcelain=v2", "-z", "--untracked-files=all"];
    let porcelain = run_git_background(&args, worktree_path).await?;
    let (rows, folded) = list_worktree_rows(worktree_path, &porcelain).await?;
    let files = rows.into_iter().map(|row| ChangedPath {
        path: row.path.to_string(),
        status: row.status_code.to_string(),
        old_path: row.old_path.map(ToOwned::to_owned),
        folded_files: None,
    });
    let folders = folded.iter().map(|folder| ChangedPath {
        path: folder.path.clone(),
        status: StatusEntry::untracked(&folder.path).status_code.to_string(),
        old_path: None,
        folded_files: Some(u32::try_from(folder.files).unwrap_or(u32::MAX)),
    });
    Ok(files.chain(folders).collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::get_changed_files;
    use crate::shared::git_cli::run_git;

    async fn git(repo: &Path, args: &[&str]) {
        run_git(args, repo).await.unwrap();
    }

    /// The names, codes and old names the counted listing gives.
    #[tokio::test]
    async fn paths_match_the_counted_listing() {
        let temp = tempfile::tempdir().unwrap();
        let repo = temp.path();
        for args in [
            &["init", "-q", "-b", "main"][..],
            &["config", "user.email", "test@example.com"],
            &["config", "user.name", "Test"],
            &["config", "commit.gpgsign", "false"],
        ] {
            git(repo, args).await;
        }
        std::fs::write(repo.join("old é.rs"), "one\ntwo\nthree\n").unwrap();
        std::fs::write(repo.join("kept.rs"), "one\n").unwrap();
        git(repo, &["add", "."]).await;
        git(repo, &["commit", "-q", "-m", "seed"]).await;
        git(repo, &["checkout", "-q", "-b", "feature"]).await;
        git(repo, &["mv", "old é.rs", "new é.rs"]).await;
        git(repo, &["commit", "-q", "-m", "rename"]).await;
        std::fs::write(repo.join("kept.rs"), "two\n").unwrap();
        std::fs::write(repo.join("fresh.rs"), "x\n").unwrap();

        let branch = branch_changed_paths(repo, "main").await.unwrap();
        assert_eq!(branch.len(), 1);
        assert_eq!(branch[0].old_path.as_deref(), Some("old é.rs"));
        let uncommitted = uncommitted_paths(repo).await.unwrap();
        assert_eq!(uncommitted.len(), 2);
        for (mode, paths) in [("branch", branch), ("uncommitted", uncommitted)] {
            let counted = get_changed_files(repo, mode, Some("main"), None)
                .await
                .unwrap();
            let counted: Vec<_> = counted
                .into_iter()
                .map(|file| ChangedPath {
                    path: file.file,
                    status: file.status,
                    old_path: file.old_file,
                    folded_files: file.folded_files,
                })
                .collect();
            assert_eq!(paths, counted, "{mode}");
        }

        let error = branch_changed_paths(repo, "gone").await.unwrap_err();
        assert!(
            error.to_string().contains("'gone' does not exist"),
            "{error}"
        );
    }
}
