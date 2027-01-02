//! Attaching an existing proposal to a conversation from its header: the open
//! ones to pick from, and the link itself.
//!
//! A conversation follows proposals through its branches
//! ([`linked_branches`](crate::linked_branches)), so attaching one links its
//! source branch and remembers its number. The forge vouches for the branch:
//! it need not have been fetched here.

use std::path::Path as FsPath;

use axum::extract::{Json, Path, Query, State};
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::Router;
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use super::creation::{creation_error, proposal_forge};
use super::provider::{FeaturePrParams, ForgeError, PrSummary};
use super::repository::FeatureForge;
use crate::error::AppError;
use crate::linked_branches::{refresh_after_change, repository, BranchOrigin, BranchRef};
use crate::service::{branch_identity, resolve_feature_git_path};
use crate::shared::git_cli::git_ref_resolves_readonly;
use crate::state::GitState;
use crate::workflow_service::same_branch_identity;

/// What it takes to recognize a proposal in a list. Not its description, which
/// can be long.
#[derive(Debug, Serialize, ToSchema)]
pub struct OpenPr {
    pub number: u64,
    pub title: String,
    pub url: String,
    pub source_branch: String,
    pub target_branch: String,
}

impl From<PrSummary> for OpenPr {
    fn from(pr: PrSummary) -> Self {
        Self {
            number: pr.number,
            title: pr.title,
            url: pr.url,
            source_branch: pr.source_branch,
            target_branch: pr.target_branch,
        }
    }
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct LinkPullRequestBody {
    pub pr_number: u64,
    /// The link the number was read from, refused with `PR_OTHER_REPOSITORY`
    /// when it is not one of this repository: the number would name another
    /// proposal here.
    #[serde(default)]
    pub url: Option<String>,
}

/// The repository's open proposals, as many as the forge gives in one page.
#[utoipa::path(get, path = "/api/git/pr/open", params(FeaturePrParams), responses((status = 200, body = Vec<OpenPr>)))]
pub async fn list_open_prs_handler(
    State(state): State<GitState>,
    Query(params): Query<FeaturePrParams>,
) -> Result<Json<Vec<OpenPr>>, AppError> {
    let forge = proposal_forge(&state, params.feature_id).await?;
    let prs = forge
        .provider
        .list_open_prs(&forge.context)
        .await
        .map_err(|error| creation_error(&error))?;
    Ok(Json(prs.into_iter().map(OpenPr::from).collect()))
}

#[utoipa::path(
    post,
    path = "/api/features/{id}/pull-requests/link",
    params(("id" = i64, Path,)),
    request_body = LinkPullRequestBody,
    responses((status = 200, body = PrSummary))
)]
pub async fn link_pull_request_handler(
    State(state): State<GitState>,
    Path(id): Path<i64>,
    Json(body): Json<LinkPullRequestBody>,
) -> Result<Json<PrSummary>, AppError> {
    let forge = proposal_forge(&state, id).await?;
    Ok(Json(link(&state, &forge, id, body).await?))
}

/// Reads the proposal `body` names, making sure a link is the one of what was
/// read. The remote alone does not tell: on a fork, the forge reads the parent's.
async fn named_proposal(
    forge: &FeatureForge,
    body: &LinkPullRequestBody,
) -> Result<PrSummary, AppError> {
    let found = forge.provider.get_pr(&forge.context, body.pr_number).await;
    let Some(link) = &body.url else {
        return found.map_err(|error| creation_error(&error));
    };
    let elsewhere = match &found {
        Ok(pr) => !is_link_of(link, repository_of(&pr.url)),
        // The number is nothing here: said of the repository when it is not this one.
        Err(ForgeError::Http(_)) => !is_link_of(link, &forge.context.remote.web_base),
        Err(_) => false,
    };
    if elsewhere {
        return Err(AppError::coded(
            StatusCode::BAD_REQUEST,
            "PR_OTHER_REPOSITORY",
            "This link belongs to another repository",
        ));
    }
    found.map_err(|error| creation_error(&error))
}

/// `https://host/owner/repo` of a proposal's link.
fn repository_of(link: &str) -> &str {
    [
        "/-/merge_requests/",
        "/merge_requests/",
        "/pull/",
        "/pulls/",
        "/pull-requests/",
    ]
    .iter()
    .find_map(|path| link.rfind(path))
    .map_or(link, |end| &link[..end])
}

fn is_link_of(link: &str, repository: &str) -> bool {
    let bare = |url: &str| {
        let url = url.split_once("://").map_or(url, |(_, rest)| rest);
        url.trim_end_matches('/').to_lowercase()
    };
    bare(repository_of(link)) == bare(repository)
}

async fn link(
    state: &GitState,
    forge: &FeatureForge,
    feature_id: i64,
    body: LinkPullRequestBody,
) -> Result<PrSummary, AppError> {
    let number = body.pr_number;
    let pr = named_proposal(forge, &body).await?;
    let branch = branch_identity(&pr.source_branch)
        .filter(|branch| !same_branch_identity(branch, &pr.target_branch))
        // A fork's `main` into `main`: here that name is the trunk.
        .ok_or_else(|| {
            AppError::BadRequest(format!(
                "#{number} comes from a fork's '{}' branch, which has the name of its target here",
                pr.source_branch
            ))
        })?;
    let stored_number = i64::try_from(number)
        .map_err(|_| AppError::BadRequest(format!("#{number} is not a valid number")))?;
    let key = BranchRef {
        feature_id,
        branch: &branch,
    };
    let target = match repository::stored_target(&state.read_pool, key).await? {
        Some(_) => None,
        None => local_target(state, feature_id, &pr.target_branch).await?,
    };
    let origin = BranchOrigin::Manual;
    repository::link_manual(&state.write_pool, key).await?;
    repository::save_pr(&state.write_pool, key, origin, stored_number, pr.state).await?;
    if let Some(target) = target {
        repository::set_target(&state.write_pool, key, origin, &target).await?;
    }
    refresh_after_change(state, feature_id).await;
    Ok(pr)
}

/// The proposal's target as a ref of this clone, the remote's copy first: it
/// is what the forge compares with. `None` when it was never fetched.
async fn local_target(
    state: &GitState,
    feature_id: i64,
    target: &str,
) -> Result<Option<String>, AppError> {
    let Some(git_path) = resolve_feature_git_path(state, feature_id).await? else {
        return Ok(None);
    };
    for candidate in [format!("origin/{target}"), target.to_string()] {
        if git_ref_resolves_readonly(&candidate, FsPath::new(&git_path)).await? {
            return Ok(Some(candidate));
        }
    }
    Ok(None)
}

pub fn link_router() -> Router<GitState> {
    Router::new()
        .route("/api/git/pr/open", get(list_open_prs_handler))
        .route(
            "/api/features/{id}/pull-requests/link",
            post(link_pull_request_handler),
        )
}

#[cfg(test)]
mod tests {
    use serde_json::{json, Value};

    use super::*;
    use crate::forge::creation::test_support::{FakeForge, Repo};
    use crate::forge::provider_for;
    use crate::forge::test_support::fixture;
    use crate::host::GitHost;

    const PULL: &str = "GET /repos/acme/repo/pulls/17";

    fn forge(source: &str, target: &str) -> FeatureForge {
        let mut pull: Value = fixture("github_pulls")[0].clone();
        pull["head"]["ref"] = json!(source);
        pull["base"]["ref"] = json!(target);
        let fake = FakeForge::start(GitHost::GitHub)
            .answer(
                "GET /repos/acme/repo",
                200,
                json!({ "full_name": "acme/repo" }),
            )
            .answer(PULL, 200, pull);
        FeatureForge {
            context: fake.context(),
            kind: GitHost::GitHub,
            provider: provider_for(GitHost::GitHub).unwrap(),
        }
    }

    fn number(pr_number: u64) -> LinkPullRequestBody {
        LinkPullRequestBody {
            pr_number,
            url: None,
        }
    }

    fn pasted(pr_number: u64, url: &str) -> LinkPullRequestBody {
        LinkPullRequestBody {
            pr_number,
            url: Some(url.into()),
        }
    }

    async fn stored(repo: &Repo) -> Vec<(String, String, Option<String>, Option<i64>)> {
        sqlx::query_as(
            "SELECT branch, origin, target_branch, pr_number FROM feature_branches \
             WHERE unlinked_at IS NULL",
        )
        .fetch_all(&repo.state.read_pool)
        .await
        .unwrap()
    }

    #[tokio::test]
    async fn a_proposal_is_attached_through_its_branch_even_when_not_fetched() {
        let repo = Repo::new().await;
        let pr = link(&repo.state, &forge("fix/elsewhere", "main"), 1, number(17))
            .await
            .unwrap();
        assert_eq!(pr.number, 17);
        assert_eq!(
            stored(&repo).await,
            vec![(
                "fix/elsewhere".into(),
                "manual".into(),
                Some("origin/main".into()),
                Some(17)
            )]
        );
    }

    #[tokio::test]
    async fn a_target_already_chosen_for_the_branch_stays() {
        let repo = Repo::new().await;
        let key = BranchRef {
            feature_id: 1,
            branch: "fix/elsewhere",
        };
        let pool = &repo.state.write_pool;
        repository::set_target(pool, key, BranchOrigin::Agent, "main")
            .await
            .unwrap();
        repository::unlink(pool, key).await.unwrap();
        repository::link_manual(pool, key).await.unwrap();
        link(&repo.state, &forge("fix/elsewhere", "main"), 1, number(17))
            .await
            .unwrap();
        let rows = stored(&repo).await;
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].2.as_deref(), Some("main"));
        assert_eq!(rows[0].3, Some(17));
    }

    #[tokio::test]
    async fn an_unknown_target_is_left_to_the_default() {
        let repo = Repo::new().await;
        link(
            &repo.state,
            &forge("fix/elsewhere", "release/9"),
            1,
            number(17),
        )
        .await
        .unwrap();
        assert_eq!(stored(&repo).await[0].2, None);
    }

    #[tokio::test]
    async fn a_link_of_this_repository_is_attached() {
        let repo = Repo::new().await;
        let forge = forge("fix/elsewhere", "main");
        let link_here = fixture("github_pulls")[0]["html_url"]
            .as_str()
            .unwrap()
            .to_string();
        link(&repo.state, &forge, 1, pasted(17, &link_here))
            .await
            .unwrap();
        assert_eq!(stored(&repo).await[0].3, Some(17));
    }

    #[tokio::test]
    async fn a_link_of_another_repository_is_refused_whether_or_not_its_number_exists_here() {
        let repo = Repo::new().await;
        let forge = forge("fix/elsewhere", "main");
        for number in [17, 4213] {
            let elsewhere = format!("https://github.com/acme/other/pull/{number}");
            let error = link(&repo.state, &forge, 1, pasted(number, &elsewhere))
                .await
                .unwrap_err();
            assert!(
                matches!(
                    &error,
                    AppError::Coded {
                        code: "PR_OTHER_REPOSITORY",
                        ..
                    }
                ),
                "{error:?}"
            );
        }
        assert!(stored(&repo).await.is_empty());
    }

    #[tokio::test]
    async fn a_link_to_a_fork_is_not_its_parent_s_proposal() {
        let repo = Repo::new().await;
        // `origin` is the fork: the forge answers with the parent's number.
        let mut forge = forge("fix/elsewhere", "main");
        forge.context.remote.web_base = "https://github.com/me/repo".into();
        let error = link(
            &repo.state,
            &forge,
            1,
            pasted(17, "https://github.com/me/repo/pull/17"),
        )
        .await
        .unwrap_err();
        assert!(matches!(
            &error,
            AppError::Coded {
                code: "PR_OTHER_REPOSITORY",
                ..
            }
        ));
        assert!(stored(&repo).await.is_empty());
    }

    #[test]
    fn a_link_names_its_whole_repository() {
        let here = "https://gitlab.com/acme/shop";
        assert!(is_link_of(
            "https://gitlab.com/acme/shop/-/merge_requests/3",
            here
        ));
        assert!(is_link_of(
            "http://GitLab.com/Acme/shop/merge_requests/3",
            here
        ));
        // A subgroup's project starts with the same path.
        assert!(!is_link_of(
            "https://gitlab.com/acme/shop/api/-/merge_requests/3",
            here
        ));
        assert!(!is_link_of(
            "https://gitlab.com/acme/shop-2/-/merge_requests/3",
            here
        ));
    }

    #[tokio::test]
    async fn a_fork_s_trunk_is_refused() {
        let repo = Repo::new().await;
        let error = link(&repo.state, &forge("main", "main"), 1, number(17))
            .await
            .unwrap_err();
        assert!(matches!(error, AppError::BadRequest(_)));
        assert!(stored(&repo).await.is_empty());
    }
}
