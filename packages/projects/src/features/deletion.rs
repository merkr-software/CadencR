//! What outlives a deleted conversation's rows, and deleting one only while
//! nobody used it.

use axum::http::StatusCode;
use sqlx::SqlitePool;

use super::repository::{delete_feature_rows, has_messages};
use crate::error::AppError;
use crate::feature_events::FeatureEventAction;
use crate::state::ProjectsContext;

/// What outlives a deleted conversation's rows: its runtime (or the one warmed
/// for its first prompt, with its worktree), its custom tabs' backends, its
/// statuses, and the clients' lists, told it is gone.
pub(super) async fn forget_deleted_feature(
    state: &ProjectsContext,
    id: i64,
) -> Result<(), AppError> {
    let forgotten = forget_unannounced_feature(state, id).await;
    state
        .feature_events_tx
        .emit(id, None, FeatureEventAction::Deleted);
    forgotten
}

/// [`forget_deleted_feature`] without telling the clients: for a conversation
/// no list showed.
pub(super) async fn forget_unannounced_feature(
    state: &ProjectsContext,
    id: i64,
) -> Result<(), AppError> {
    let runtime_cleanup = state.host.retire_runtime(id).await;
    // Its custom tabs' backends stop now, not when their leases lapse.
    state.host.release_tabs(&[id]);
    state.host.forget_sessions(&[id]).await?;
    runtime_cleanup.map_err(|error| {
        AppError::internal(format!(
            "Feature was deleted, but runtime cleanup failed: {error}"
        ))
    })
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum Removed {
    /// No prompt was ever sent in it.
    Deleted,
    /// Kept: someone already sent a prompt in it (from any client).
    InUse,
}

/// Delete the rows of conversation `id`, only while nobody ever sent a prompt
/// in it. The check and the delete share the caller's write transaction: a
/// prompt is persisted on the same write pool before any turn starts, so it
/// either came first (kept) or finds the conversation gone (never half-used).
pub(super) async fn remove_unused(
    conn: &mut sqlx::SqliteConnection,
    id: i64,
) -> Result<Removed, AppError> {
    if has_messages(conn, id).await? {
        return Ok(Removed::InUse);
    }
    delete_feature_rows(conn, id).await?;
    Ok(Removed::Deleted)
}

/// Delete conversation `id` for a user who cancels it: 409 `FEATURE_IN_USE`
/// when a prompt was sent in it meanwhile. One already gone is a success.
pub(super) async fn delete_unused(state: &ProjectsContext, id: i64) -> Result<(), AppError> {
    if delete_if_unused(&state.write_pool, id).await? == Removed::InUse {
        return Err(in_use("FEATURE_IN_USE"));
    }
    forget_unused_feature(state, id).await
}

async fn delete_if_unused(pool: &SqlitePool, id: i64) -> Result<Removed, AppError> {
    let mut tx = pool.begin().await?;
    let removed = remove_unused(&mut tx, id).await?;
    tx.commit().await?;
    Ok(removed)
}

pub(super) fn in_use(code: &'static str) -> AppError {
    AppError::coded(
        StatusCode::CONFLICT,
        code,
        "A prompt was already sent in this conversation: it was kept.",
    )
}

/// [`forget_deleted_feature`] for a conversation deleted before any prompt.
/// No worker to settle: a worker is spawned by a prompt, which kept it. A
/// first `!command` asking for a new worktree starts its setup before it saves
/// a message: cancelled now that nobody can start this conversation.
pub(super) async fn forget_unused_feature(
    state: &ProjectsContext,
    id: i64,
) -> Result<(), AppError> {
    crate::workflow::worktree::cancel_setups(&state.worktree_setup_runs, &[id]).await;
    // Another client may have opened its editor from the list meanwhile.
    if let Err(error) = state.host.stop_editor(id).await {
        tracing::debug!(%error, feature_id = id, "no neovim to stop for an unused conversation");
    }
    forget_deleted_feature(state, id).await
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn pool_with_conversation() -> SqlitePool {
        let pool = crate::shared::test_db::migrated_pool().await;
        sqlx::raw_sql(
            "INSERT INTO projects (id, name, path) VALUES (1, 'P', '/tmp/p'); \
             INSERT INTO features (id, project_id, title) VALUES (5, 1, 'F'); \
             INSERT INTO agent_sessions (id, feature_id, agent_type) VALUES (50, 5, 'claude_code')",
        )
        .execute(&pool)
        .await
        .unwrap();
        pool
    }

    async fn features(pool: &SqlitePool) -> i64 {
        sqlx::query_scalar("SELECT COUNT(*) FROM features")
            .fetch_one(pool)
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn a_conversation_goes_only_while_nobody_used_it() {
        let pool = pool_with_conversation().await;
        sqlx::query(
            "INSERT INTO agent_messages (session_id, role, content) VALUES (50, 'user', '[]')",
        )
        .execute(&pool)
        .await
        .unwrap();
        assert_eq!(delete_if_unused(&pool, 5).await.unwrap(), Removed::InUse);
        assert_eq!(features(&pool).await, 1, "the sent prompt keeps it");

        sqlx::query("DELETE FROM agent_messages")
            .execute(&pool)
            .await
            .unwrap();
        assert_eq!(delete_if_unused(&pool, 5).await.unwrap(), Removed::Deleted);
        assert_eq!(features(&pool).await, 0);
        // Cancelled twice, or deleted elsewhere: nothing left to do.
        assert_eq!(delete_if_unused(&pool, 5).await.unwrap(), Removed::Deleted);
    }
}
