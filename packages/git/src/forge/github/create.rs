//! Opening a pull request on GitHub, or finding the one a branch has.

use serde_json::json;

use super::{github_auth, github_get, map_pull, GitHubPull};
use crate::forge::creation::{CreationBase, NewPr};
use crate::forge::github_repository::{resolve_pull_repo, PullRepo};
use crate::forge::provider::{ForgeContext, ForgeError, PrSummary};

/// The parent repository when this one is a fork, as on GitHub's own page.
pub(super) async fn base(ctx: &ForgeContext) -> Result<CreationBase, ForgeError> {
    let repo = resolve_pull_repo(ctx).await?;
    Ok(CreationBase {
        fork_of: repo.head_full_name.map(|_| repo.api_full_name.clone()),
        repository: repo.api_full_name,
    })
}

pub(super) async fn find_open(
    ctx: &ForgeContext,
    branch: &str,
) -> Result<Option<PrSummary>, ForgeError> {
    let repo = resolve_pull_repo(ctx).await?;
    let request = github_get(ctx, &pulls_url(ctx, &repo)).query(&[
        ("state", "open"),
        ("head", &format!("{}:{branch}", owner(head_repo(&repo)))),
        ("per_page", "20"),
    ]);
    let pulls: Vec<GitHubPull> = ctx.http.request_json(request).await?;
    Ok(pulls
        .into_iter()
        // `head` names an owner, who may have two forks of the same project.
        .find(|pull| {
            pull.head.reference == branch
                && pull
                    .head
                    .repo
                    .as_ref()
                    .is_some_and(|head| head.full_name.eq_ignore_ascii_case(head_repo(&repo)))
        })
        .map(|pull| map_pull(pull, ctx.remote.host)))
}

pub(super) async fn create(ctx: &ForgeContext, new_pr: &NewPr) -> Result<PrSummary, ForgeError> {
    let repo = resolve_pull_repo(ctx).await?;
    let mut body = json!({
        "title": new_pr.title,
        "body": new_pr.body_markdown,
        "head": new_pr.source_branch,
        "base": new_pr.target_branch,
        "draft": new_pr.draft,
    });
    if let Some(fork) = repo.head_full_name.as_deref() {
        body["head"] = json!(format!("{}:{}", owner(fork), new_pr.source_branch));
        // The owner alone does not say which repository when it has both.
        if owner(fork).eq_ignore_ascii_case(owner(&repo.api_full_name)) {
            body["head_repo"] = json!(fork.rsplit('/').next());
        }
    }
    let request = github_auth(ctx, ctx.http.post(&pulls_url(ctx, &repo))).json(&body);
    let pull: GitHubPull = ctx.http.request_created(request).await?;
    Ok(map_pull(pull, ctx.remote.host))
}

fn pulls_url(ctx: &ForgeContext, repo: &PullRepo) -> String {
    format!("{}/repos/{}/pulls", ctx.api_base_url, repo.api_full_name)
}

fn head_repo(repo: &PullRepo) -> &str {
    repo.head_full_name
        .as_deref()
        .unwrap_or(&repo.api_full_name)
}

fn owner(full_name: &str) -> &str {
    full_name.split('/').next().unwrap_or(full_name)
}

#[cfg(test)]
mod tests {
    use serde_json::{json, Value};

    use super::*;
    use crate::forge::creation::test_support::{new_pr, FakeForge};
    use crate::forge::test_support::fixture;
    use crate::host::GitHost;

    fn repo() -> Value {
        json!({ "full_name": "acme/repo", "fork": false })
    }

    #[tokio::test]
    async fn a_pull_request_carries_the_form_and_its_draft_state() {
        let mut created = fixture("github_pulls")[0].clone();
        created["draft"] = json!(true);
        let forge = FakeForge::start(GitHost::GitHub)
            .answer("GET /repos/acme/repo", 200, repo())
            .answer("POST /repos/acme/repo/pulls", 201, created);

        let pr = create(&forge.context(), &new_pr(true)).await.unwrap();

        assert_eq!((pr.number, pr.state), (17, crate::forge::PrState::Draft));
        assert_eq!(
            forge.sent("POST /repos/acme/repo/pulls").body,
            json!({
                "title": "Add forge integration",
                "body": "Why and how",
                "head": "feature/forge",
                "base": "main",
                "draft": true,
            })
        );
    }

    #[tokio::test]
    async fn a_fork_proposes_its_branch_to_the_parent() {
        let fork = json!({
            "full_name": "acme/repo", "fork": true, "parent": { "full_name": "upstream/repo" }
        });
        let forge = FakeForge::start(GitHost::GitHub)
            .answer("GET /repos/acme/repo", 200, fork)
            .answer(
                "GET /repos/upstream/repo/pulls",
                200,
                fixture("github_pulls"),
            )
            .answer(
                "POST /repos/upstream/repo/pulls",
                201,
                fixture("github_pulls")[0].clone(),
            );
        let context = forge.context();

        let base = base(&context).await.unwrap();
        assert_eq!(base.repository, "upstream/repo");
        assert_eq!(base.fork_of.as_deref(), Some("upstream/repo"));
        create(&context, &new_pr(false)).await.unwrap();
        let sent = forge.sent("POST /repos/upstream/repo/pulls").body;
        assert_eq!(sent["head"], "acme:feature/forge");
        assert_eq!(sent.get("head_repo"), None);
    }

    #[tokio::test]
    async fn the_open_pull_request_of_a_branch_is_asked_by_name() {
        let forge = FakeForge::start(GitHost::GitHub)
            .answer("GET /repos/acme/repo", 200, repo())
            .answer("GET /repos/acme/repo/pulls", 200, fixture("github_pulls"));
        let context = forge.context();

        let found = find_open(&context, "feature/forge").await.unwrap();
        assert_eq!(found.map(|pr| pr.number), Some(17));
        assert!(forge
            .sent("GET /repos/acme/repo/pulls")
            .query
            .contains("head=acme%3Afeature%2Fforge"));
        assert_eq!(find_open(&context, "feature/other").await.unwrap(), None);
    }

    #[tokio::test]
    async fn a_refusal_keeps_githubs_own_reason() {
        let refusal = json!({
            "message": "Validation Failed",
            "errors": [{ "resource": "PullRequest", "code": "custom",
                "message": "No commits between main and feature/forge" }]
        });
        let forge = FakeForge::start(GitHost::GitHub)
            .answer("GET /repos/acme/repo", 200, repo())
            .answer("POST /repos/acme/repo/pulls", 422, refusal);

        assert_eq!(
            create(&forge.context(), &new_pr(false)).await,
            Err(ForgeError::Refused(
                "Validation Failed: No commits between main and feature/forge".into()
            ))
        );
    }
}
