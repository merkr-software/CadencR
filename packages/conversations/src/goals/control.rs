//! What the user asks of a goal, passed on to its provider.

use axum::http::StatusCode;

use super::models::SessionGoalRequest;
use super::{announce, record, store};
use crate::error::AppError;
use crate::prompt_queue::acceptance::{enqueue_agent_message, user_prompted};
use crate::prompt_queue::notify_changed;
use crate::prompt_queue::store::{list_open, update_content, QueuedPrompt, QueuedPromptStatus};
use crate::state::ConversationsContext;
use crate::ws_session::control_routes::app_error;
use crate::ws_session::handler::{change_live_goal, stop_session, AGENT_STARTING, NOTHING_TO_STOP};
use crate::ws_session::persistence::{SessionRow, WsSessionPersistence};
use crate::ws_session::runtime::application::dispatch_user_action_prompt;
use crate::ws_session::runtime::prompt::McpSettings;
use cadencr_agents::adapter::{
    GoalAction, GoalControl, GoalStatus, HistoryContext, RuntimeError, RuntimeGoal,
};
use cadencr_agents::providers::runtime_adapter;
use cadencr_projects::workflow::worktree::resolve_feature_cwd;

const NO_GOAL: &str = "NO_GOAL";
const GOAL_ACTIVE: &str = "GOAL_ACTIVE";
const GOAL_ACTION_UNAVAILABLE: &str = "GOAL_ACTION_UNAVAILABLE";
const GOAL_CHANGE_FAILED: &str = "GOAL_CHANGE_FAILED";

/// Long enough for any condition, short enough to be read.
const MAX_OBJECTIVE_CHARS: usize = 4_000;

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

/// Set the goal an agent chose for its own conversation, once its turn ends:
/// the call comes from inside that turn. It waits in the conversation's queue,
/// where the user sees it and can still edit or remove it. Calling again before
/// it goes out changes it.
pub async fn queue_agent_goal(
    state: &ConversationsContext,
    session_id: i64,
    objective: &str,
) -> Result<(), AppError> {
    let objective = valid_objective(objective).map_err(AppError::BadRequest)?;
    let session = WsSessionPersistence::get_session_row(&state.read_pool, session_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("session {session_id}")))?;
    let command = session
        .runtime_provider
        .as_deref()
        .and_then(runtime_adapter)
        .and_then(|adapter| adapter.goal_command())
        .ok_or_else(|| {
            conflict(
                GOAL_ACTION_UNAVAILABLE,
                "CadencR cannot set a goal for this agent: use your own goal tool if you have one, else tell the user that this agent has no goals",
            )
        })?;
    // Its checks send the agent back to work within the turn: another goal
    // would wait for it to be met.
    let current = store::load(&state.read_pool, session_id).await?;
    if current.is_some_and(|goal| goal.status == GoalStatus::Active) {
        return Err(conflict(
            GOAL_ACTIVE,
            "This conversation already has an active goal, which only the user can end: tell them to stop it above the prompt, then to ask you again",
        ));
    }
    McpSettings::read()?;
    let prompt = format!("{command} {objective}");
    let open = list_open(&state.read_pool, session_id).await?;
    match open.iter().find(|queued| is_waiting_goal(queued, command)) {
        Some(waiting) => {
            update_content(&state.write_pool, session_id, waiting.id, &prompt).await?;
            notify_changed(state, session_id);
        }
        None => {
            let message = uuid::Uuid::new_v4();
            enqueue_agent_message(state, session_id, session_id, &prompt, message).await?;
        }
    }
    Ok(())
}

/// A goal the conversation's own agent queued, not sent yet.
fn is_waiting_goal(queued: &QueuedPrompt, command: &str) -> bool {
    let origin = queued.origin.as_ref();
    origin.is_some_and(|origin| origin.source_session_id == Some(queued.session_id))
        && queued.status != QueuedPromptStatus::Delivering
        && queued.content.split_whitespace().next() == Some(command)
}

fn valid_objective(objective: &str) -> Result<&str, String> {
    let objective = objective.trim();
    if objective.is_empty() {
        return Err("`objective` is empty".into());
    }
    if objective.chars().count() > MAX_OBJECTIVE_CHARS {
        return Err(format!(
            "`objective` takes at most {MAX_OBJECTIVE_CHARS} characters"
        ));
    }
    // Providers read a lone word as a command (`/goal clear`), and only the
    // user may end a goal.
    if objective.is_ascii() && !objective.contains(char::is_whitespace) {
        return Err("`objective` must be a sentence saying what must be true once done".into());
    }
    Ok(objective)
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::goals::tests::session;

    async fn claude_session() -> (ConversationsContext, i64) {
        let (pool, id) = session().await;
        sqlx::query(
            "UPDATE agent_sessions SET runtime_provider = 'claude_code', status = 'running' WHERE id = ?",
        )
        .bind(id)
        .execute(&pool)
        .await
        .unwrap();
        (ConversationsContext::quiet(pool), id)
    }

    #[tokio::test]
    async fn an_agents_goal_waits_for_the_end_of_its_turn_in_its_queue() {
        let (state, id) = claude_session().await;
        queue_agent_goal(&state, id, "  all tests pass\n- and lint  ")
            .await
            .unwrap();
        let open = list_open(&state.read_pool, id).await.unwrap();
        assert_eq!(open.len(), 1);
        assert_eq!(open[0].content, "/goal all tests pass\n- and lint");
    }

    #[tokio::test]
    async fn a_second_goal_changes_the_one_still_waiting() {
        let (state, id) = claude_session().await;
        let own = uuid::Uuid::new_v4();
        enqueue_agent_message(&state, id, id, "a note to self", own)
            .await
            .unwrap();
        for objective in ["all tests pass", "all tests and lint pass"] {
            queue_agent_goal(&state, id, objective).await.unwrap();
        }
        let open = list_open(&state.read_pool, id).await.unwrap();
        let contents: Vec<_> = open.iter().map(|queued| queued.content.as_str()).collect();
        assert_eq!(
            contents,
            ["a note to self", "/goal all tests and lint pass"]
        );
    }

    #[tokio::test]
    async fn an_active_goal_is_for_the_user_to_end() {
        let (state, id) = claude_session().await;
        let goal = |status| RuntimeGoal::builder("ship it", status).build();
        record(&state, id, "thread", Some(&goal(GoalStatus::Active)))
            .await
            .unwrap();
        let refused = queue_agent_goal(&state, id, "all tests pass").await;
        assert_eq!(refused.unwrap_err().code(), GOAL_ACTIVE);
        assert!(list_open(&state.read_pool, id).await.unwrap().is_empty());

        record(&state, id, "thread", Some(&goal(GoalStatus::Complete)))
            .await
            .unwrap();
        queue_agent_goal(&state, id, "all tests pass")
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn an_agent_with_its_own_goal_tool_is_sent_back_to_it() {
        let (pool, codex) = session().await;
        let state = ConversationsContext::quiet(pool);
        let refused = queue_agent_goal(&state, codex, "all tests pass").await;
        assert_eq!(refused.unwrap_err().code(), GOAL_ACTION_UNAVAILABLE);
        assert!(list_open(&state.read_pool, codex).await.unwrap().is_empty());
    }

    #[test]
    fn an_objective_is_a_sentence_not_a_command() {
        for refused in ["  ", "clear", " stop ", &"a b".repeat(2_000)] {
            assert!(valid_objective(refused).is_err(), "{refused}");
        }
        assert_eq!(valid_objective(" tests pass "), Ok("tests pass"));
        assert!(valid_objective("すべてのテストが通る").is_ok());
    }
}
