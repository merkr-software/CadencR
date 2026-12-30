//! Opening a merge request on GitLab, or finding the one a branch has.

use serde::Deserialize;
use serde_json::json;

use super::{encoded_project, gitlab_auth, gitlab_get, map_merge_request, GitLabMergeRequest};
use crate::forge::creation::{CreationBase, NewPr};
use crate::forge::provider::{ForgeContext, ForgeError, PrSummary};

/// GitLab has no draft field to write: the title says it.
const DRAFT_PREFIX: &str = "Draft: ";

#[derive(Deserialize)]
struct Project {
    path_with_namespace: String,
    forked_from_project: Option<ParentProject>,
}

#[derive(Deserialize)]
struct ParentProject {
    path_with_namespace: String,
}

#[derive(Deserialize)]
struct FoundMergeRequest {
    source_project_id: Option<u64>,
    target_project_id: Option<u64>,
    #[serde(flatten)]
    request: GitLabMergeRequest,
}

/// Always this project: merge requests are followed in it alone, so one sent
/// from a fork to its parent would be lost sight of.
pub(super) async fn base(ctx: &ForgeContext) -> Result<CreationBase, ForgeError> {
    let url = format!("{}/projects/{}", ctx.api_base_url, encoded_project(ctx));
    let project: Project = ctx.http.request_json(gitlab_get(ctx, &url)).await?;
    Ok(CreationBase {
        repository: project.path_with_namespace,
        fork_of: project
            .forked_from_project
            .map(|parent| parent.path_with_namespace),
    })
}

pub(super) async fn find_open(
    ctx: &ForgeContext,
    branch: &str,
) -> Result<Option<PrSummary>, ForgeError> {
    let request = gitlab_get(ctx, &merge_requests_url(ctx)).query(&[
        ("state", "opened"),
        ("source_branch", branch),
        ("per_page", "20"),
    ]);
    let found: Vec<FoundMergeRequest> = ctx.http.request_json(request).await?;
    Ok(found
        .into_iter()
        // A fork may have proposed a branch of the same name.
        .find(|found| found.source_project_id == found.target_project_id)
        .map(|found| map_merge_request(found.request, ctx.remote.host)))
}

pub(super) async fn create(ctx: &ForgeContext, new_pr: &NewPr) -> Result<PrSummary, ForgeError> {
    let body = json!({
        "source_branch": new_pr.source_branch,
        "target_branch": new_pr.target_branch,
        "title": title(new_pr),
        "description": new_pr.body_markdown,
    });
    let request = gitlab_auth(ctx, ctx.http.post(&merge_requests_url(ctx))).json(&body);
    let created: GitLabMergeRequest = ctx.http.request_created(request).await?;
    Ok(map_merge_request(created, ctx.remote.host))
}

fn title(new_pr: &NewPr) -> String {
    let title = &new_pr.title;
    let marked = ["draft:", "[draft]", "(draft)"]
        .iter()
        .any(|mark| title.to_lowercase().starts_with(mark));
    if !new_pr.draft || marked {
        return title.clone();
    }
    crate::forge::creation::clip_title(&format!("{DRAFT_PREFIX}{title}"))
}

fn merge_requests_url(ctx: &ForgeContext) -> String {
    format!(
        "{}/projects/{}/merge_requests",
        ctx.api_base_url,
        encoded_project(ctx)
    )
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::forge::creation::test_support::{new_pr, FakeForge};
    use crate::forge::test_support::fixture;
    use crate::host::GitHost;

    const REQUESTS: &str = "/projects/acme%2Frepo/merge_requests";

    #[tokio::test]
    async fn a_draft_merge_request_says_so_in_its_title() {
        let route = format!("POST {REQUESTS}");
        let created = fixture("gitlab_merge_requests")[0].clone();
        let forge = FakeForge::start(GitHost::GitLab).answer(&route, 201, created);

        let pr = create(&forge.context(), &new_pr(true)).await.unwrap();

        assert_eq!((pr.number, pr.state), (23, crate::forge::PrState::Draft));
        assert_eq!(pr.pr_label, "Merge request");
        assert_eq!(
            forge.sent(&route).body,
            json!({
                "source_branch": "feature/forge",
                "target_branch": "main",
                "title": "Draft: Add forge integration",
                "description": "Why and how",
            })
        );
    }

    #[test]
    fn a_title_is_marked_once_and_only_for_a_draft() {
        let with = |text: &str, draft: bool| {
            title(&NewPr {
                title: text.into(),
                ..new_pr(draft)
            })
        };
        assert_eq!(with("Add it", false), "Add it");
        assert_eq!(with("draft: Add it", true), "draft: Add it");
    }

    #[tokio::test]
    async fn a_fork_s_branch_of_the_same_name_is_not_this_one() {
        let route = format!("GET {REQUESTS}");
        let mut requests = fixture("gitlab_merge_requests");
        requests[0]["source_project_id"] = json!(2);
        requests[0]["target_project_id"] = json!(1);
        let forge = FakeForge::start(GitHost::GitLab).answer(&route, 200, requests.clone());
        assert_eq!(find_open(&forge.context(), "feature/forge").await, Ok(None));

        requests[0]["source_project_id"] = json!(1);
        let forge = FakeForge::start(GitHost::GitLab).answer(&route, 200, requests);
        let found = find_open(&forge.context(), "feature/forge").await.unwrap();
        assert_eq!(found.map(|pr| pr.number), Some(23));
        assert!(forge
            .sent(&route)
            .query
            .contains("source_branch=feature%2Fforge"));
    }

    #[tokio::test]
    async fn a_refusal_and_a_fork_are_reported_as_gitlab_says_them() {
        let refusal = json!({
            "message": ["Another open merge request already exists for this source branch: !5"]
        });
        let forge = FakeForge::start(GitHost::GitLab)
            .answer(&format!("POST {REQUESTS}"), 409, refusal)
            .answer(
                "GET /projects/acme%2Frepo",
                200,
                json!({
                    "path_with_namespace": "acme/repo",
                    "forked_from_project": { "path_with_namespace": "group/repo" }
                }),
            );
        let context = forge.context();

        assert_eq!(
            create(&context, &new_pr(false)).await,
            Err(ForgeError::Refused(
                "Another open merge request already exists for this source branch: !5".into()
            ))
        );
        let base = base(&context).await.unwrap();
        assert_eq!(base.repository, "acme/repo");
        assert_eq!(base.fork_of.as_deref(), Some("group/repo"));
    }
}
