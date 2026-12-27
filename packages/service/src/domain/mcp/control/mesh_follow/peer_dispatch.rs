//! The hand-over to the agent here of a prompt another machine sent (a
//! message, a handed-over brief). Its intent is recorded with the message
//! (`agent_message_dispatches`, `pending`) and claimed once: a retry of the
//! same message, or a restart, finds what became of it instead of reporting
//! a prompt delivered that never was, or delivering it twice.

use std::time::Duration;

use sqlx::SqliteConnection;

use super::peer_waits;
use crate::domain::mcp::control::generated_message::dispatch_generated_prompt;
use crate::domain::mcp::state::McpControlContext;
use crate::domain::sessions::message_dispatch::{mark_failed, mark_succeeded};
use crate::domain::sessions::user_messages::PersistedUserMessage;
use crate::error::AppError;

/// How long an answer waits for the prompt's delivery (agent start) before
/// reporting it still running.
const DISPATCH_WAIT: Duration = Duration::from_secs(10);

/// Record that the message `message_id` is to be handed over, in the
/// transaction that records it.
pub(super) async fn record_intent(
    connection: &mut SqliteConnection,
    message_id: i64,
) -> Result<(), AppError> {
    sqlx::query(
        "INSERT INTO agent_message_dispatches (message_id, status) VALUES (?, 'pending')
         ON CONFLICT (message_id) DO NOTHING",
    )
    .bind(message_id)
    .execute(connection)
    .await?;
    Ok(())
}

/// What became of a message's hand-over.
#[derive(Debug, PartialEq, Eq)]
enum Claim {
    /// Never begun: this caller hands it over.
    Claimed(String),
    Dispatched,
    InProgress,
    Failed(String),
}

async fn claim(pool: &sqlx::SqlitePool, message_id: i64) -> Result<Claim, AppError> {
    let token = uuid::Uuid::new_v4().to_string();
    let claimed: Option<String> = sqlx::query_scalar(
        "UPDATE agent_message_dispatches
         SET status = 'dispatching', attempt_count = attempt_count + 1, claim_token = ?,
             claimed_at = datetime('now'), updated_at = datetime('now')
         WHERE message_id = ? AND status = 'pending'
         RETURNING claim_token",
    )
    .bind(&token)
    .bind(message_id)
    .fetch_optional(pool)
    .await?;
    if claimed.is_some() {
        return Ok(Claim::Claimed(token));
    }
    let recorded: Option<(String, Option<String>)> =
        sqlx::query_as("SELECT status, error FROM agent_message_dispatches WHERE message_id = ?")
            .bind(message_id)
            .fetch_optional(pool)
            .await?;
    match recorded {
        // Recorded before hand-overs were: delivered the first time.
        None => Ok(Claim::Dispatched),
        Some((status, error)) => match status.as_str() {
            "dispatched" => Ok(Claim::Dispatched),
            "dispatching" => Ok(Claim::InProgress),
            "error" => {
                Ok(Claim::Failed(error.unwrap_or_else(|| {
                    "the prompt could not be delivered".to_string()
                })))
            }
            other => Err(AppError::internal(format!(
                "message {message_id} has hand-over status '{other}'"
            ))),
        },
    }
}

/// Deliver a prompt another machine sent, once, in the background; report
/// its outcome when it settles within [`DISPATCH_WAIT`], else that it is
/// still running. Sent again, it reports what became of the first hand-over.
/// A failure ends `reply_wait` as failed, so the machine waiting for that
/// turn hears of it either way.
pub(crate) async fn dispatch_peer_prompt(
    state: &McpControlContext,
    feature_id: i64,
    session_id: i64,
    message: PersistedUserMessage,
    reply_wait: Option<i64>,
) -> (Option<String>, bool) {
    let token = match claim(&state.write_pool, message.id).await {
        Ok(Claim::Claimed(token)) => token,
        Ok(Claim::Dispatched) => return (None, false),
        Ok(Claim::InProgress) => return (None, true),
        Ok(Claim::Failed(error)) => return (Some(error), false),
        Err(error) => {
            return (
                Some(format!("the delivery could not start: {error}")),
                false,
            )
        }
    };
    let state = state.clone();
    let task = tokio::spawn(async move {
        let handover = HandOver {
            feature_id,
            session_id,
            message: &message,
            token: &token,
            reply_wait,
        };
        handover.run(&state).await
    });
    match tokio::time::timeout(DISPATCH_WAIT, task).await {
        Ok(Ok(Ok(()))) => (None, false),
        Ok(Ok(Err(error))) => (Some(error.to_string()), false),
        Ok(Err(error)) => (Some(format!("delivery task failed: {error}")), false),
        Err(_) => (None, true),
    }
}

struct HandOver<'a> {
    feature_id: i64,
    session_id: i64,
    message: &'a PersistedUserMessage,
    token: &'a str,
    reply_wait: Option<i64>,
}

impl HandOver<'_> {
    /// Hand the claimed message over and record how it went.
    async fn run(&self, state: &McpControlContext) -> Result<(), AppError> {
        let delivered = match uuid::Uuid::parse_str(&self.message.message_uuid) {
            Ok(identity) => {
                dispatch_generated_prompt(
                    state,
                    self.feature_id,
                    self.session_id,
                    &self.message.content,
                    identity,
                )
                .await
            }
            Err(error) => Err(AppError::internal(format!("invalid message UUID: {error}"))),
        };
        let pool = &state.write_pool;
        let Err(error) = delivered else {
            return mark_succeeded(pool, self.message.id, self.token).await;
        };
        let recorded = mark_failed(pool, self.message.id, self.token, &error.to_string()).await;
        let ended = match self.reply_wait {
            Some(wait) => {
                let reason = format!("The prompt could not be delivered: {error}");
                peer_waits::fail(state, self.session_id, wait, &reason).await
            }
            None => Ok(()),
        };
        match (recorded, ended) {
            (Ok(()), Ok(())) => Err(error),
            (Err(cause), _) | (_, Err(cause)) => Err(AppError::internal(format!(
                "{error}; and its failure could not be recorded: {cause}"
            ))),
        }
    }
}

/// At startup, settle what a stop left of these hand-overs: one recorded
/// but never begun is begun; the wait of one that failed, or that the stop
/// cut short (the restart failed its claim), or that a Stop withdrew, before
/// the agent received it ends as failed, so the machine waiting for it hears
/// of it. A message the
/// agent received keeps its wait for the turn that answers it. Returns how
/// many it settled.
pub async fn recover_peer_deliveries(state: &McpControlContext) -> Result<usize, AppError> {
    let pending = never_begun(&state.read_pool).await?;
    let begun = pending.len();
    for (feature_id, session_id, wait, message) in pending {
        let state = state.clone();
        tokio::spawn(async move {
            let (error, _) =
                dispatch_peer_prompt(&state, feature_id, session_id, message, Some(wait)).await;
            if let Some(error) = error {
                tracing::warn!(session_id, wait, %error, "a prompt from another machine was not delivered after a restart");
            }
        });
    }
    let failed: Vec<(i64, i64, bool, Option<String>)> = sqlx::query_as(
        "SELECT w.id, w.session_id, d.status = 'error', d.error FROM mesh_peer_reply_waits w
         JOIN agent_message_dispatches d ON d.message_id = w.request_message_id
         JOIN agent_messages m ON m.id = w.request_message_id
         WHERE w.status = 'armed' AND m.delivery_state IS NOT 'received_agent'
           AND (d.status = 'error' OR m.delivery_state = 'delivery_failed')",
    )
    .fetch_all(&state.read_pool)
    .await?;
    for (wait, session_id, dispatch_failed, error) in &failed {
        let reason = if *dispatch_failed {
            let why = error.as_deref().unwrap_or("the service stopped");
            format!("The prompt could not be delivered: {why}")
        } else {
            peer_waits::WITHDRAWN.to_string()
        };
        peer_waits::fail(state, *session_id, *wait, &reason).await?;
    }
    Ok(failed.len() + begun)
}

#[derive(sqlx::FromRow)]
struct NeverBegun {
    feature_id: i64,
    session_id: i64,
    wait_id: i64,
    message_id: i64,
    message_uuid: String,
    content: String,
    created_at: String,
}

/// Prompts recorded with a wait whose hand-over never began, in a
/// conversation still open.
async fn never_begun(
    pool: &sqlx::SqlitePool,
) -> Result<Vec<(i64, i64, i64, PersistedUserMessage)>, AppError> {
    let rows: Vec<NeverBegun> = sqlx::query_as(
        "SELECT s.feature_id, w.session_id, w.id AS wait_id, m.id AS message_id,
                m.message_uuid, m.content, m.created_at
         FROM mesh_peer_reply_waits w
         JOIN agent_message_dispatches d ON d.message_id = w.request_message_id
         JOIN agent_messages m ON m.id = w.request_message_id
         JOIN agent_sessions s ON s.id = w.session_id
         JOIN features f ON f.id = s.feature_id
         WHERE w.status = 'armed' AND d.status = 'pending' AND m.message_uuid IS NOT NULL
           AND f.status != 'archived'
         ORDER BY w.id",
    )
    .fetch_all(pool)
    .await?;
    Ok(rows
        .into_iter()
        .map(|row| {
            let message = PersistedUserMessage {
                id: row.message_id,
                message_uuid: row.message_uuid,
                content: row.content,
                created_at: row.created_at,
                delivery_state: None,
                inserted: false,
            };
            (row.feature_id, row.session_id, row.wait_id, message)
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shared::migrate::{run_migrations, MigrationContext};

    async fn pool() -> sqlx::SqlitePool {
        let pool = sqlx::SqlitePool::connect("sqlite::memory:").await.unwrap();
        run_migrations(&MigrationContext::pool_only(&pool))
            .await
            .unwrap();
        sqlx::raw_sql(
            "INSERT INTO projects (id, name, path) VALUES (7, 'P', '/tmp/p');
             INSERT INTO features (id, project_id, title, status, type)
             VALUES (43, 7, 'Child', 'active', 'ws-session');
             INSERT INTO agent_sessions (id, feature_id, agent_type, status)
             VALUES (888, 43, 'session', 'idle');
             INSERT INTO agent_messages (id, session_id, role, content, message_type)
             VALUES (1, 888, 'user', 'Brief', 'user_message'),
                    (2, 888, 'user', 'Old', 'user_message');",
        )
        .execute(&pool)
        .await
        .unwrap();
        pool
    }

    /// The first caller hands it over; a retry hears what became of it; a
    /// message recorded before hand-overs were tracked counts as delivered.
    #[tokio::test]
    async fn a_hand_over_is_claimed_once_and_its_outcome_kept() {
        let pool = pool().await;
        let mut connection = pool.acquire().await.unwrap();
        record_intent(&mut connection, 1).await.unwrap();
        record_intent(&mut connection, 1).await.unwrap();
        drop(connection);

        let Claim::Claimed(token) = claim(&pool, 1).await.unwrap() else {
            panic!("the first caller claims it");
        };
        assert_eq!(claim(&pool, 1).await.unwrap(), Claim::InProgress);
        mark_failed(&pool, 1, &token, "no agent").await.unwrap();
        assert_eq!(
            claim(&pool, 1).await.unwrap(),
            Claim::Failed("no agent".into())
        );
        assert_eq!(claim(&pool, 2).await.unwrap(), Claim::Dispatched);
    }
}
