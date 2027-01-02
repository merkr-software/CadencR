use axum::extract::{Json, Path, State};
use axum::http::StatusCode;
use axum::routing::{get, post, put};
use axum::Router;

use cadencr_git::forge::follow::{read_pr, PrReading};

use super::engine::is_active;
use super::models::{EnablePrAutopilotRequest, PrAutopilot, PrAutopilotStopped};
use super::store;
use crate::error::AppError;
use crate::state::{SchedulesContext, SchedulesState};

/// Every pull request an agent looks after. A conversation absent from the
/// list has its follow-up off.
#[utoipa::path(
    get,
    path = "/api/pr-autopilots",
    responses((status = 200, body = Vec<PrAutopilot>))
)]
pub async fn list_pr_autopilots_handler(
    State(state): State<SchedulesState>,
) -> Result<Json<Vec<PrAutopilot>>, AppError> {
    let follows = store::list(&state.read_pool).await?;
    Ok(Json(follows.into_iter().map(PrAutopilot::from).collect()))
}

/// Have the conversation's agent look after its pull request: it may commit
/// and push to that pull request's branch until the user stops it.
#[utoipa::path(
    put,
    path = "/api/features/{feature_id}/pr-autopilot",
    params(("feature_id" = i64, Path,)),
    request_body = EnablePrAutopilotRequest,
    responses((status = 200, body = PrAutopilot), (status = 409, description = "Not a pull request to follow"))
)]
pub async fn enable_pr_autopilot_handler(
    State(ctx): State<SchedulesContext>,
    Path(feature_id): Path<i64>,
    Json(body): Json<EnablePrAutopilotRequest>,
) -> Result<Json<PrAutopilot>, AppError> {
    if !is_active(&ctx, feature_id).await? {
        return Err(refused(
            "PR_AUTOPILOT_INACTIVE",
            "This conversation is archived: its pull request cannot be followed",
        ));
    }
    let reading = read_pr(&ctx.projects.git, feature_id, body.pr_number, false).await;
    let known = match reading {
        Some(PrReading::Known(known)) => *known,
        Some(PrReading::Unknown(why)) => return Err(AppError::ServiceUnavailable(why)),
        None => return Err(other_branch()),
    };
    if known.pr.state.is_closed() {
        return Err(refused(
            "PR_AUTOPILOT_CLOSED",
            "This pull request is already merged or closed",
        ));
    }
    if !known.is_current {
        return Err(other_branch());
    }
    if known.pr.source_branch == known.pr.target_branch {
        // Pushing to that name here would push to the target.
        return Err(refused(
            "PR_AUTOPILOT_FORK",
            "It comes from a fork whose branch has its target's name: the agent has no branch of its own to push to",
        ));
    }
    let number = i64::try_from(body.pr_number)
        .map_err(|_| AppError::BadRequest("Not a pull request number".into()))?;
    let branch = &known.pr.source_branch;
    let mut follow = store::get(&ctx.write_pool, feature_id).await?;
    if follow
        .as_ref()
        .is_some_and(|follow| follow.pr_number != number)
    {
        // The branch has a newer pull request: the one before is over.
        store::remove(&ctx.write_pool, feature_id, None).await?;
        follow = None;
    }
    if follow.is_none() {
        store::enable(&ctx.write_pool, feature_id, number, branch).await?;
        changed(&ctx, feature_id, number);
    }
    answer(&ctx, feature_id).await
}

/// Stop following it. The agent's turn under way is left alone: the user
/// stops it from the conversation if they want to.
#[utoipa::path(
    delete,
    path = "/api/features/{feature_id}/pr-autopilot",
    params(("feature_id" = i64, Path,)),
    responses((status = 200, body = PrAutopilotStopped))
)]
pub async fn stop_pr_autopilot_handler(
    State(ctx): State<SchedulesContext>,
    Path(feature_id): Path<i64>,
) -> Result<Json<PrAutopilotStopped>, AppError> {
    let follow = store::get(&ctx.write_pool, feature_id).await?;
    let stopped = store::remove(&ctx.write_pool, feature_id, None).await?;
    if let Some(follow) = follow.filter(|_| stopped) {
        changed(&ctx, feature_id, follow.pr_number);
    }
    Ok(Json(PrAutopilotStopped { stopped }))
}

/// Start over after it handed back, with all its attempts.
#[utoipa::path(
    post,
    path = "/api/features/{feature_id}/pr-autopilot/resume",
    params(("feature_id" = i64, Path,)),
    responses((status = 200, body = PrAutopilot), (status = 404, description = "Not followed"))
)]
pub async fn resume_pr_autopilot_handler(
    State(ctx): State<SchedulesContext>,
    Path(feature_id): Path<i64>,
) -> Result<Json<PrAutopilot>, AppError> {
    let resumed = store::resume(&ctx.write_pool, feature_id).await?;
    let follow = answer(&ctx, feature_id).await?;
    if resumed {
        changed(&ctx, feature_id, follow.pr_number);
    }
    Ok(follow)
}

async fn answer(ctx: &SchedulesContext, feature_id: i64) -> Result<Json<PrAutopilot>, AppError> {
    let follow = store::get(&ctx.write_pool, feature_id).await?;
    let follow = follow.ok_or_else(|| {
        AppError::NotFound("This conversation's pull request is not followed".into())
    })?;
    Ok(Json(follow.into()))
}

fn changed(ctx: &SchedulesContext, feature_id: i64, pr_number: i64) {
    ctx.pr_autopilots.announce(feature_id, pr_number, None);
    ctx.pr_autopilots.wake.notify_one();
}

fn other_branch() -> AppError {
    refused(
        "PR_AUTOPILOT_OTHER_BRANCH",
        "Its branch is not the one checked out in this conversation",
    )
}

fn refused(code: &'static str, message: &'static str) -> AppError {
    AppError::coded(StatusCode::CONFLICT, code, message)
}

pub fn pr_autopilots_router() -> Router<SchedulesContext> {
    Router::new()
        .route("/api/pr-autopilots", get(list_pr_autopilots_handler))
        .route(
            "/api/features/{feature_id}/pr-autopilot",
            put(enable_pr_autopilot_handler).delete(stop_pr_autopilot_handler),
        )
        .route(
            "/api/features/{feature_id}/pr-autopilot/resume",
            post(resume_pr_autopilot_handler),
        )
}
