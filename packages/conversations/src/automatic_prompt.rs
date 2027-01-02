//! Prompts CadencR sends on its own, with nobody in front: when a
//! conversation can take one, how it goes out, and what became of its turn.
//!
//! Such a prompt never takes the place of the user's. It waits for a free
//! conversation, starts its own turn or none, and is shown in the transcript
//! as sent by CadencR.

use chrono::{DateTime, Utc};
use sqlx::SqlitePool;
use uuid::Uuid;

use crate::error::AppError;
use crate::prompt_queue::delivery::session_is_idle;
use crate::prompt_queue::store::{has_pending, Pick};
use crate::restart_continuations::{
    deliver_prompt, settle_before_prompt, Continuation, QUIT_MARKER_CONTENT,
};
use crate::sessions::user_messages::last_user_message_id;
use crate::state::ConversationsContext;
use crate::ws_session::persistence::WsSessionPersistence;
use crate::ws_session::runtime::prompt::resume_admission::{is_superseded, ResumeAdmission};

/// What keeps a conversation from taking an automatic prompt now.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Occupied {
    /// A turn runs, or will resume after the restart that cut it off.
    Working,
    /// Its agent asked a question or a permission.
    AsksUser,
    /// Messages wait for their turn.
    Queue,
}

/// `None` when the conversation is free.
pub async fn occupied(
    state: &ConversationsContext,
    session_id: i64,
) -> Result<Option<Occupied>, AppError> {
    let row = WsSessionPersistence::get_session_row(&state.write_pool, session_id)
        .await?
        .ok_or_else(|| AppError::NotFound("Session not found".to_string()))?;
    if state.session_status_tx.is_waiting_on_gate(session_id) || row.has_pending_user_input() {
        return Ok(Some(Occupied::AsksUser));
    }
    let resumes: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM restart_continuations
                        WHERE session_id = ? AND state = 'pending')",
    )
    .bind(session_id)
    .fetch_one(&state.write_pool)
    .await?;
    if resumes || !session_is_idle(state, session_id).await? {
        return Ok(Some(Occupied::Working));
    }
    let queued = has_pending(&state.write_pool, session_id, Pick::Next).await?;
    Ok(queued.then_some(Occupied::Queue))
}

/// Whether the agent left work running that will start its next turn.
pub async fn has_background_work(pool: &SqlitePool, session_id: i64) -> Result<bool, AppError> {
    Ok(sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM agent_background_work WHERE session_id = ?)",
    )
    .bind(session_id)
    .fetch_one(pool)
    .await?)
}

/// The conversation as it was found free: the prompt is dropped if the user
/// writes, stops, or starts a turn after that.
#[derive(Debug, Clone, Copy)]
pub struct Opening {
    last_user_message_id: i64,
    at: DateTime<Utc>,
}

/// Taken before [`occupied`] is asked, so that nothing slips between the two.
pub async fn opening(state: &ConversationsContext, session_id: i64) -> Result<Opening, AppError> {
    let at = Utc::now();
    Ok(Opening {
        last_user_message_id: last_user_message_id(&state.write_pool, session_id).await?,
        at,
    })
}

pub struct AutomaticPrompt {
    pub feature_id: i64,
    pub session_id: i64,
    pub text: String,
    pub message_uuid: Uuid,
    /// `agent_message_origins.note`: how the frontend says where it is from.
    pub origin_note: &'static str,
    pub opening: Opening,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Delivery {
    /// The agent has it.
    Taken,
    /// The user was faster: it was not sent.
    Superseded,
}

/// Show the prompt in the transcript and start its turn. Returns once the
/// agent took it, not once it answered.
pub async fn send(
    state: &ConversationsContext,
    prompt: AutomaticPrompt,
) -> Result<Delivery, AppError> {
    let mut connection = state.write_pool.acquire().await?;
    settle_before_prompt(&mut connection, prompt.session_id).await?;
    drop(connection);
    let sent = deliver_prompt(
        state,
        Continuation {
            feature_id: prompt.feature_id,
            session_id: prompt.session_id,
            prompt: prompt.text.into(),
            message_uuid: prompt.message_uuid,
            origin_note: prompt.origin_note,
            admission: Some(ResumeAdmission {
                last_user_message_id: prompt.opening.last_user_message_id,
                forgives_stops_until: Some(prompt.opening.at),
            }),
        },
    )
    .await;
    match sent {
        Ok(()) => Ok(Delivery::Taken),
        Err(error) if is_superseded(&error) => Ok(Delivery::Superseded),
        Err(error) => Err(error),
    }
}

/// What the transcript says of an automatic prompt.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Trace {
    /// It is not in the transcript: it never was, or a rewind took it back.
    Absent,
    Present(TurnTrace),
}

/// What happened since the prompt, whether or not its turn is over.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct TurnTrace {
    /// The user stopped it, or quit CadencR without having it resumed.
    pub stopped: bool,
    /// Nothing came after this error.
    pub error: Option<String>,
    /// Nothing came after it, not even a receipt: when no turn runs, nothing
    /// says that the agent got it.
    pub silent: bool,
}

pub async fn trace(
    pool: &SqlitePool,
    session_id: i64,
    message_uuid: &str,
) -> Result<Trace, AppError> {
    let message: Option<(i64, Option<String>, String)> = sqlx::query_as(
        "SELECT id, delivery_state, created_at FROM agent_messages
         WHERE session_id = ? AND message_uuid = ? AND message_type = 'user_message'",
    )
    .bind(session_id)
    .bind(message_uuid)
    .fetch_optional(pool)
    .await?;
    let Some((message_id, delivery, sent_at)) = message else {
        return Ok(Trace::Absent);
    };
    // A turn's start clears any earlier Stop, if the service lived that long.
    let stopped: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM agent_user_stops
                        WHERE session_id = ?1 AND julianday(stopped_at) >= julianday(?4))
             OR EXISTS (SELECT 1 FROM agent_messages
                        WHERE session_id = ?1 AND id > ?2
                          AND message_type = 'turn_interrupted' AND content IN ('', ?3))",
    )
    .bind(session_id)
    .bind(message_id)
    .bind(QUIT_MARKER_CONTENT)
    .bind(sent_at)
    .fetch_one(pool)
    .await?;
    let last: Option<(String, String)> = sqlx::query_as(
        "SELECT message_type, content FROM agent_messages
         WHERE session_id = ? AND id > ? AND message_type <> 'turn_interrupted'
         ORDER BY id DESC LIMIT 1",
    )
    .bind(session_id)
    .bind(message_id)
    .fetch_optional(pool)
    .await?;
    let unconfirmed = matches!(
        delivery.as_deref(),
        Some("pending_agent" | "delivery_failed")
    );
    Ok(Trace::Present(TurnTrace {
        stopped,
        silent: last.is_none() && unconfirmed,
        error: last.and_then(|(kind, content)| (kind == "error").then_some(content)),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::restart_continuations::record_user_stop;
    use crate::test_support::fixture;

    async fn session(pool: &SqlitePool, feature_id: i64, status: &str) -> i64 {
        sqlx::query_scalar(
            "INSERT INTO agent_sessions (feature_id, agent_type, status)
             VALUES (?, 'session', ?) RETURNING id",
        )
        .bind(feature_id)
        .bind(status)
        .fetch_one(pool)
        .await
        .unwrap()
    }

    async fn message(pool: &SqlitePool, session_id: i64, kind: &str, content: &str) {
        let uuid = (kind == "user_message").then_some("prompt");
        sqlx::query(
            "INSERT INTO agent_messages (session_id, role, content, message_type, message_uuid)
             VALUES (?, 'system', ?, ?, ?)",
        )
        .bind(session_id)
        .bind(content)
        .bind(kind)
        .bind(uuid)
        .execute(pool)
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn a_conversation_is_free_once_nothing_of_the_user_waits() {
        let (pool, _, feature_id) = fixture().await;
        let state = ConversationsContext::quiet(pool.clone());
        let id = session(&pool, feature_id, "completed").await;
        assert_eq!(occupied(&state, id).await.unwrap(), None);

        sqlx::query(
            "INSERT INTO agent_session_prompt_queue (session_id, content)
             VALUES (?, 'next')",
        )
        .bind(id)
        .execute(&pool)
        .await
        .unwrap();
        assert_eq!(occupied(&state, id).await.unwrap(), Some(Occupied::Queue));

        sqlx::query("UPDATE agent_sessions SET status = 'running' WHERE id = ?")
            .bind(id)
            .execute(&pool)
            .await
            .unwrap();
        assert_eq!(occupied(&state, id).await.unwrap(), Some(Occupied::Working));

        sqlx::query("UPDATE agent_sessions SET pending_permission = '{}' WHERE id = ?")
            .bind(id)
            .execute(&pool)
            .await
            .unwrap();
        assert_eq!(
            occupied(&state, id).await.unwrap(),
            Some(Occupied::AsksUser)
        );
    }

    #[tokio::test]
    async fn the_trace_tells_a_stop_from_an_error_from_an_answer() {
        let (pool, _, feature_id) = fixture().await;
        let id = session(&pool, feature_id, "completed").await;
        let read = || async { trace(&pool, id, "prompt").await.unwrap() };
        assert_eq!(read().await, Trace::Absent);

        message(&pool, id, "turn_interrupted", "").await;
        message(&pool, id, "user_message", "fix it").await;
        assert_eq!(read().await, Trace::Present(TurnTrace::default()));

        sqlx::query("UPDATE agent_messages SET delivery_state = 'pending_agent' WHERE message_uuid = 'prompt'")
            .execute(&pool)
            .await
            .unwrap();
        assert!(matches!(read().await, Trace::Present(turn) if turn.silent));

        message(&pool, id, "error", "overloaded").await;
        assert_eq!(
            read().await,
            Trace::Present(TurnTrace {
                error: Some("overloaded".into()),
                ..TurnTrace::default()
            })
        );

        // A restart is no Stop: the turn resumes.
        message(&pool, id, "turn_interrupted", "restart").await;
        message(&pool, id, "text", "done").await;
        assert_eq!(read().await, Trace::Present(TurnTrace::default()));

        record_user_stop(&pool, id, Utc::now()).await.unwrap();
        assert!(matches!(read().await, Trace::Present(turn) if turn.stopped));

        // Not even when the agent never confirmed the prompt it cut.
        sqlx::query("UPDATE agent_messages SET delivery_state = 'delivery_failed' WHERE message_uuid = 'prompt'")
            .execute(&pool)
            .await
            .unwrap();
        assert!(matches!(read().await, Trace::Present(turn) if turn.stopped));

        // A Stop from before the prompt is not about it.
        sqlx::query("UPDATE agent_user_stops SET stopped_at = '2020-01-01T00:00:00.000000Z'")
            .execute(&pool)
            .await
            .unwrap();
        assert!(matches!(read().await, Trace::Present(turn) if !turn.stopped));
    }
}
