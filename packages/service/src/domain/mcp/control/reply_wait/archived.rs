//! An archived child cannot be relied on to produce another result.
use super::{claim_and_deliver, ReplyOutcome, ReplyWait};
use crate::domain::mcp::state::McpControlContext;
use crate::domain::ws_session::runtime::helpers::broadcast_session_error;
use crate::error::AppError;
use sqlx::types::Json;

/// Cancel these in the archive transaction so no later delivery can wake a
/// parent archived together with its children.
pub(crate) async fn cancel_archived(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    ids: &[i64],
) -> Result<(), AppError> {
    sqlx::query(
        "WITH archived AS (
             SELECT id FROM agent_sessions WHERE feature_id IN (SELECT value FROM json_each(?))
         )
         UPDATE agent_session_reply_waits SET status = 'cancelled'
         WHERE status IN ('pending', 'armed') AND delivery_claim_token IS NULL
           AND (requester_session_id IN archived
             OR (status = 'pending' AND responder_session_id IN archived))",
    )
    .bind(Json(ids))
    .execute(&mut **tx)
    .await?;
    Ok(())
}

#[derive(sqlx::FromRow)]
struct ArchivedWait {
    requester_feature_id: i64,
    #[sqlx(flatten)]
    wait: ReplyWait,
}

pub(in crate::domain::mcp::control) async fn settle_archived(
    state: &McpControlContext,
    ids: &[i64],
) -> Result<(), AppError> {
    if ids.is_empty() {
        return Ok(());
    }
    let waits: Vec<ArchivedWait> = sqlx::query_as(
        "SELECT w.id, w.requester_session_id, w.responder_session_id, w.request_message_id, w.kind,
                s.feature_id AS requester_feature_id
         FROM agent_session_reply_waits w JOIN agent_sessions s ON s.id = w.requester_session_id
         WHERE w.status = 'armed' AND delivery_claim_token IS NULL
           AND responder_session_id IN (
               SELECT id FROM agent_sessions WHERE feature_id IN (SELECT value FROM json_each(?)))
           AND NOT EXISTS (
               SELECT 1 FROM agent_spawn_merge_follows m WHERE m.status = 'landing'
                 AND m.requester_session_id = w.requester_session_id
                 AND m.responder_session_id = w.responder_session_id)",
    )
    .bind(Json(ids))
    .fetch_all(&state.write_pool)
    .await?;
    if !waits.is_empty() {
        let state = state.clone();
        tokio::spawn(async move {
            for ArchivedWait {
                requester_feature_id,
                wait,
            } in waits
            {
                let reason = "The child was archived before it finished.";
                if let Err(error) =
                    claim_and_deliver(&state, &wait, ReplyOutcome::Failed, reason).await
                {
                    tracing::error!(wait.id, %error, "could not report archived child to requester");
                    broadcast_session_error(
                        &state.conversations.ws_feature_senders,
                        requester_feature_id,
                        "SESSION_REPLY_FAILED",
                        format!("Could not deliver the archived child's reply: {error}"),
                    )
                    .await;
                }
            }
        });
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::mcp::control::reply_wait::{arm, tests::test_state};

    #[tokio::test]
    async fn archive_cancels_the_parents_wait_or_a_child_dispatch_still_pending() {
        for (ids, status) in [(vec![42, 43], "armed"), (vec![43], "pending")] {
            let (pool, state) = test_state().await;
            sqlx::query("UPDATE agent_session_reply_waits SET status = ?")
                .bind(status)
                .execute(&pool)
                .await
                .unwrap();
            let mut tx = pool.begin().await.unwrap();
            cancel_archived(&mut tx, &ids).await.unwrap();
            tx.commit().await.unwrap();
            settle_archived(&state, &ids).await.unwrap();
            let actual: String = sqlx::query_scalar("SELECT status FROM agent_session_reply_waits")
                .fetch_one(&pool)
                .await
                .unwrap();
            assert_eq!(actual, "cancelled");
            assert!(arm(&pool, 888, 1).await.is_err());
        }
    }
}
