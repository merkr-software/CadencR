//! The three requests of the creation form: what this machine knows, what the
//! forge knows, and opening the proposal.

use axum::extract::{Json, Query, State};
use axum::routing::{get, post};
use axum::Router;

use super::branch::head_branch;
use super::model::{
    PrCreateRequest, PrCreateResponse, PrCreationForge, PrCreationParams, PrCreationPlan,
    PrFollowUp, PrFollowUpParams,
};
use super::plan::{follow_up, plan};
use super::submit::submit;
use crate::error::AppError;
use crate::forge::poller::request_refresh;
use crate::forge::provider::{FeaturePrParams, ForgeError};
use crate::forge::repository::{feature_forge, FeatureForge, ForgeAccessError};
use crate::state::GitState;

#[utoipa::path(get, path = "/api/git/pr/creation", params(PrCreationParams), responses((status = 200, body = PrCreationPlan)))]
pub async fn get_pr_creation_handler(
    State(state): State<GitState>,
    Query(params): Query<PrCreationParams>,
) -> Result<Json<PrCreationPlan>, AppError> {
    plan(&state, params.feature_id, params.target_branch.as_deref())
        .await
        .map(Json)
}

#[utoipa::path(get, path = "/api/git/pr/creation/forge", params(FeaturePrParams), responses((status = 200, body = PrCreationForge)))]
pub async fn get_pr_creation_forge_handler(
    State(state): State<GitState>,
    Query(params): Query<FeaturePrParams>,
) -> Result<Json<PrCreationForge>, AppError> {
    let feature_id = params.feature_id;
    let head = head_branch(&state, feature_id).await?;
    let forge = match feature_forge(&state, feature_id).await {
        Ok(forge) => forge,
        Err(ForgeAccessError::Forge(error)) => return Ok(Json(unavailable(feature_id, &error))),
        Err(ForgeAccessError::App(error)) => return Err(error),
    };
    let answer = ask_forge(feature_id, &forge, &head.name).await;
    follow_found_pr(&state, &answer).await;
    Ok(Json(answer))
}

#[utoipa::path(get, path = "/api/git/pr/creation/follow-up", params(PrFollowUpParams), responses((status = 200, body = PrFollowUp)))]
pub async fn get_pr_follow_up_handler(
    State(state): State<GitState>,
    Query(params): Query<PrFollowUpParams>,
) -> Result<Json<PrFollowUp>, AppError> {
    follow_up(&state, params.feature_id, &params.proposed_sha)
        .await
        .map(Json)
}

#[utoipa::path(post, path = "/api/git/pr/create", request_body = PrCreateRequest, responses((status = 200, body = PrCreateResponse)))]
pub async fn post_pr_create_handler(
    State(state): State<GitState>,
    Json(body): Json<PrCreateRequest>,
) -> Result<Json<PrCreateResponse>, AppError> {
    let forge = match feature_forge(&state, body.feature_id).await {
        Ok(forge) => forge,
        Err(ForgeAccessError::Forge(error)) => return Err(super::submit::creation_error(&error)),
        Err(ForgeAccessError::App(error)) => return Err(error),
    };
    submit(&state, forge, body).await.map(Json)
}

pub fn creation_router() -> Router<GitState> {
    Router::new()
        .route("/api/git/pr/creation", get(get_pr_creation_handler))
        .route(
            "/api/git/pr/creation/forge",
            get(get_pr_creation_forge_handler),
        )
        .route(
            "/api/git/pr/creation/follow-up",
            get(get_pr_follow_up_handler),
        )
        .route("/api/git/pr/create", post(post_pr_create_handler))
}

/// A proposal opened elsewhere since the last poll shows in the app right away.
async fn follow_found_pr(state: &GitState, answer: &PrCreationForge) {
    let Some(found) = &answer.existing_pr else {
        return;
    };
    let known = state.forge_status.get(answer.feature_id).await;
    if known.and_then(|known| known.pr).map(|pr| pr.number) != Some(found.number) {
        request_refresh(state);
    }
}

async fn ask_forge(feature_id: i64, forge: &FeatureForge, branch: &str) -> PrCreationForge {
    let context = &forge.context;
    let answers = tokio::try_join!(
        forge.provider.find_open_pr(context, branch),
        forge.provider.creation_base(context),
    );
    let (existing_pr, base) = match answers {
        Ok(answers) => answers,
        Err(error) => return unavailable(feature_id, &error),
    };
    let own = format!("{}/{}", context.remote.owner, context.remote.repo);
    let cross_repository = base.fork_of.as_ref() == Some(&base.repository)
        && !base.repository.eq_ignore_ascii_case(&own);
    PrCreationForge {
        feature_id,
        existing_pr,
        fork_parent: base.fork_of.filter(|_| !cross_repository),
        repository: Some(base.repository),
        cross_repository,
        setup_required: false,
        error: None,
    }
}

fn unavailable(feature_id: i64, error: &ForgeError) -> PrCreationForge {
    PrCreationForge {
        feature_id,
        existing_pr: None,
        repository: None,
        cross_repository: false,
        fork_parent: None,
        setup_required: error.is_setup_failure(),
        error: Some(error.to_string()),
    }
}
