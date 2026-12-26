use axum::extract::{Json, Path, State};
use axum::routing::{get, post};
use axum::Router;

use super::models::{SessionGoal, SessionGoalActionAck, SessionGoalActionBody};
use super::{control, store};
use crate::domain::conversations::state::ConversationsContext;
use crate::error::AppError;

/// The goal the conversation's agent works towards, null when it has none.
#[utoipa::path(
    get,
    path = "/api/sessions/{session_id}/goal",
    params(("session_id" = i64, Path,)),
    responses((status = 200, body = Option<SessionGoal>))
)]
pub async fn get_session_goal_handler(
    State(state): State<ConversationsContext>,
    Path(session_id): Path<i64>,
) -> Result<Json<Option<SessionGoal>>, AppError> {
    let goal = store::load(&state.read_pool, session_id).await?;
    Ok(Json(goal.map(|goal| SessionGoal::new(session_id, goal))))
}

/// Pause, resume, stop or dismiss the goal. Answers once the provider took it.
#[utoipa::path(
    post,
    path = "/api/sessions/{session_id}/goal/actions",
    params(("session_id" = i64, Path,)),
    request_body = SessionGoalActionBody,
    responses(
        (status = 200, body = SessionGoalActionAck),
        (status = 409, description = "NO_GOAL; GOAL_ACTION_UNAVAILABLE: not in this state; AGENT_STARTING: not reachable yet"),
        (status = 502, description = "GOAL_CHANGE_FAILED: the agent refused it; or why the turn did not stop"),
    )
)]
pub async fn act_on_session_goal_handler(
    State(state): State<ConversationsContext>,
    Path(session_id): Path<i64>,
    Json(body): Json<SessionGoalActionBody>,
) -> Result<Json<SessionGoalActionAck>, AppError> {
    // In its own task: a client that goes away must not leave the goal paused
    // and its turn running.
    tokio::spawn(async move { control::act(&state, session_id, body.action).await })
        .await
        .map_err(|error| AppError::internal(format!("goal task failed: {error}")))??;
    Ok(Json(SessionGoalActionAck { accepted: true }))
}

pub fn goals_router() -> Router<ConversationsContext> {
    Router::new()
        .route(
            "/api/sessions/{session_id}/goal",
            get(get_session_goal_handler),
        )
        .route(
            "/api/sessions/{session_id}/goal/actions",
            post(act_on_session_goal_handler),
        )
}
