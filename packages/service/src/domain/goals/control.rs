//! What the user asks of a goal, passed on to its provider.

use axum::http::StatusCode;

use super::models::SessionGoalRequest;
use super::{announce, record, store};
use crate::domain::agents::adapter::{
    GoalAction, GoalControl, GoalStatus, HistoryContext, RuntimeError, RuntimeGoal,
};
use crate::domain::agents::providers::runtime_adapter;
use crate::domain::conversations::state::ConversationsContext;
use crate::domain::prompt_queue::acceptance::user_prompted;
use crate::domain::workflow::worktree::resolve_feature_cwd;
use crate::domain::ws_session::control_routes::app_error;
use crate::domain::ws_session::handler::{
    change_live_goal, stop_session, AGENT_STARTING, NOTHING_TO_STOP,
};
use crate::domain::ws_session::persistence::{SessionRow, WsSessionPersistence};
use crate::domain::ws_session::runtime::application::dispatch_user_action_prompt;
use crate::error::AppError;

const NO_GOAL: &str = "NO_GOAL";
const GOAL_ACTION_UNAVAILABLE: &str = "GOAL_ACTION_UNAVAILABLE";
const GOAL_CHANGE_FAILED: &str = "GOAL_CHANGE_FAILED";

pub(super) async fn act(
    state: &ConversationsContext,
    session_id: i64,
    request: SessionGoalRequest,
) -> Result<(), AppError> {
    let goal = store::load(&state.read_pool, session_id)
        .await?
        .ok_or_else(|| conflict(NO_GOAL, "This conversation has no goal any more"))?;
    let action = match request {
        SessionGoalRequest::Dismiss => {
            if store::dismiss(&state.write_pool, session_id).await? {
                announce(state, session_id);
            }
            return Ok(());
        }
        SessionGoalRequest::Pause => GoalAction::Pause,
        SessionGoalRequest::Resume => GoalAction::Resume,
        SessionGoalRequest::Stop => GoalAction::Stop,
    };
    let control = offered(&goal, action)?;
    // A turn running beside a goal at rest is the user's own.
    let ends_turn = action != GoalAction::Resume && goal.status == GoalStatus::Active;
    let session = WsSessionPersistence::get_session_row(&state.read_pool, session_id)
        .await?
        .ok_or_else(|| conflict(NO_GOAL, "This conversation has no goal any more"))?;
    match &control.prompt {
        Some(prompt) => {
            if ends_turn {
                stop_turn(state, session_id).await?;
            }
            send_prompt(state, &session, prompt).await
        }
        None => {
            change_and_record(state, &session, action).await?;
            if ends_turn {
                stop_turn(state, session_id).await?;
            }
            Ok(())
        }
    }
}

/// As if typed, which is what the button stands for.
async fn send_prompt(
    state: &ConversationsContext,
    session: &SessionRow,
    prompt: &str,
) -> Result<(), AppError> {
    let message = uuid::Uuid::new_v4();
    user_prompted(state, session.id, &message.to_string()).await?;
    dispatch_user_action_prompt(state, session.feature_id, session.id, prompt, message).await?;
    Ok(())
}

async fn change_and_record(
    state: &ConversationsContext,
    session: &SessionRow,
    action: GoalAction,
) -> Result<(), AppError> {
    // Set: a goal is only read for the conversation it names.
    let conversation = session.runtime_session_id.as_deref().unwrap_or_default();
    let changed = change(state, session, conversation, action).await?;
    record(state, session.id, conversation, changed.as_ref()).await
}

fn offered(goal: &RuntimeGoal, action: GoalAction) -> Result<&GoalControl, AppError> {
    let mut controls = goal.controls.iter();
    controls
        .find(|control| control.action == action)
        .ok_or_else(|| {
            conflict(
                GOAL_ACTION_UNAVAILABLE,
                "The agent does not take this in the goal's present state",
            )
        })
}

/// Through the conversation's agent when one runs, else beside it.
async fn change(
    state: &ConversationsContext,
    session: &SessionRow,
    conversation: &str,
    action: GoalAction,
) -> Result<Option<RuntimeGoal>, AppError> {
    if let Some(changed) = change_live_goal(state, session.id, action).await {
        return changed.map_err(refused);
    }
    if state.session_runtimes.is_spawning(session.id).await {
        return Err(conflict(
            AGENT_STARTING,
            "The agent is still starting. Try again once it runs.",
        ));
    }
    let adapter = session
        .runtime_provider
        .as_deref()
        .and_then(runtime_adapter);
    let goals = adapter
        .as_deref()
        .and_then(|adapter| adapter.goals())
        .ok_or_else(|| {
            conflict(
                GOAL_ACTION_UNAVAILABLE,
                "The agent only takes this while it runs",
            )
        })?;
    let cwd = resolve_feature_cwd(&state.read_pool, session.feature_id)
        .await
        .map_err(AppError::internal)?;
    let conversation = HistoryContext {
        cwd: cwd.into(),
        profile: session.profile.clone(),
        runtime_session_id: conversation.to_string(),
    };
    goals
        .change_resting_goal(&conversation, action)
        .await
        .map_err(refused)
}

/// The goal changed already: only a turn that would go on is a failure.
async fn stop_turn(state: &ConversationsContext, session_id: i64) -> Result<(), AppError> {
    match stop_session(state, None, session_id).await {
        Ok(()) => Ok(()),
        Err(error) if matches!(error.code, NOTHING_TO_STOP | "SESSION_NOT_FOUND") => Ok(()),
        Err(error) => Err(app_error(error)),
    }
}

fn conflict(code: &'static str, message: &str) -> AppError {
    AppError::coded(StatusCode::CONFLICT, code, message)
}

fn refused(error: RuntimeError) -> AppError {
    AppError::coded(
        StatusCode::BAD_GATEWAY,
        GOAL_CHANGE_FAILED,
        error.to_string(),
    )
}
