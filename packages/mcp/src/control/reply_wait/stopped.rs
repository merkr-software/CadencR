//! A child its user stopped. By default its parent hears nothing and keeps
//! waiting, as later guidance may still produce the result. A parent that
//! gathers several children asks to be told (`follow.stop`): waiting on one the
//! user gave up on would hold the others' answers for good.
use super::{claim_and_deliver, load_armed_waits, ReplyOutcome, ReplyWait};
use crate::error::AppError;
use crate::shared::shutdown_flag::is_shutting_down;
use crate::state::McpControlContext;
use sqlx::types::Json;

const STOPPED: &str = "This session was stopped before it answered. \
                       No further reply is scheduled for this request.";

/// What says the responder was stopped on purpose.
#[derive(Clone, Copy, PartialEq, Eq)]
enum StopSign {
    /// Its turn ended on an interruption. Sleep and a restart end one the same
    /// way, so only a recorded user Stop counts.
    Recorded,
    /// The request it waited on was closed instead of answered, which stops
    /// the turn and leaves no record.
    ClosedGate,
}

/// Asks for `wait_id`'s child, and for later messages from the same parent to
/// it, to report a user Stop.
pub(in crate::control) async fn report_stops(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    wait_id: i64,
) -> Result<(), AppError> {
    sqlx::query("UPDATE agent_session_reply_waits SET report_stop = 1 WHERE id = ?")
        .bind(wait_id)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

/// Tells the parents that asked for it that the user stopped `responder`.
pub async fn report_user_stop(state: &McpControlContext, responder: i64) {
    report(state, responder, StopSign::Recorded).await;
}

/// Same, when closing the request `responder` waited on ended its turn.
pub async fn report_gate_stop(state: &McpControlContext, responder: i64) {
    report(state, responder, StopSign::ClosedGate).await;
}

/// The Stops a quit or a crash cut before their parents heard of them.
pub async fn recover_stops(state: &McpControlContext) -> Result<usize, AppError> {
    let pool = &state.write_pool;
    let unread: Vec<i64> = sqlx::query_scalar(
        "SELECT DISTINCT w.responder_session_id FROM agent_session_reply_waits w
         JOIN agent_user_stops u ON u.session_id = w.responder_session_id
         WHERE w.report_stop = 1",
    )
    .fetch_all(pool)
    .await?;
    for responder in unread {
        mark_stopped(pool, responder, StopSign::Recorded).await?;
    }
    let waits: Vec<ReplyWait> = sqlx::query_as(
        "SELECT id, requester_session_id, responder_session_id, request_message_id, kind
         FROM agent_session_reply_waits
         WHERE status = 'armed' AND delivery_claim_token IS NULL AND stopped_at IS NOT NULL
         ORDER BY id",
    )
    .fetch_all(pool)
    .await?;
    let recovered = waits.len();
    deliver_in_background(state, waits);
    Ok(recovered)
}

async fn report(state: &McpControlContext, responder: i64, sign: StopSign) {
    match mark_stopped(&state.write_pool, responder, sign).await {
        // The next start delivers what a quit leaves (`recover_stops`).
        Ok(_) if is_shutting_down() => {}
        Ok(waits) => deliver_in_background(state, waits),
        Err(error) => tracing::error!(responder, %error, "could not read who to tell of a stop"),
    }
}

/// A Stop settles without waiting for another conversation.
fn deliver_in_background(state: &McpControlContext, waits: Vec<ReplyWait>) {
    if waits.is_empty() {
        return;
    }
    let state = state.clone();
    tokio::spawn(async move {
        if let Err(error) = deliver(&state, &waits).await {
            tracing::error!(%error, "could not report a stopped child to its parent");
        }
    });
}

/// The waits this stop ends, saved as such before anyone is told. A message on
/// its way to `responder` runs after the stop: its wait is not one of them.
async fn mark_stopped(
    pool: &sqlx::SqlitePool,
    responder: i64,
    sign: StopSign,
) -> Result<Vec<ReplyWait>, AppError> {
    let mut waits = load_armed_waits(pool, responder).await?;
    if waits.is_empty() {
        return Ok(waits);
    }
    let asked: Vec<i64> = sqlx::query_scalar(
        "SELECT DISTINCT requester_session_id FROM agent_session_reply_waits w
         WHERE responder_session_id = ? AND report_stop = 1
           AND (? OR EXISTS (
               SELECT 1 FROM agent_user_stops u WHERE u.session_id = w.responder_session_id))",
    )
    .bind(responder)
    .bind(sign == StopSign::ClosedGate)
    .fetch_all(pool)
    .await?;
    waits.retain(|wait| asked.contains(&wait.requester_session_id));
    let ids: Vec<i64> = waits.iter().map(|wait| wait.id).collect();
    sqlx::query(
        "UPDATE agent_session_reply_waits SET stopped_at = datetime('now')
         WHERE id IN (SELECT value FROM json_each(?))",
    )
    .bind(Json(ids))
    .execute(pool)
    .await?;
    Ok(waits)
}

async fn deliver(state: &McpControlContext, waits: &[ReplyWait]) -> Result<(), AppError> {
    let mut first_error = None;
    for wait in waits {
        if let Err(error) = claim_and_deliver(state, wait, ReplyOutcome::Stopped, STOPPED).await {
            first_error.get_or_insert(error);
        }
    }
    first_error.map_or(Ok(()), Err)
}

#[cfg(test)]
mod tests {
    use super::super::tests::test_state;
    use super::*;

    async fn deliver_stopped(state: &McpControlContext, responder: i64) -> Result<(), AppError> {
        let waits = mark_stopped(&state.write_pool, responder, StopSign::Recorded).await?;
        deliver(state, &waits).await
    }

    async fn replies(pool: &sqlx::SqlitePool) -> Vec<String> {
        sqlx::query_scalar(
            "SELECT content FROM agent_messages
             WHERE session_id = 777 AND content LIKE '<cadencr-reply%' ORDER BY id",
        )
        .fetch_all(pool)
        .await
        .unwrap()
    }

    async fn ask_for_stops(pool: &sqlx::SqlitePool) {
        let mut tx = pool.begin().await.unwrap();
        report_stops(&mut tx, 1).await.unwrap();
        tx.commit().await.unwrap();
    }

    async fn stop(pool: &sqlx::SqlitePool) {
        cadencr_conversations::restart_continuations::record_user_stop(
            pool,
            888,
            chrono::Utc::now(),
        )
        .await
        .unwrap();
    }

    async fn status(pool: &sqlx::SqlitePool, wait: i64) -> String {
        sqlx::query_scalar("SELECT status FROM agent_session_reply_waits WHERE id = ?")
            .bind(wait)
            .fetch_one(pool)
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn a_stop_stays_silent_unless_the_parent_asked_for_it() {
        let (pool, state) = test_state().await;
        stop(&pool).await;
        deliver_stopped(&state, 888).await.unwrap();
        assert!(replies(&pool).await.is_empty());
        assert_eq!(status(&pool, 1).await, "armed");
    }

    #[tokio::test]
    async fn an_interruption_the_user_did_not_ask_for_is_not_reported() {
        let (pool, state) = test_state().await;
        ask_for_stops(&pool).await;
        deliver_stopped(&state, 888).await.unwrap();
        assert!(replies(&pool).await.is_empty());
        assert_eq!(status(&pool, 1).await, "armed");
    }

    #[tokio::test]
    async fn a_stop_is_reported_once_to_a_parent_that_asked() {
        let (pool, state) = test_state().await;
        ask_for_stops(&pool).await;
        stop(&pool).await;
        // The fixture's parent has no runtime: the envelope is stored, its
        // delivery to an agent is what fails.
        assert!(deliver_stopped(&state, 888).await.is_err());
        deliver_stopped(&state, 888).await.unwrap();
        let replies = replies(&pool).await;
        assert_eq!(replies.len(), 1);
        assert!(replies[0].contains("status=\"stopped\""), "{}", replies[0]);
        assert!(replies[0].contains("This session was stopped"));
        assert!(!replies[0].contains("Finished successfully"));
    }

    /// Closing the request it waited on ends its turn without a recorded Stop.
    #[tokio::test]
    async fn a_closed_gate_is_reported_without_a_recorded_stop() {
        let (pool, state) = test_state().await;
        let closed = |state: McpControlContext| async move {
            mark_stopped(&state.write_pool, 888, StopSign::ClosedGate)
                .await
                .unwrap()
                .len()
        };
        assert_eq!(closed(state.clone()).await, 0, "nobody asked");
        ask_for_stops(&pool).await;
        assert_eq!(closed(state).await, 1);
    }

    #[tokio::test]
    async fn a_stop_cut_by_a_quit_is_reported_at_the_next_start() {
        let (pool, state) = test_state().await;
        ask_for_stops(&pool).await;
        assert_eq!(recover_stops(&state).await.unwrap(), 0, "still at work");
        stop(&pool).await;
        assert_eq!(recover_stops(&state).await.unwrap(), 1);
        tokio::time::timeout(std::time::Duration::from_secs(5), async {
            while replies(&pool).await.is_empty() || status(&pool, 1).await == "armed" {
                tokio::time::sleep(std::time::Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("the parent hears of it");
        assert_eq!(recover_stops(&state).await.unwrap(), 0, "only once");
    }

    /// Closing a gate leaves no other trace for the next start to read.
    #[tokio::test]
    async fn a_closed_gate_is_still_reported_after_a_restart() {
        let (pool, state) = test_state().await;
        ask_for_stops(&pool).await;
        mark_stopped(&pool, 888, StopSign::ClosedGate)
            .await
            .unwrap();
        assert_eq!(recover_stops(&state).await.unwrap(), 1);
    }

    /// Sent while the child was being stopped: it runs next, and answers.
    #[tokio::test]
    async fn a_message_on_its_way_to_the_child_keeps_its_own_wait() {
        let (pool, _state) = test_state().await;
        ask_for_stops(&pool).await;
        sqlx::raw_sql(
            "INSERT INTO agent_messages (id, session_id, role, content, message_type, delivery_state)
             VALUES (3, 888, 'user', 'Try this', 'user_message', 'pending_agent');
             INSERT INTO agent_message_dispatches (message_id, status) VALUES (3, 'dispatching');
             INSERT INTO agent_session_reply_waits
             (id, requester_session_id, responder_session_id, request_message_id, kind, status, armed_at)
             VALUES (2, 777, 888, 3, 'message', 'armed', datetime('now'));",
        )
        .execute(&pool)
        .await
        .unwrap();
        stop(&pool).await;
        let ended = mark_stopped(&pool, 888, StopSign::Recorded).await.unwrap();
        assert_eq!(ended.iter().map(|wait| wait.id).collect::<Vec<_>>(), [1]);
    }

    /// A follow-up question to the same child (`reply: on_turn_end`) keeps what
    /// its spawn asked for.
    #[tokio::test]
    async fn later_messages_from_the_same_parent_report_the_stop_too() {
        let (pool, state) = test_state().await;
        ask_for_stops(&pool).await;
        sqlx::raw_sql(
            "UPDATE agent_session_reply_waits SET status = 'delivered' WHERE id = 1;
             INSERT INTO agent_messages (id, session_id, role, content, message_type)
             VALUES (3, 888, 'user', 'And now?', 'user_message');
             INSERT INTO agent_session_reply_waits
             (id, requester_session_id, responder_session_id, request_message_id, kind, status, armed_at)
             VALUES (2, 777, 888, 3, 'message', 'armed', datetime('now'));",
        )
        .execute(&pool)
        .await
        .unwrap();
        stop(&pool).await;
        assert!(deliver_stopped(&state, 888).await.is_err());
        assert_eq!(replies(&pool).await.len(), 1);
    }
}
