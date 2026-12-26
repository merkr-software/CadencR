//! The long-running goal of a conversation: what its provider last said of it,
//! and the changes the user asks for.
//!
//! The provider owns the goal. It is stored only to be shown while no agent
//! runs; a change is stored once the provider confirmed it.

mod control;
pub mod models;
pub mod routes;
mod store;

use crate::domain::agents::adapter::RuntimeGoal;
use crate::domain::conversations::state::ConversationsContext;
use crate::error::AppError;
use crate::shared::discard::IgnoreClosed;
use models::GoalChangedEvent;

/// The provider reported the goal of its conversation `runtime_session_id`.
pub(crate) async fn record(
    state: &ConversationsContext,
    session_id: i64,
    runtime_session_id: &str,
    goal: Option<&RuntimeGoal>,
) -> Result<(), AppError> {
    let changed = match goal {
        Some(goal) => store::save(&state.write_pool, session_id, runtime_session_id, goal).await?,
        // An agent without a goal says so each time it opens: look first,
        // without waiting for the only writer.
        None => {
            store::exists(&state.read_pool, session_id).await?
                && store::remove(&state.write_pool, session_id).await?
        }
    };
    if changed {
        announce(state, session_id);
    }
    Ok(())
}

/// The session leaves the provider conversation its goal belongs to (a clear,
/// a rewind): it is no longer read, and clients must hear of it.
pub(crate) fn conversation_left(state: &ConversationsContext, session_id: i64) {
    announce(state, session_id);
}

/// The user sends a prompt: a goal already reached has nothing more to tell.
pub(crate) async fn user_moved_on(
    state: &ConversationsContext,
    session_id: i64,
) -> Result<(), AppError> {
    // Every prompt comes through here: look first, without waiting for the
    // only writer.
    if store::shows_complete(&state.read_pool, session_id).await?
        && store::dismiss(&state.write_pool, session_id).await?
    {
        announce(state, session_id);
    }
    Ok(())
}

fn announce(state: &ConversationsContext, session_id: i64) {
    state
        .goal_events_tx
        .send(GoalChangedEvent { session_id })
        .ignore_closed();
}

#[cfg(test)]
pub(crate) mod tests {
    use sqlx::SqlitePool;

    use super::*;
    use crate::domain::agents::adapter::GoalStatus;
    use crate::domain::conversations::test_support::fixture;

    /// A Codex session on its conversation `thread`.
    pub(crate) async fn session() -> (SqlitePool, i64) {
        let (pool, _, feature_id) = fixture().await;
        let id = sqlx::query_scalar(
            "INSERT INTO agent_sessions (feature_id, agent_type, status, runtime_provider, runtime_session_id)
             VALUES (?, 'session', 'completed', 'codex_cli', 'thread') RETURNING id",
        )
        .bind(feature_id)
        .fetch_one(&pool)
        .await
        .unwrap();
        (pool, id)
    }

    #[tokio::test]
    async fn clients_hear_of_changes_only_and_a_new_prompt_hides_a_reached_goal() {
        let (pool, id) = session().await;
        let state = ConversationsContext::quiet(pool);
        let mut events = state.goal_events_tx.subscribe();
        let goal = |status| RuntimeGoal::builder("ship it", status).build();

        record(&state, id, "thread", None).await.unwrap();
        assert!(events.try_recv().is_err(), "there was none before either");
        let active = goal(GoalStatus::Active);
        record(&state, id, "thread", Some(&active)).await.unwrap();
        record(&state, id, "thread", Some(&active)).await.unwrap();
        assert_eq!(events.try_recv().unwrap().session_id, id);
        assert!(events.try_recv().is_err());

        user_moved_on(&state, id).await.unwrap();
        assert!(events.try_recv().is_err(), "it is not reached yet");
        let done = goal(GoalStatus::Complete);
        record(&state, id, "thread", Some(&done)).await.unwrap();
        events.try_recv().unwrap();
        user_moved_on(&state, id).await.unwrap();
        events.try_recv().unwrap();
        assert_eq!(store::load(&state.read_pool, id).await.unwrap(), None);
    }
}
