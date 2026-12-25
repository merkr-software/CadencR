//! `session_goals`: one row per session whose provider reported a goal.

use sqlx::SqlitePool;

use crate::domain::agents::adapter::RuntimeGoal;
use crate::error::AppError;

/// A goal the provider conversation its session is on still has.
macro_rules! from_current {
    ($select:literal) => {
        concat!(
            $select,
            " FROM session_goals g JOIN agent_sessions s ON s.id = g.session_id
              WHERE g.session_id = ? AND g.runtime_session_id = s.runtime_session_id
                AND g.dismissed = 0"
        )
    };
}

/// False when this is what was already stored. A goal the user is done with
/// comes back only once it differs.
pub(super) async fn save(
    pool: &SqlitePool,
    session_id: i64,
    runtime_session_id: &str,
    goal: &RuntimeGoal,
) -> Result<bool, AppError> {
    let goal = serde_json::to_string(goal)
        .map_err(|error| AppError::internal(format!("goal not serializable: {error}")))?;
    let rows = sqlx::query(
        "INSERT INTO session_goals (session_id, runtime_session_id, goal) VALUES (?, ?, ?)
         ON CONFLICT(session_id) DO UPDATE SET
             runtime_session_id = excluded.runtime_session_id, goal = excluded.goal,
             dismissed = 0, updated_at = excluded.updated_at
         WHERE runtime_session_id <> excluded.runtime_session_id OR goal <> excluded.goal",
    )
    .bind(session_id)
    .bind(runtime_session_id)
    .bind(goal)
    .execute(pool)
    .await?
    .rows_affected();
    Ok(rows > 0)
}

pub(super) async fn exists(pool: &SqlitePool, session_id: i64) -> Result<bool, AppError> {
    let exists =
        sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM session_goals WHERE session_id = ?)")
            .bind(session_id)
            .fetch_one(pool)
            .await?;
    Ok(exists)
}

pub(super) async fn remove(pool: &SqlitePool, session_id: i64) -> Result<bool, AppError> {
    let rows = sqlx::query("DELETE FROM session_goals WHERE session_id = ?")
        .bind(session_id)
        .execute(pool)
        .await?
        .rows_affected();
    Ok(rows > 0)
}

pub(super) async fn load(
    pool: &SqlitePool,
    session_id: i64,
) -> Result<Option<RuntimeGoal>, AppError> {
    let goal: Option<String> = sqlx::query_scalar(from_current!("SELECT g.goal"))
        .bind(session_id)
        .fetch_optional(pool)
        .await?;
    goal.map(|goal| {
        serde_json::from_str(&goal)
            .map_err(|error| AppError::internal(format!("unreadable goal: {error}")))
    })
    .transpose()
}

pub(super) async fn shows_complete(pool: &SqlitePool, session_id: i64) -> Result<bool, AppError> {
    let status: Option<String> =
        sqlx::query_scalar(from_current!("SELECT json_extract(g.goal, '$.status')"))
            .bind(session_id)
            .fetch_optional(pool)
            .await?;
    Ok(status.as_deref() == Some("complete"))
}

/// Only a complete goal: any other still matters.
pub(super) async fn dismiss(pool: &SqlitePool, session_id: i64) -> Result<bool, AppError> {
    let rows = sqlx::query(
        "UPDATE session_goals SET dismissed = 1
         WHERE session_id = ? AND dismissed = 0 AND json_extract(goal, '$.status') = 'complete'",
    )
    .bind(session_id)
    .execute(pool)
    .await?
    .rows_affected();
    Ok(rows > 0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::agents::adapter::GoalStatus;
    use crate::domain::goals::tests::session;

    fn goal(status: GoalStatus, tokens: u64) -> RuntimeGoal {
        RuntimeGoal::builder("ship it", status)
            .tokens_used(tokens)
            .build()
    }

    #[tokio::test]
    async fn only_a_report_that_differs_counts_as_a_change() {
        let (pool, id) = session().await;
        let first = goal(GoalStatus::Active, 1);
        assert!(save(&pool, id, "thread", &first).await.unwrap());
        assert!(!save(&pool, id, "thread", &first).await.unwrap());
        let next = goal(GoalStatus::Active, 2);
        assert!(save(&pool, id, "thread", &next).await.unwrap());
        assert_eq!(load(&pool, id).await.unwrap(), Some(next));
        assert!(remove(&pool, id).await.unwrap());
        assert!(!remove(&pool, id).await.unwrap());
        assert_eq!(load(&pool, id).await.unwrap(), None);
    }

    /// A rewind, or another provider, starts a conversation without the goal.
    #[tokio::test]
    async fn a_goal_does_not_follow_the_session_to_another_conversation() {
        let (pool, id) = session().await;
        let active = goal(GoalStatus::Active, 1);
        save(&pool, id, "thread", &active).await.unwrap();
        sqlx::query("UPDATE agent_sessions SET runtime_session_id = 'rewound' WHERE id = ?")
            .bind(id)
            .execute(&pool)
            .await
            .unwrap();
        assert_eq!(load(&pool, id).await.unwrap(), None);
    }

    #[tokio::test]
    async fn a_dismissed_goal_stays_hidden_until_it_changes() {
        let (pool, id) = session().await;
        save(&pool, id, "thread", &goal(GoalStatus::Active, 1))
            .await
            .unwrap();
        assert!(!dismiss(&pool, id).await.unwrap(), "it still runs");

        let done = goal(GoalStatus::Complete, 2);
        save(&pool, id, "thread", &done).await.unwrap();
        assert!(shows_complete(&pool, id).await.unwrap());
        assert!(dismiss(&pool, id).await.unwrap());
        // Reported again when the conversation is reopened.
        assert!(!save(&pool, id, "thread", &done).await.unwrap());
        assert_eq!(load(&pool, id).await.unwrap(), None);

        let next = goal(GoalStatus::Active, 0);
        assert!(save(&pool, id, "thread", &next).await.unwrap());
        assert_eq!(load(&pool, id).await.unwrap(), Some(next));
    }
}
