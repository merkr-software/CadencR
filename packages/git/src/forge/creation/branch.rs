//! The branch being proposed, as Git knows it on this machine.

use std::path::{Path, PathBuf};

use axum::http::StatusCode;

use super::model::PrPushState;
use super::text::{BranchCommit, BranchCommits};
use crate::commands::{get_original_branch, origin_head};
use crate::error::AppError;
use crate::git_status::ahead_behind;
use crate::refs::normalize_branch_identity;
use crate::service::resolve_feature_git_dir;
use crate::shared::git_cli::{
    git_ref_resolves_background, guard_positionals, ref_exists_exactly, run_git_background,
    run_git_probe_background,
};
use crate::state::GitState;

/// Commits read to write a description. A longer branch is summed up.
const MAX_COMMITS: u32 = 200;
const RECORD: char = '\x1e';
const FIELD: char = '\x1f';

/// The conversation's checked-out branch and the directory Git runs in.
pub struct HeadBranch {
    pub root: PathBuf,
    pub name: String,
    pub sha: String,
}

pub async fn head_branch(state: &GitState, feature_id: i64) -> Result<HeadBranch, AppError> {
    let dir = resolve_feature_git_dir(state, feature_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("feature {feature_id} has no git path")))?;
    let (branch, sha) = dir
        .checked(async {
            let head = ["symbolic-ref", "--quiet", "HEAD"];
            let commit = ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"];
            tokio::try_join!(
                run_git_probe_background(&head, &dir.root),
                run_git_probe_background(&commit, &dir.root),
            )
        })
        .await?;
    let line = |output: Option<String>| {
        let output = output?.trim().to_string();
        (!output.is_empty()).then_some(output)
    };
    match (line(branch), line(sha)) {
        (Some(name), Some(sha)) => Ok(HeadBranch {
            root: dir.root,
            name: normalize_branch_identity(&name).to_string(),
            sha,
        }),
        (None, _) => Err(refused(
            "PR_NO_BRANCH",
            "No branch is checked out here. Check one out, then try again.",
        )),
        (_, None) => Err(refused(
            "PR_NO_COMMIT",
            "This branch has no commit yet. Commit your changes, then try again.",
        )),
    }
}

/// A request the state of the branch does not allow, with a stable code.
pub fn refused(code: &'static str, message: impl Into<String>) -> AppError {
    AppError::coded(StatusCode::CONFLICT, code, message)
}

/// `target`, or where the branch would merge by default, as a bare name.
pub async fn target_name(root: &Path, head: &str, target: &str) -> Result<String, AppError> {
    let target = normalize_branch_identity(target);
    if target != head && !target.is_empty() {
        return Ok(target.to_string());
    }
    // The conversation compares with its own branch (work on the default
    // branch, say): the remote's default is the only other likely target.
    let default = match origin_head(root).await? {
        Some(default) => Some(default),
        None => get_original_branch(root, head).await?,
    };
    Ok(default
        .as_deref()
        .map(normalize_branch_identity)
        .unwrap_or("main")
        .to_string())
}

/// What to compare the branch with: the remote's copy of `target`, which is
/// what the forge will compare with, else a local branch of that name.
pub async fn base_revision(root: &Path, target: &str) -> Result<Option<String>, AppError> {
    guard_positionals(&[target])?;
    for candidate in [
        format!("refs/remotes/origin/{target}"),
        format!("refs/heads/{target}"),
    ] {
        if ref_exists_exactly(&candidate, root).await? {
            return Ok(Some(candidate));
        }
    }
    Ok(None)
}

/// Names of the branches `origin` had at the last fetch.
pub async fn remote_branches(root: &Path) -> Result<Vec<String>, AppError> {
    let args = [
        "for-each-ref",
        "--sort=-committerdate",
        "--format=%(refname)",
        "refs/remotes/origin",
    ];
    let refs = run_git_background(&args, root).await?;
    Ok(refs
        .lines()
        .filter_map(|name| name.strip_prefix("refs/remotes/origin/"))
        .filter(|name| *name != "HEAD")
        .map(str::to_string)
        .collect())
}

/// Where the branch stands against its copy on `origin`, and how many of its
/// commits are missing there. Read against the branch of the same name, the
/// one a proposal is made from, whatever its upstream is configured to.
pub async fn push_state(root: &Path, head: &HeadBranch) -> Result<(PrPushState, u32), AppError> {
    let remote = format!("refs/remotes/origin/{}", head.name);
    if !ref_exists_exactly(&remote, root).await? {
        return Ok((PrPushState::NotPushed, 0));
    }
    let (ahead, behind) = ahead_behind(root, &head.sha, &remote).await?;
    let state = match (ahead, behind) {
        (0, _) => PrPushState::Pushed,
        (_, 0) => PrPushState::Ahead,
        _ => PrPushState::Diverged,
    };
    Ok((state, ahead))
}

/// Commits of the branch its target does not have, as the forge counts them.
pub async fn commit_count(root: &Path, base: &str, head: &str) -> Result<u32, AppError> {
    count(root, &["rev-list", "--count"], base, head).await
}

/// Commits of the branch that neither its target nor `proposed`, the last
/// commit of a finished proposal, has. Merges are left out: updating the branch
/// from its target after a squash makes one, and brings nothing to propose.
pub async fn unproposed_count(
    root: &Path,
    base: &str,
    head: &str,
    proposed: &str,
) -> Result<u32, AppError> {
    let proposed = format!("{proposed}^{{commit}}");
    if !git_ref_resolves_background(&proposed, root).await? {
        // Never fetched: nothing says which commits it already had.
        return Ok(0);
    }
    let excluded = format!("^{proposed}");
    count(
        root,
        &["rev-list", "--no-merges", "--count", &excluded],
        base,
        head,
    )
    .await
}

async fn count(root: &Path, command: &[&str], base: &str, head: &str) -> Result<u32, AppError> {
    let range = format!("{base}..{head}");
    let args = [command, &[&range, "--"]].concat();
    let count = run_git_background(&args, root).await?;
    count
        .trim()
        .parse()
        .map_err(|_| AppError::git_command(format!("unexpected commit count: {count}")))
}

/// The branch's own commits, merges left out.
pub async fn commits(root: &Path, base: &str, head: &str) -> Result<BranchCommits, AppError> {
    let total = count(root, &["rev-list", "--no-merges", "--count"], base, head).await?;
    let more = total.saturating_sub(MAX_COMMITS);
    let range = format!("{base}..{head}");
    // Git counts from the newest, before it reverses.
    let skipped = format!("--skip={more}");
    let format = "--format=%x1e%s%x1f%b";
    let args = [
        "log",
        "--no-merges",
        "--reverse",
        &skipped,
        format,
        &range,
        "--",
    ];
    let log = run_git_background(&args, root).await?;
    let oldest = log
        .split(RECORD)
        .filter_map(|entry| entry.split_once(FIELD))
        .map(|(subject, body)| BranchCommit {
            subject: subject.trim().to_string(),
            body: body.trim().to_string(),
        })
        .collect();
    Ok(BranchCommits {
        oldest,
        more: more as usize,
    })
}
