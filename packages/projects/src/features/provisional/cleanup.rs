//! A new conversation left without anything in it leaves no trace.

use std::time::Duration;

use sqlx::SqlitePool;

use super::drafts;
use crate::error::AppError;
use crate::features::deletion::{forget_unannounced_feature, remove_unused, Removed};
use crate::state::ProjectsContext;

/// How long an empty provisional conversation is kept when no client said it
/// left it: the app crashed, or lost its connection.
const ABANDONED_AFTER_DAYS: i64 = 1;

/// Delete conversation `id` if it is provisional and holds nothing, unless
/// more than `viewers` clients have it open. Whether it was deleted.
///
/// Nobody is told: it was in no list.
pub(super) async fn discard_if_empty(
    state: &ProjectsContext,
    id: i64,
    viewers: usize,
) -> Result<bool, AppError> {
    if state.host.viewers(id).await > viewers || !delete_if_empty(&state.write_pool, id).await? {
        return Ok(false);
    }
    forget_unannounced_feature(state, id).await?;
    Ok(true)
}

/// Checked and deleted in one transaction: text saved or a prompt sent just
/// before keeps it.
async fn delete_if_empty(pool: &SqlitePool, id: i64) -> Result<bool, AppError> {
    let mut tx = pool.begin().await?;
    if !drafts::is_empty(&mut tx, id).await? {
        return Ok(false);
    }
    let removed = remove_unused(&mut tx, id).await?;
    tx.commit().await?;
    Ok(removed == Removed::Deleted)
}

/// Delete the empty provisional conversations nobody came back to. How many.
pub async fn sweep_abandoned(state: &ProjectsContext) -> Result<usize, AppError> {
    let ids: Vec<i64> = sqlx::query_scalar(
        "SELECT id FROM features WHERE status = 'provisional' \
         AND julianday('now') - julianday(COALESCE(project_chosen_at, created_at)) > ?",
    )
    .bind(ABANDONED_AFTER_DAYS)
    .fetch_all(&state.read_pool)
    .await?;
    let mut deleted = 0;
    for id in ids {
        if discard_if_empty(state, id, 0).await? {
            deleted += 1;
        }
    }
    Ok(deleted)
}

/// Sweep after each launch, once clients opened what they restore, then at
/// long intervals, for as long as the service runs.
pub fn spawn_sweeps(state: ProjectsContext) {
    const FIRST: Duration = Duration::from_secs(60);
    const EVERY: Duration = Duration::from_secs(6 * 60 * 60);
    tokio::spawn(async move {
        tokio::time::sleep(FIRST).await;
        loop {
            match sweep_abandoned(&state).await {
                Ok(0) => {}
                Ok(deleted) => tracing::info!(deleted, "deleted empty new conversations"),
                // Nobody waits on it, and the next sweep tries again.
                Err(error) => tracing::warn!(%error, "could not delete empty new conversations"),
            }
            tokio::time::sleep(EVERY).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::super::attach;
    use super::super::test_support::{pool, row, set};
    use super::*;

    #[tokio::test]
    async fn only_an_empty_provisional_conversation_goes() {
        let pool = pool().await;
        let state = ProjectsContext::quiet(pool.clone());
        let mut events = state.feature_events_tx.subscribe();
        set(&pool, 5, "draft_prompt", "text").await;
        assert!(!discard_if_empty(&state, 5, 1).await.unwrap());
        set(&pool, 5, "draft_prompt", "").await;
        assert!(discard_if_empty(&state, 5, 1).await.unwrap());
        assert_eq!(row(&pool, 5).await, None);
        assert!(events.try_recv().is_err(), "it was in no list");
        // Left twice.
        assert!(!discard_if_empty(&state, 5, 1).await.unwrap());
    }

    /// Its first send failed before a message was saved: still its project's.
    #[tokio::test]
    async fn an_attached_conversation_stays_even_empty() {
        let pool = pool().await;
        let state = ProjectsContext::quiet(pool.clone());
        attach(&state, 5, Some(1)).await.unwrap();
        assert!(!discard_if_empty(&state, 5, 1).await.unwrap());
        assert!(row(&pool, 5).await.is_some());
    }

    #[tokio::test]
    async fn the_sweep_takes_what_a_crash_left_and_nothing_else() {
        let pool = pool().await;
        sqlx::raw_sql(
            "INSERT INTO features (id, project_id, title, status, created_at, project_chosen_at) VALUES \
             (6, 1, '', 'provisional', datetime('now', '-2 days'), NULL), \
             (7, 1, '', 'provisional', datetime('now', '-2 days'), NULL), \
             (8, 1, '', 'provisional', datetime('now', '-2 days'), datetime('now')), \
             (9, 1, 'Session 1', 'active', datetime('now', '-2 days'), NULL)",
        )
        .execute(&pool)
        .await
        .unwrap();
        set(&pool, 7, "draft_prompt", "kept").await;
        let state = ProjectsContext::quiet(pool.clone());
        assert_eq!(sweep_abandoned(&state).await.unwrap(), 1);
        let left: Vec<i64> = sqlx::query_scalar("SELECT id FROM features ORDER BY id")
            .fetch_all(&pool)
            .await
            .unwrap();
        assert_eq!(left, [5, 7, 8, 9]);
    }
}
