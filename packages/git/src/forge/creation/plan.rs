//! What the creation form opens with, read from this machine only.

use super::branch::{
    base_revision, commit_count, commits, head_branch, push_state, remote_branches, target_name,
    unproposed_count,
};
use super::model::{PrCreationPlan, PrFollowUp};
use super::template;
use super::text::{self, BranchCommits};
use crate::error::AppError;
use crate::forge::auth::host_configs;
use crate::forge::effective_kind;
use crate::forge::provider::proposal_noun;
use crate::host::{compare_url, detect_origin_remote, RemoteInfo};
use crate::state::GitState;
use crate::workflow_service::resolve_target_branch;

pub async fn plan(
    state: &GitState,
    feature_id: i64,
    target: Option<&str>,
) -> Result<PrCreationPlan, AppError> {
    let head = head_branch(state, feature_id).await?;
    let root = head.root.as_path();
    let remote = origin(root).await?;
    let wanted = match target.map(str::trim).filter(|target| !target.is_empty()) {
        Some(target) => target.to_string(),
        None => resolve_target_branch(state, feature_id, root).await?,
    };
    let target_branch = target_name(root, &head.name, &wanted).await?;
    let base = base_revision(root, &target_branch).await?;
    let (target_branches, (push_state, unpushed_count)) =
        tokio::try_join!(remote_branches(root), push_state(root, &head))?;
    let (commit_count, commits, template) = match base.as_deref() {
        Some(base) => tokio::try_join!(
            commit_count(root, base, &head.sha),
            commits(root, base, &head.sha),
            template::find(root, base, remote.host),
        )?,
        None => (0, BranchCommits::default(), None),
    };
    let suggested = text::suggest(
        &commits,
        &head.name,
        template.as_ref().map(|template| template.text.as_str()),
    );
    Ok(PrCreationPlan {
        feature_id,
        compare_url: compare_url(&remote, &target_branch, &head.name),
        pr_label: proposal_noun(remote.host).into(),
        target_branches: target_branches
            .into_iter()
            .filter(|branch| *branch != head.name)
            .collect(),
        head_branch: head.name,
        head_sha: head.sha,
        target_branch,
        commit_count,
        push_state,
        unpushed_count,
        suggested_title: suggested.title,
        suggested_body: suggested.body,
        template_path: template.map(|template| template.path),
    })
}

/// Whether a branch whose proposal was merged has something new to propose. Its
/// distance from the target cannot say: a squash leaves every commit ahead.
pub async fn follow_up(
    state: &GitState,
    feature_id: i64,
    proposed_sha: &str,
) -> Result<PrFollowUp, AppError> {
    let head = head_branch(state, feature_id).await?;
    let root = head.root.as_path();
    let wanted = resolve_target_branch(state, feature_id, root).await?;
    let target = target_name(root, &head.name, &wanted).await?;
    let commit_count = match base_revision(root, &target).await? {
        Some(base) => unproposed_count(root, &base, &head.sha, proposed_sha).await?,
        None => 0,
    };
    Ok(PrFollowUp { commit_count })
}

/// The `origin` remote, as the forge the user said it is.
pub async fn origin(root: &std::path::Path) -> Result<RemoteInfo, AppError> {
    let mut remote = detect_origin_remote(root).await?.ok_or_else(|| {
        super::branch::refused(
            "PR_NO_REMOTE",
            "This repository has no remote named origin on a hosting service.",
        )
    })?;
    remote.host = effective_kind(remote.host, host_configs()?.get(&remote.hostname));
    Ok(remote)
}

#[cfg(test)]
mod tests {
    use super::super::model::PrPushState;
    use super::*;
    use crate::forge::creation::test_support::Repo;

    #[tokio::test]
    async fn the_form_opens_with_the_commits_and_the_state_of_the_branch() {
        let repo = Repo::new().await;
        repo.git(&["checkout", "-q", "main"]);
        repo.commit(
            ".github/pull_request_template.md",
            "## Tests\n",
            "chore: template",
        );
        repo.git(&["push", "-q", "origin", "main"]);
        repo.git(&["checkout", "-q", "-B", "feature/work"]);
        repo.commit("a.txt", "a\n", "feat: a");

        let first = plan(&repo.state, 1, None).await.unwrap();
        assert_eq!(first.head_branch, "feature/work");
        assert_eq!(first.target_branch, "main");
        assert_eq!(first.target_branches, ["main"]);
        assert_eq!(first.push_state, PrPushState::NotPushed);
        assert_eq!(first.commit_count, 1);
        assert_eq!(first.suggested_title, "feat: a");
        assert_eq!(first.suggested_body, "## Tests");
        assert_eq!(first.pr_label, "Pull request");
        assert_eq!(
            first.template_path.as_deref(),
            Some(".github/pull_request_template.md")
        );

        repo.git(&["push", "-q", "origin", "HEAD"]);
        assert_eq!(
            plan(&repo.state, 1, None).await.unwrap().push_state,
            PrPushState::Pushed
        );
        repo.commit("b.txt", "b\n", "feat: b");
        let last = plan(&repo.state, 1, None).await.unwrap();
        assert_eq!(last.push_state, PrPushState::Ahead);
        assert_eq!(last.unpushed_count, 1);
        assert_eq!(last.suggested_body, "- feat: a\n- feat: b\n\n## Tests");

        repo.git(&["commit", "-q", "--amend", "-m", "feat: b again"]);
        repo.git(&["reset", "-q", "--soft", "HEAD~2"]);
        repo.git(&["commit", "-q", "-m", "feat: a rewritten"]);
        let rewritten = plan(&repo.state, 1, None).await.unwrap();
        assert_eq!(rewritten.push_state, PrPushState::Diverged);
    }

    #[tokio::test]
    async fn a_branch_with_nothing_of_its_own_and_a_branch_equal_to_its_target_say_so() {
        let repo = Repo::new().await;
        let empty = plan(&repo.state, 1, None).await.unwrap();
        assert_eq!(empty.commit_count, 0);
        assert_eq!(empty.suggested_title, "Work");

        repo.git(&["checkout", "-q", "main"]);
        let same = plan(&repo.state, 1, Some("main")).await.unwrap();
        assert_eq!(same.target_branch, same.head_branch);
    }

    #[tokio::test]
    async fn only_commits_made_after_a_squashed_proposal_are_new() {
        let repo = Repo::new().await;
        repo.commit("a.txt", "a\n", "feat: a");
        let proposed = head_branch(&repo.state, 1).await.unwrap().sha;
        repo.git(&["checkout", "-q", "main"]);
        repo.git(&["merge", "-q", "--squash", "feature/work"]);
        repo.git(&["commit", "-q", "-m", "feat: a (#1)"]);
        repo.git(&["push", "-q", "origin", "main"]);
        repo.git(&["checkout", "-q", "feature/work"]);
        let gained = async |sha: &str| follow_up(&repo.state, 1, sha).await.unwrap().commit_count;

        assert_eq!(gained(&proposed).await, 0);
        repo.git(&["merge", "-q", "--no-edit", "main"]);
        assert_eq!(gained(&proposed).await, 0, "an update brings nothing");
        repo.commit("b.txt", "b\n", "feat: b");
        assert_eq!(gained(&proposed).await, 1);
        assert_eq!(gained(&proposed[..12]).await, 1, "Bitbucket shortens it");
        assert_eq!(gained(&"0".repeat(40)).await, 0, "never fetched");
    }

    #[tokio::test]
    async fn a_detached_checkout_has_no_branch_to_propose() {
        let repo = Repo::new().await;
        repo.git(&["checkout", "-q", "--detach"]);
        let error = plan(&repo.state, 1, None).await.unwrap_err();
        assert_eq!(error.code(), "PR_NO_BRANCH");
    }
}
