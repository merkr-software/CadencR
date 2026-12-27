use serde::Deserialize;

use super::merge_follow::{take_over, TurnEnd};
use super::reply_wait_delivery::claim_and_deliver;
use crate::error::AppError;
use crate::state::McpControlContext;

mod archived;
mod owed;
mod stopped;
#[cfg(any(test, feature = "test-support"))]
pub mod test_support;
mod text;
mod turn;
pub use archived::cancel_archived;
pub(super) use archived::settle_archived;
pub use owed::owed_replies;
pub(super) use stopped::report_stops;
pub use stopped::{recover_stops, report_gate_stop, report_user_stop};
pub(crate) use text::{omitted_marker, REPLY_TEXT_BYTES};
use turn::TurnReplies;

#[derive(Debug, Deserialize, sqlx::FromRow)]
pub(super) struct ReplyWait {
    pub(super) id: i64,
    pub(super) requester_session_id: i64,
    pub(super) responder_session_id: i64,
    pub(super) request_message_id: Option<i64>,
    pub(super) kind: String,
    /// How far the transcript had got when the agent took the request in
    /// (see `record_agent_receipt`); read only for the turn that answers it.
    #[sqlx(default)]
    pub(super) received_through: Option<i64>,
}

impl ReplyWait {
    /// The answer is what the agent wrote after this message: past the
    /// request, and past whatever it was busy with when it took it in.
    pub(super) fn answers_after(&self) -> Option<i64> {
        let request = self.request_message_id?;
        Some(
            self.received_through
                .map_or(request, |through| through.max(request)),
        )
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum ReplyOutcome {
    Completed,
    Waiting,
    Failed,
    /// The user stopped the responder, and the requester asked to know.
    Stopped,
}

impl ReplyOutcome {
    pub(super) fn envelope_status(self) -> &'static str {
        match self {
            Self::Completed => "completed",
            Self::Waiting => "waiting",
            Self::Failed => "failed",
            Self::Stopped => "stopped",
        }
    }

    pub(super) fn wait_status(self) -> &'static str {
        match self {
            Self::Completed | Self::Waiting | Self::Stopped => "delivered",
            Self::Failed => "failed",
        }
    }
}

pub(crate) async fn insert_pending(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    requester_session_id: i64,
    responder_session_id: i64,
    request_message_id: i64,
    kind: &str,
) -> Result<i64, AppError> {
    Ok(sqlx::query_scalar(
        "INSERT INTO agent_session_reply_waits
         (requester_session_id, responder_session_id, request_message_id, kind, status)
         VALUES (?, ?, ?, ?, 'pending') RETURNING id",
    )
    .bind(requester_session_id)
    .bind(responder_session_id)
    .bind(request_message_id)
    .bind(kind)
    .fetch_one(&mut **tx)
    .await?)
}

pub(crate) async fn arm(
    pool: &sqlx::SqlitePool,
    responder_session_id: i64,
    request_message_id: i64,
) -> Result<(), AppError> {
    let result = sqlx::query(
        "UPDATE agent_session_reply_waits
         SET status = 'armed', armed_at = datetime('now'), delivered_at = NULL, error = NULL,
             stopped_at = NULL,
             delivery_claim_token = NULL, delivery_started_at = NULL,
             delivery_message_uuid = CASE WHEN delivered_at IS NULL THEN delivery_message_uuid END
         WHERE responder_session_id = ? AND request_message_id = ?
           AND status IN ('pending', 'armed', 'failed') AND delivery_claim_token IS NULL
           AND NOT EXISTS (
               SELECT 1 FROM agent_sessions s JOIN features f ON f.id = s.feature_id
               WHERE s.id IN (requester_session_id, responder_session_id) AND f.status = 'archived')",
    )
    .bind(responder_session_id)
    .bind(request_message_id)
    .execute(pool)
    .await?;
    if result.rows_affected() != 1 {
        return Err(AppError::internal(
            "reply wait did not match exactly one pending request message",
        ));
    }
    Ok(())
}

/// A refused steer did not end the work that was already running.
pub(super) async fn dispatch_failed(
    state: &McpControlContext,
    responder: i64,
    request: i64,
    reason: &str,
) -> Result<(), AppError> {
    let wait = sqlx::query_as(
        "SELECT id, requester_session_id, responder_session_id, request_message_id, kind
         FROM agent_session_reply_waits
         WHERE responder_session_id = ? AND request_message_id = ? AND status = 'armed'",
    )
    .bind(responder)
    .bind(request)
    .fetch_optional(&state.write_pool)
    .await?;
    if let Some(wait) = wait {
        claim_and_deliver(state, &wait, ReplyOutcome::Failed, reason).await?;
    }
    Ok(())
}

pub(crate) async fn deliver_failed(
    state: &McpControlContext,
    responder_session_id: i64,
    reason: &str,
) -> Result<(), AppError> {
    TurnReplies::capture(&state.write_pool, responder_session_id)
        .await?
        .failed(state, reason)
        .await
}

/// An MCP steer is armed before dispatch. A concurrent old result must
/// leave it alone until there is a receipt or actual assistant activity.
async fn load_armed_waits(
    pool: &sqlx::SqlitePool,
    responder_session_id: i64,
) -> Result<Vec<ReplyWait>, AppError> {
    let result = sqlx::query_as(
        "SELECT id, requester_session_id, responder_session_id, request_message_id, kind,
                (SELECT received_through FROM agent_messages
                 WHERE agent_messages.id = request_message_id) AS received_through
         FROM agent_session_reply_waits
         WHERE responder_session_id = ? AND status = 'armed'
           AND delivery_claim_token IS NULL
           AND NOT EXISTS (
               SELECT 1 FROM agent_messages request
               JOIN agent_message_dispatches d ON d.message_id = request.id
               WHERE request.id = request_message_id AND d.status = 'dispatching'
                 AND request.delivery_state = 'pending_agent'
                 AND NOT EXISTS (
                     SELECT 1 FROM agent_messages answer
                     WHERE answer.session_id = request.session_id AND answer.id > request.id
                       AND answer.role = 'assistant' AND answer.parent_tool_use_id IS NULL))
         ORDER BY id",
    )
    .bind(responder_session_id)
    .fetch_all(pool)
    .await;
    match result {
        Ok(waits) => Ok(waits),
        Err(error) if missing_table(&error, "agent_session_reply_waits") => Ok(Vec::new()),
        Err(error) => Err(error.into()),
    }
}

/// The waits delivered one by one: a merge follow's lead gets its reply in
/// the grouped report instead.
fn unreported(waits: Vec<ReplyWait>, reported_to: Option<i64>) -> impl Iterator<Item = ReplyWait> {
    waits
        .into_iter()
        .filter(move |wait| Some(wait.requester_session_id) != reported_to)
}

/// Marks `requester`'s armed waits on `responder` delivered: a merge follow
/// report carries that reply.
pub(super) async fn consume_armed(
    conn: &mut sqlx::SqliteConnection,
    responder_session_id: i64,
    requester_session_id: i64,
) -> Result<(), AppError> {
    sqlx::query(
        "UPDATE agent_session_reply_waits
         SET status = 'delivered', delivered_at = datetime('now')
         WHERE responder_session_id = ? AND requester_session_id = ?
           AND status = 'armed' AND delivery_claim_token IS NULL",
    )
    .bind(responder_session_id)
    .bind(requester_session_id)
    .execute(conn)
    .await?;
    Ok(())
}

/// Partial test schemas lack the tables of features they do not exercise.
pub(super) fn missing_table(error: &sqlx::Error, table: &str) -> bool {
    matches!(error, sqlx::Error::Database(error)
        if error.message().contains(&format!("no such table: {table}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn arm_refreshes_already_armed_and_failed_waits() {
        let (pool, _state) = test_state().await;
        for starting_status in ["armed", "failed"] {
            sqlx::query(
                "UPDATE agent_session_reply_waits
                 SET status = ?, armed_at = '2000-01-01 00:00:00',
                     delivered_at = datetime('now'), error = 'old failure'
                 WHERE id = 1",
            )
            .bind(starting_status)
            .execute(&pool)
            .await
            .unwrap();

            arm(&pool, 888, 1).await.unwrap();

            let refreshed: (String, Option<String>, Option<String>) = sqlx::query_as(
                "SELECT status, delivered_at, error
                 FROM agent_session_reply_waits WHERE id = 1",
            )
            .fetch_one(&pool)
            .await
            .unwrap();
            assert_eq!(refreshed, ("armed".to_string(), None, None));
        }
    }

    #[tokio::test]
    async fn armed_result_delivers_envelope_with_responder_origin() {
        let (pool, state) = test_state().await;

        let error = deliver_completed(&state, 888).await.unwrap_err();
        assert!(error.to_string().contains("runtime adapter unavailable"));
        let first_uuid: String = sqlx::query_scalar(
            "SELECT delivery_message_uuid FROM agent_session_reply_waits WHERE id = 1",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        arm(&pool, 888, 1).await.unwrap();
        let retry_error = deliver_completed(&state, 888).await.unwrap_err();
        assert!(retry_error
            .to_string()
            .contains("runtime adapter unavailable"));

        let delivered: (String, String, i64, i64, i64) = sqlx::query_as(
            "SELECT m.content, o.origin_kind, o.source_session_id,
                    o.source_feature_id, o.source_project_id
             FROM agent_messages m JOIN agent_message_origins o ON o.message_id = m.id
             WHERE m.session_id = 777 AND m.role = 'user'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert!(delivered.0.contains("<cadencr-reply from-session=\"888\" from-feature=\"43\" from-feature-title=\"Responder\" from-project=\"7\" status=\"completed\" link=\"messaged\" request-message-id=\"1\">"));
        assert!(delivered.0.contains("Finished successfully"));
        assert_eq!(
            (delivered.1, delivered.2, delivered.3, delivered.4),
            ("session_generated".into(), 888, 43, 7)
        );
        let status: String =
            sqlx::query_scalar("SELECT status FROM agent_session_reply_waits WHERE id = 1")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(status, "failed");
        let retried_uuid: String = sqlx::query_scalar(
            "SELECT delivery_message_uuid FROM agent_session_reply_waits WHERE id = 1",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(retried_uuid, first_uuid);
        let reply_count: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM agent_messages
             WHERE session_id = 777 AND role = 'user' AND content LIKE '<cadencr-reply%'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(reply_count, 1, "a claimed wait must not deliver twice");
    }

    #[tokio::test]
    async fn completed_turn_does_not_reuse_assistant_text_before_request() {
        let (pool, state) = test_state().await;
        sqlx::query("UPDATE agent_session_reply_waits SET request_message_id = 2 WHERE id = 1")
            .execute(&pool)
            .await
            .unwrap();

        let error = deliver_completed(&state, 888).await.unwrap_err();
        assert!(error.to_string().contains("runtime adapter unavailable"));

        let content: String = sqlx::query_scalar(
            "SELECT content FROM agent_messages
             WHERE session_id = 777 AND role = 'user' AND content LIKE '<cadencr-reply%'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert!(content.contains("status=\"failed\""));
        assert!(!content.contains("Finished successfully"));
    }

    #[tokio::test]
    async fn busy_requester_reply_is_not_put_in_the_next_turn_queue() {
        let (pool, state) = test_state().await;
        sqlx::query("UPDATE agent_sessions SET status = 'running' WHERE id = 777")
            .execute(&pool)
            .await
            .unwrap();

        let error = deliver_completed(&state, 888).await.unwrap_err();
        assert!(error.to_string().contains("runtime adapter unavailable"));

        let reply_count: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM agent_messages
             WHERE session_id = 777 AND role = 'user' AND content LIKE '<cadencr-reply%'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(
            reply_count, 1,
            "reply must be visible before the requester turn ends"
        );
        let delivery_state: String = sqlx::query_scalar(
            "SELECT delivery_state FROM agent_messages
             WHERE session_id = 777 AND content LIKE '<cadencr-reply%'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(delivery_state, "delivery_failed");
        let queued: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM agent_session_prompt_queue WHERE session_id = 777",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(queued, 0, "automatic replies must steer instead of queue");
    }

    #[tokio::test]
    async fn a_turn_end_also_settles_what_another_machine_waits_for() {
        let (pool, state) = test_state().await;
        sqlx::query(
            "INSERT INTO mesh_peer_reply_waits
                (node_id, source_session_uuid, session_id, request_message_id)
             VALUES ('node-a', '9d3f7f8e-0c55-4f43-9a32-55a0d4c1e7b2', 888, 1)",
        )
        .execute(&pool)
        .await
        .unwrap();

        // The local requester cannot be reached here; the peer wait still ends.
        assert!(deliver_completed(&state, 888).await.is_err());

        let ended: (String, String) =
            sqlx::query_as("SELECT status, body FROM mesh_peer_reply_waits")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(ended, ("completed".into(), "Finished successfully".into()));
    }

    async fn deliver_completed(
        state: &McpControlContext,
        responder_session_id: i64,
    ) -> Result<(), AppError> {
        TurnReplies::capture(&state.write_pool, responder_session_id)
            .await?
            .complete(state)
            .await
    }

    pub(super) async fn test_state() -> (sqlx::SqlitePool, McpControlContext) {
        let pool = crate::shared::test_db::migrated_pool().await;
        seed_fixture(&pool).await;
        let state = McpControlContext::quiet(pool.clone());
        (pool, state)
    }

    async fn seed_fixture(pool: &sqlx::SqlitePool) {
        sqlx::raw_sql(
            "INSERT INTO projects (id, name, path) VALUES (7, 'Proj', '/tmp/proj');
             INSERT INTO features (id, project_id, title, status, type)
             VALUES (42, 7, 'Requester', 'active', 'ws-session'),
                    (43, 7, 'Responder', 'active', 'ws-session');
             INSERT INTO agent_sessions (id, feature_id, agent_type, status, runtime_provider)
             VALUES (777, 42, 'session', 'paused', 'missing_provider'),
                    (888, 43, 'session', 'completed', 'missing_provider');
             INSERT INTO agent_messages (id, session_id, role, content, message_type)
             VALUES (1, 888, 'user', 'Do work', 'user_message'),
                    (2, 888, 'assistant', 'Finished successfully', 'text');
             INSERT INTO agent_session_reply_waits
             (id, requester_session_id, responder_session_id, request_message_id, kind, status, armed_at)
             VALUES (1, 777, 888, 1, 'message', 'armed', datetime('now'));",
        ).execute(pool).await.unwrap();
    }
}
