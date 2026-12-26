use super::super::types::QueryState;
use super::interrupt::owner_sessions;
use crate::domain::agents::adapter::{GoalAction, RuntimeError, RuntimeGoal};
use crate::domain::conversations::state::ConversationsContext;

/// Change the goal through `db_session_id`'s live runtime. `None`: it has none.
pub(crate) async fn change_live_goal(
    app_state: &ConversationsContext,
    db_session_id: i64,
    action: GoalAction,
) -> Option<Result<Option<RuntimeGoal>, RuntimeError>> {
    let sessions = owner_sessions(app_state, None, db_session_id).await?;
    let query = match &sessions.lock().await.get(&db_session_id)?.state {
        QueryState::Active { query, .. } => std::sync::Arc::clone(query),
        QueryState::Pending(_) => return None,
    };
    let runtime = query.read().await;
    Some(runtime.change_goal(action).await)
}
