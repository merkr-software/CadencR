//! Opening a pull request on Bitbucket Cloud, or finding the one a branch has.

use serde::Deserialize;
use serde_json::json;

use super::merge::repo_url;
use super::{authorize, bitbucket_get, map_pull, BitbucketPage, BitbucketPull};
use crate::forge::creation::{CreationBase, NewPr};
use crate::forge::provider::{ForgeContext, ForgeError, PrSummary};

#[derive(Deserialize)]
struct Repository {
    full_name: String,
    parent: Option<ParentRepository>,
}

#[derive(Deserialize)]
struct ParentRepository {
    full_name: String,
}

/// Always this repository: pull requests are followed in it alone, so one sent
/// from a fork to its parent would be lost sight of.
pub(super) async fn base(ctx: &ForgeContext) -> Result<CreationBase, ForgeError> {
    let url = repo_url(ctx);
    let repository: Repository = ctx.http.request_json(bitbucket_get(ctx, &url)?).await?;
    Ok(CreationBase {
        repository: repository.full_name,
        fork_of: repository.parent.map(|parent| parent.full_name),
    })
}

pub(super) async fn find_open(
    ctx: &ForgeContext,
    branch: &str,
) -> Result<Option<PrSummary>, ForgeError> {
    let query = format!(
        r#"state="OPEN" AND source.branch.name="{}" AND source.repository.full_name="{}/{}""#,
        escaped(branch),
        escaped(&ctx.remote.owner),
        escaped(&ctx.remote.repo),
    );
    let request = bitbucket_get(ctx, &pulls_url(ctx))?.query(&[("q", query.as_str())]);
    let page: BitbucketPage<BitbucketPull> = ctx.http.request_json(request).await?;
    Ok(page
        .values
        .into_iter()
        .find(|pull| pull.source.branch.name == branch)
        .map(|pull| map_pull(pull, ctx.remote.host)))
}

pub(super) async fn create(ctx: &ForgeContext, new_pr: &NewPr) -> Result<PrSummary, ForgeError> {
    let body = json!({
        "title": new_pr.title,
        "description": new_pr.body_markdown,
        "source": { "branch": { "name": new_pr.source_branch } },
        "destination": { "branch": { "name": new_pr.target_branch } },
        "draft": new_pr.draft,
    });
    let request = authorize(ctx, ctx.http.post(&pulls_url(ctx)))?.json(&body);
    let pull: BitbucketPull = ctx.http.request_created(request).await?;
    Ok(map_pull(pull, ctx.remote.host))
}

fn pulls_url(ctx: &ForgeContext) -> String {
    format!("{}/pullrequests", repo_url(ctx))
}

/// `value` inside a quoted string of Bitbucket's query language.
fn escaped(value: &str) -> String {
    value.replace('\\', r"\\").replace('"', "\\\"")
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::forge::creation::test_support::{new_pr, FakeForge};
    use crate::forge::test_support::fixture;
    use crate::host::GitHost;

    const PULLS: &str = "/repositories/acme/repo/pullrequests";

    #[tokio::test]
    async fn a_pull_request_names_its_two_branches() {
        let route = format!("POST {PULLS}");
        let mut created = fixture("bitbucket_pullrequests")["values"][0].clone();
        created["draft"] = json!(true);
        let forge = FakeForge::start(GitHost::Bitbucket).answer(&route, 201, created);

        let pr = create(&forge.context(), &new_pr(true)).await.unwrap();

        assert_eq!((pr.number, pr.state), (9, crate::forge::PrState::Draft));
        assert_eq!(
            forge.sent(&route).body,
            json!({
                "title": "Add forge integration",
                "description": "Why and how",
                "source": { "branch": { "name": "feature/forge" } },
                "destination": { "branch": { "name": "main" } },
                "draft": true,
            })
        );
    }

    #[tokio::test]
    async fn the_open_pull_request_of_a_branch_is_asked_by_name() {
        let route = format!("GET {PULLS}");
        let pulls = fixture("bitbucket_pullrequests");
        let forge = FakeForge::start(GitHost::Bitbucket).answer(&route, 200, pulls);

        let found = find_open(&forge.context(), "feature/forge").await.unwrap();

        assert_eq!(found.map(|pr| pr.number), Some(9));
        let query = forge.sent(&route).query;
        assert!(
            query.contains("source.branch.name%3D%22feature%2Fforge%22"),
            "{query}"
        );
        assert_eq!(escaped(r#"a"b"#), r#"a\"b"#);
    }

    #[tokio::test]
    async fn a_refusal_and_a_fork_are_reported_as_bitbucket_says_them() {
        let refusal = json!({
            "type": "error",
            "error": { "message": "There are no changes to be pulled" }
        });
        let forge = FakeForge::start(GitHost::Bitbucket)
            .answer(&format!("POST {PULLS}"), 400, refusal)
            .answer(
                "GET /repositories/acme/repo",
                200,
                json!({ "full_name": "acme/repo", "parent": { "full_name": "team/repo" } }),
            );
        let context = forge.context();

        assert_eq!(
            create(&context, &new_pr(false)).await,
            Err(ForgeError::Refused(
                "There are no changes to be pulled".into()
            ))
        );
        assert_eq!(
            base(&context).await.unwrap().fork_of.as_deref(),
            Some("team/repo")
        );
    }
}
