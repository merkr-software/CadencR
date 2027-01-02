//! Opening the proposal: checked against the branch as it is now, never twice.
//!
//! A forge refuses a second proposal for the same branches, but not one toward
//! another target, and an answer can be lost after the proposal was opened. So
//! the branch's open proposal is looked up before asking for one, and again
//! whenever the forge did not plainly say yes.

use axum::http::StatusCode;

use super::branch::{head_branch, push_state, refused, HeadBranch};
use super::model::{NewPr, PrCreateRequest, PrCreateResponse, PrPushState};
use super::text::clip_title;
use crate::error::AppError;
use crate::forge::poller::created::publish_created_pr;
use crate::forge::poller::request_refresh;
use crate::forge::provider::{proposal_noun, ForgeError, PrState, PrSummary};
use crate::forge::repository::{feature_forge, FeatureForge, ForgeAccessError};
use crate::refs::normalize_branch_identity;
use crate::state::GitState;

/// Opens the proposal `request` describes, or returns the one its branch
/// already has. Concurrent requests for one branch share one attempt, and an
/// attempt outlives the request that started it: a client that goes away must
/// not leave a proposal nobody recorded.
pub async fn submit(
    state: &GitState,
    forge: FeatureForge,
    request: PrCreateRequest,
) -> Result<PrCreateResponse, AppError> {
    let head = head_branch(state, request.feature_id).await?;
    let new_pr = validated(&head, &request)?;
    ensure_pushed(&head).await?;
    let remote = &forge.context.remote;
    let key = format!(
        "{}/{}/{}#{}",
        remote.hostname, remote.owner, remote.repo, new_pr.source_branch
    );
    let state = state.clone();
    let attempt = tokio::spawn(async move {
        let flights = state.pr_creations.clone();
        let opened = flights.run(key, || open(&forge, &new_pr)).await;
        if let Ok(response) = &opened {
            // Each conversation that asked shows it, not only the first one.
            publish_created_pr(&state, request.feature_id, &response.pr).await;
            request_refresh(&state);
        }
        opened
    });
    attempt
        .await
        .map_err(|error| AppError::internal(format!("pull request creation stopped: {error}")))?
}

fn validated(head: &HeadBranch, request: &PrCreateRequest) -> Result<NewPr, AppError> {
    if head.name != request.head_branch || head.sha != request.head_sha {
        return Err(refused(
            "PR_BRANCH_MOVED",
            "The branch changed since this form was opened. Check the changes, then try again.",
        ));
    }
    let target = normalize_branch_identity(&request.target_branch).to_string();
    if target.is_empty() || target == head.name {
        return Err(refused(
            "PR_SAME_BRANCH",
            "Choose a target branch other than the branch you are proposing.",
        ));
    }
    let title = request.title.trim();
    if title.is_empty() {
        return Err(AppError::BadRequest("A title is required".into()));
    }
    Ok(NewPr {
        source_branch: head.name.clone(),
        target_branch: target,
        title: clip_title(title),
        body_markdown: request.body.trim().to_string(),
        draft: request.draft,
    })
}

async fn ensure_pushed(head: &HeadBranch) -> Result<(), AppError> {
    let (push_state, unpushed) = push_state(&head.root, head).await?;
    let message = match push_state {
        PrPushState::Pushed => return Ok(()),
        PrPushState::NotPushed => "This branch is not on the remote yet. Push it first.".into(),
        PrPushState::Ahead | PrPushState::Diverged => {
            format!("{unpushed} commit(s) of this branch are not on the remote yet. Push first.")
        }
    };
    Err(refused("PR_BRANCH_NOT_PUSHED", message))
}

async fn open(forge: &FeatureForge, new_pr: &NewPr) -> Result<PrCreateResponse, AppError> {
    let branch = new_pr.source_branch.as_str();
    let existing = forge
        .provider
        .find_open_pr(&forge.context, branch)
        .await
        .map_err(|error| creation_error(&error))?;
    if let Some(pr) = existing {
        return Ok(already_open(pr));
    }
    let error = match forge.provider.create_pr(&forge.context, new_pr).await {
        Ok(pr) => return Ok(opened(pr, new_pr)),
        Err(error) => error,
    };
    // Setup and rate-limit failures stopped before anything was written.
    let maybe_opened = !matches!(
        error,
        ForgeError::Authentication(_) | ForgeError::Configuration(_) | ForgeError::RateLimited(_)
    );
    if !maybe_opened {
        return Err(creation_error(&error));
    }
    match forge.provider.find_open_pr(&forge.context, branch).await {
        // The answer was lost, not the proposal: it carries our own words.
        Ok(Some(pr)) if !matches!(error, ForgeError::Refused(_)) && is_ours(&pr, new_pr) => {
            Ok(opened(pr, new_pr))
        }
        Ok(Some(pr)) => Ok(already_open(pr)),
        _ if matches!(error, ForgeError::Refused(_)) => Err(creation_error(&error)),
        // Not found is no proof either: a list can lag behind what was opened.
        Ok(None) | Err(_) => Err(AppError::coded(
            StatusCode::BAD_GATEWAY,
            "PR_CREATE_UNCONFIRMED",
            format!(
                "{error}. The {} may have been opened all the same; trying again looks for it first.",
                proposal_noun(forge.kind).to_lowercase()
            ),
        )),
    }
}

fn is_ours(pr: &PrSummary, new_pr: &NewPr) -> bool {
    pr.target_branch == new_pr.target_branch && pr.title.ends_with(new_pr.title.as_str())
}

fn already_open(pr: PrSummary) -> PrCreateResponse {
    PrCreateResponse {
        pr,
        already_existed: true,
        draft_ignored: false,
    }
}

fn opened(pr: PrSummary, new_pr: &NewPr) -> PrCreateResponse {
    PrCreateResponse {
        draft_ignored: new_pr.draft && pr.state != PrState::Draft,
        pr,
        already_existed: false,
    }
}

/// The forge a proposal is created on or attached from, failing with the codes
/// of [`creation_error`].
pub async fn proposal_forge(state: &GitState, feature_id: i64) -> Result<FeatureForge, AppError> {
    feature_forge(state, feature_id)
        .await
        .map_err(|error| match error {
            ForgeAccessError::Forge(error) => creation_error(&error),
            ForgeAccessError::App(error) => error,
        })
}

/// The forge's own words, whatever went wrong: where a proposal is created or
/// attached, the user can act on them. `PR_FORGE_SETUP`: connect it first.
pub fn creation_error(error: &ForgeError) -> AppError {
    let (status, code) = match error {
        ForgeError::Authentication(_) | ForgeError::Configuration(_) => {
            (StatusCode::BAD_REQUEST, "PR_FORGE_SETUP")
        }
        ForgeError::Refused(_) => (StatusCode::CONFLICT, "PR_REFUSED"),
        ForgeError::RateLimited(_) => (StatusCode::TOO_MANY_REQUESTS, "PR_RATE_LIMITED"),
        ForgeError::Http(_)
        | ForgeError::Response(_)
        | ForgeError::Timeout(_)
        | ForgeError::Unreachable(_) => (StatusCode::BAD_GATEWAY, "PR_FORGE_UNAVAILABLE"),
    };
    AppError::coded(status, code, error.to_string())
}

#[cfg(test)]
mod tests {
    use serde_json::{json, Value};

    use super::*;
    use crate::forge::creation::test_support::{FakeForge, Repo};
    use crate::forge::provider_for;
    use crate::forge::test_support::fixture;
    use crate::host::GitHost;

    const LIST: &str = "GET /repos/acme/repo/pulls";
    const CREATE: &str = "POST /repos/acme/repo/pulls";

    fn feature_forge(fake: &FakeForge) -> FeatureForge {
        FeatureForge {
            context: fake.context(),
            kind: GitHost::GitHub,
            provider: provider_for(GitHost::GitHub).unwrap(),
        }
    }

    fn github() -> FakeForge {
        FakeForge::start(GitHost::GitHub).answer(
            "GET /repos/acme/repo",
            200,
            json!({ "full_name": "acme/repo" }),
        )
    }

    fn pull() -> Value {
        let mut pull = fixture("github_pulls")[0].clone();
        pull["head"]["ref"] = json!("feature/work");
        pull
    }

    async fn pushed() -> Repo {
        let repo = Repo::new().await;
        repo.commit("a.txt", "a\n", "feat: a");
        repo.git(&["push", "-q", "origin", "HEAD"]);
        repo
    }

    async fn request(repo: &Repo) -> PrCreateRequest {
        let head = head_branch(&repo.state, 1).await.unwrap();
        PrCreateRequest {
            feature_id: 1,
            head_branch: head.name,
            head_sha: head.sha,
            target_branch: "origin/main".into(),
            title: " Add forge integration ".into(),
            body: "Why and how\n".into(),
            draft: false,
        }
    }

    #[tokio::test]
    async fn an_opened_proposal_is_shown_and_remembered_at_once() {
        let repo = pushed().await;
        let fake = github()
            .answer(LIST, 200, json!([]))
            .answer(CREATE, 201, pull());
        let mut events = repo.state.forge_events_tx.subscribe();

        let answer = submit(&repo.state, feature_forge(&fake), request(&repo).await)
            .await
            .unwrap();

        assert!(!answer.already_existed && !answer.draft_ignored);
        let sent = fake.sent(CREATE).body;
        assert_eq!(sent["title"], "Add forge integration");
        assert_eq!(sent["base"], "main");
        let shown = events.try_recv().unwrap();
        assert_eq!(shown.pr.map(|pr| pr.number), Some(17));
        let stored: Option<i64> =
            sqlx::query_scalar("SELECT pr_number FROM feature_branches WHERE branch = ?")
                .bind("feature/work")
                .fetch_one(&repo.state.read_pool)
                .await
                .unwrap();
        assert_eq!(stored, Some(17));
    }

    #[tokio::test]
    async fn a_branch_that_has_a_proposal_gets_that_one() {
        let repo = pushed().await;
        let fake = github().answer(LIST, 200, json!([pull()]));
        let answer = submit(&repo.state, feature_forge(&fake), request(&repo).await)
            .await
            .unwrap();
        assert!(answer.already_existed);
        assert_eq!(answer.pr.number, 17);
        assert_eq!(fake.count(CREATE), 0);
    }

    #[tokio::test]
    async fn two_clicks_open_one_proposal() {
        let repo = pushed().await;
        let fake = github()
            .answer(LIST, 200, json!([]))
            .answer(CREATE, 201, pull());
        let asked = request(&repo).await;
        let (first, second) = tokio::join!(
            submit(&repo.state, feature_forge(&fake), asked.clone()),
            submit(&repo.state, feature_forge(&fake), asked),
        );
        assert_eq!(first.unwrap().pr.number, 17);
        assert_eq!(second.unwrap().pr.number, 17);
        assert_eq!(fake.count(CREATE), 1);
    }

    #[tokio::test]
    async fn a_lost_answer_finds_the_proposal_it_opened() {
        let repo = pushed().await;
        let fake = github()
            .answer(LIST, 200, json!([]))
            .answer(LIST, 200, json!([pull()]))
            .answer(CREATE, 502, json!({ "message": "Bad gateway" }));
        let answer = submit(&repo.state, feature_forge(&fake), request(&repo).await)
            .await
            .unwrap();
        assert!(!answer.already_existed);
        assert_eq!(answer.pr.number, 17);
    }

    #[tokio::test]
    async fn an_answer_nobody_can_confirm_says_it_may_have_worked() {
        let repo = pushed().await;
        let down = json!({ "message": "Down" });
        // The forge stays down, or its list does not show the proposal yet.
        for (status, list) in [(503, down.clone()), (200, json!([]))] {
            let fake = github()
                .answer(LIST, 200, json!([]))
                .answer(LIST, status, list)
                .answer(CREATE, 503, down.clone());
            let error = submit(&repo.state, feature_forge(&fake), request(&repo).await)
                .await
                .unwrap_err();
            assert_eq!(error.code(), "PR_CREATE_UNCONFIRMED");
            assert!(
                error.to_string().contains("may have been opened"),
                "{error}"
            );
        }
    }

    #[tokio::test]
    async fn a_refusal_is_told_in_the_forge_s_words() {
        let repo = pushed().await;
        let fake = github().answer(LIST, 200, json!([])).answer(
            CREATE,
            422,
            json!({ "message": "Draft pull requests are not supported in this repository." }),
        );
        let error = submit(&repo.state, feature_forge(&fake), request(&repo).await)
            .await
            .unwrap_err();
        assert_eq!(error.code(), "PR_REFUSED");
        assert_eq!(
            error.to_string(),
            "Draft pull requests are not supported in this repository."
        );
    }

    #[tokio::test]
    async fn nothing_is_asked_of_the_forge_before_the_branch_is_ready() {
        let repo = Repo::new().await;
        repo.commit("a.txt", "a\n", "feat: a");
        let fake = github();
        let ask = async |change: &dyn Fn(&mut PrCreateRequest)| {
            let mut asked = request(&repo).await;
            change(&mut asked);
            let error = submit(&repo.state, feature_forge(&fake), asked).await;
            error.unwrap_err()
        };
        assert_eq!(ask(&|_| {}).await.code(), "PR_BRANCH_NOT_PUSHED");
        assert_eq!(
            ask(&|asked| asked.head_sha = "0".repeat(40)).await.code(),
            "PR_BRANCH_MOVED"
        );
        assert_eq!(
            ask(&|asked| asked.target_branch = "feature/work".into())
                .await
                .code(),
            "PR_SAME_BRANCH"
        );
        assert!(matches!(
            ask(&|asked| asked.title = "  ".into()).await,
            AppError::BadRequest(_)
        ));
        repo.git(&["push", "-q", "origin", "HEAD"]);
        repo.commit("b.txt", "b\n", "feat: b");
        assert_eq!(ask(&|_| {}).await.code(), "PR_BRANCH_NOT_PUSHED");
        assert_eq!(fake.count(LIST), 0);
    }
}
