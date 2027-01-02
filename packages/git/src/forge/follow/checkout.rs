//! How the working copy of a conversation stands to a proposal's branch.

use std::path::Path;

use crate::error::AppError;
use crate::feature_dir::is_worktree_unavailable;
use crate::forge::creation::branch::{head_branch, HeadBranch};
use crate::git_status::ahead_behind;
use crate::refs::normalize_branch_identity;
use crate::shared::git_cli::{git_ref_resolves_background, guard_positionals, run_git_background};
use crate::state::GitState;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Checkout {
    /// Another branch is checked out, or none, or the worktree is gone.
    Elsewhere,
    OnBranch {
        /// It holds commits the forge has not seen.
        unpushed: bool,
    },
}

pub async fn read_checkout(
    state: &GitState,
    feature_id: i64,
    branch: &str,
    head_sha: &str,
) -> Result<Checkout, AppError> {
    let Some(head) = checked_out(state, feature_id).await? else {
        return Ok(Checkout::Elsewhere);
    };
    if head.name != normalize_branch_identity(branch) {
        return Ok(Checkout::Elsewhere);
    }
    Ok(Checkout::OnBranch {
        unpushed: has_unpushed(&head.root, branch, head_sha).await?,
    })
}

/// Whether this machine pushed to `branch` past `head_sha`: the forge can
/// take a while to say so.
pub async fn pushed_past(
    state: &GitState,
    feature_id: i64,
    branch: &str,
    head_sha: &str,
) -> Result<bool, AppError> {
    let Some(head) = checked_out(state, feature_id).await? else {
        return Ok(false);
    };
    let remote = remote_ref(branch);
    guard_positionals(&[head_sha, &remote])?;
    if !resolves(&head.root, head_sha).await? || !resolves(&head.root, &remote).await? {
        return Ok(false);
    }
    // In the remote branch, and not reaching all of it. Some forges shorten
    // their commits: git compares them, not us.
    let (ahead, behind) = ahead_behind(&head.root, head_sha, &remote).await?;
    Ok(ahead == 0 && behind > 0)
}

async fn checked_out(state: &GitState, feature_id: i64) -> Result<Option<HeadBranch>, AppError> {
    match head_branch(state, feature_id).await {
        Ok(head) => Ok(Some(head)),
        Err(error)
            if is_worktree_unavailable(&error)
                || matches!(error.code(), "PR_NO_BRANCH" | "PR_NO_COMMIT") =>
        {
            Ok(None)
        }
        Err(error) => Err(error),
    }
}

async fn has_unpushed(root: &Path, branch: &str, head_sha: &str) -> Result<bool, AppError> {
    let mut known = Vec::new();
    for reference in [head_sha.to_string(), remote_ref(branch)] {
        // A commit someone else pushed is not here until the next fetch.
        if !reference.is_empty() && resolves(root, &reference).await? {
            known.push(reference);
        }
    }
    if known.is_empty() {
        return Ok(false);
    }
    let mut revisions = vec!["HEAD", "--not"];
    revisions.extend(known.iter().map(String::as_str));
    Ok(count(root, &revisions).await? > 0)
}

fn remote_ref(branch: &str) -> String {
    format!("refs/remotes/origin/{}", normalize_branch_identity(branch))
}

async fn resolves(root: &Path, reference: &str) -> Result<bool, AppError> {
    git_ref_resolves_background(&format!("{reference}^{{commit}}"), root).await
}

async fn count(root: &Path, revisions: &[&str]) -> Result<u64, AppError> {
    let mut args = vec!["rev-list", "--count"];
    args.extend(revisions);
    args.push("--");
    let output = run_git_background(&args, root).await?;
    output
        .trim()
        .parse()
        .map_err(|_| AppError::git_command(format!("git rev-list --count printed {output:?}")))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::forge::creation::test_support::Repo;

    const BRANCH: &str = "feature/work";

    async fn sha(repo: &Repo, reference: &str) -> String {
        run_git_background(&["rev-parse", reference], &repo.work())
            .await
            .unwrap()
            .trim()
            .to_string()
    }

    #[tokio::test]
    async fn a_commit_kept_here_is_told_from_a_pushed_one() {
        let repo = Repo::new().await;
        repo.commit("a.txt", "a", "first");
        repo.git(&["push", "-q", "origin", BRANCH]);
        let head = sha(&repo, "HEAD").await;
        let read = |head: String| {
            let state = repo.state.clone();
            async move { read_checkout(&state, 1, BRANCH, &head).await.unwrap() }
        };
        let past = |head: String| {
            let state = repo.state.clone();
            async move { pushed_past(&state, 1, BRANCH, &head).await.unwrap() }
        };
        assert_eq!(
            read(head.clone()).await,
            Checkout::OnBranch { unpushed: false }
        );
        assert!(!past(head.clone()).await);

        repo.commit("b.txt", "b", "second");
        assert_eq!(
            read(head.clone()).await,
            Checkout::OnBranch { unpushed: true }
        );
        assert!(!past(head.clone()).await);

        // Pushed, and the forge still shows the commit before.
        repo.git(&["push", "-q", "origin", BRANCH]);
        assert_eq!(
            read(head.clone()).await,
            Checkout::OnBranch { unpushed: false }
        );
        assert!(past(head.clone()).await);
        assert!(past(head[..12].to_string()).await);
    }

    #[tokio::test]
    async fn someone_elses_push_is_neither_ours_nor_unpushed() {
        let repo = Repo::new().await;
        repo.commit("a.txt", "a", "first");
        repo.git(&["push", "-q", "origin", BRANCH]);
        let theirs = "0123456789012345678901234567890123456789";
        assert_eq!(
            read_checkout(&repo.state, 1, BRANCH, theirs).await.unwrap(),
            Checkout::OnBranch { unpushed: false }
        );
        assert!(!pushed_past(&repo.state, 1, BRANCH, theirs).await.unwrap());
    }

    #[tokio::test]
    async fn another_branch_or_a_detached_head_is_elsewhere() {
        let repo = Repo::new().await;
        let head = sha(&repo, "HEAD").await;
        repo.git(&["checkout", "-q", "main"]);
        assert_eq!(
            read_checkout(&repo.state, 1, BRANCH, &head).await.unwrap(),
            Checkout::Elsewhere
        );
        repo.git(&["checkout", "-q", "--detach"]);
        assert_eq!(
            read_checkout(&repo.state, 1, BRANCH, &head).await.unwrap(),
            Checkout::Elsewhere
        );
    }
}
