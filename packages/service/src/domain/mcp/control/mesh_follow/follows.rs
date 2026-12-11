//! `agent_session_remote_follows`: what a conversation here follows of one
//! on another machine, what it last saw there and what it already delivered
//! to its agent.

use serde::Serialize;
use utoipa::ToSchema;

use crate::error::AppError;

/// Request ids kept as delivered: far more than one conversation raises.
const DELIVERED_GATES_KEPT: usize = 200;

#[derive(Debug, Clone, sqlx::FromRow)]
pub(super) struct FollowRow {
    pub id: i64,
    pub source_session_id: i64,
    pub source_session_uuid: String,
    pub source_feature_id: i64,
    pub source_archived: bool,
    pub node_id: String,
    pub session_uuid: String,
    pub follow_gates: bool,
    pub follow_completion: bool,
    pub delivered_gates: String,
    pub replies_through: i64,
    pub ended_at: Option<String>,
}

impl FollowRow {
    pub fn delivered(&self) -> Result<Vec<String>, AppError> {
        serde_json::from_str(&self.delivered_gates).map_err(|error| {
            AppError::internal(format!("follow {} delivered gates: {error}", self.id))
        })
    }
}

/// What a follow asks for: gates, completion, or both.
#[derive(Debug, Clone, Copy)]
pub(crate) struct FollowWants {
    pub gates: bool,
    pub completion: bool,
}

/// Start following (or widen an existing follow and reopen it). Returns its id.
pub(crate) async fn upsert(
    pool: &sqlx::SqlitePool,
    source_session_id: i64,
    node_id: &str,
    session_uuid: &str,
    wants: FollowWants,
) -> Result<i64, AppError> {
    Ok(sqlx::query_scalar(
        "INSERT INTO agent_session_remote_follows
             (source_session_id, node_id, session_uuid, follow_gates, follow_completion)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (source_session_id, node_id, session_uuid) DO UPDATE SET
             follow_gates = max(follow_gates, excluded.follow_gates),
             follow_completion = max(follow_completion, excluded.follow_completion),
             ended_at = NULL, updated_at = datetime('now')
         RETURNING id",
    )
    .bind(source_session_id)
    .bind(node_id)
    .bind(session_uuid)
    .bind(wants.gates)
    .bind(wants.completion)
    .fetch_one(pool)
    .await?)
}

pub(super) async fn load(pool: &sqlx::SqlitePool, id: i64) -> Result<Option<FollowRow>, AppError> {
    Ok(sqlx::query_as(
        "SELECT r.id, r.source_session_id, s.uuid AS source_session_uuid,
                s.feature_id AS source_feature_id, f.status = 'archived' AS source_archived,
                r.node_id, r.session_uuid, r.follow_gates, r.follow_completion,
                r.delivered_gates, r.replies_through, r.ended_at
         FROM agent_session_remote_follows r
         JOIN agent_sessions s ON s.id = r.source_session_id
         JOIN features f ON f.id = s.feature_id
         WHERE r.id = ?",
    )
    .bind(id)
    .fetch_optional(pool)
    .await?)
}

/// Follows still running, to resume at startup.
pub(super) async fn open_ids(pool: &sqlx::SqlitePool) -> Result<Vec<i64>, AppError> {
    Ok(sqlx::query_scalar(
        "SELECT id FROM agent_session_remote_follows WHERE ended_at IS NULL ORDER BY id",
    )
    .fetch_all(pool)
    .await?)
}

/// Record what the other machine said; whether anything a client shows changed.
pub(super) async fn record_snapshot(
    pool: &sqlx::SqlitePool,
    id: i64,
    state: &str,
    title: &str,
    pending_gates: &[String],
) -> Result<bool, AppError> {
    let pending = serde_json::to_string(pending_gates)
        .map_err(|error| AppError::internal(format!("pending gates: {error}")))?;
    let changed = sqlx::query(
        "UPDATE agent_session_remote_follows
         SET state = ?, title = ?, pending_gates = ?, last_error = NULL,
             updated_at = datetime('now')
         WHERE id = ? AND (state IS NOT ? OR title IS NOT ? OR pending_gates IS NOT ?
                           OR last_error IS NOT NULL)",
    )
    .bind(state)
    .bind(title)
    .bind(&pending)
    .bind(id)
    .bind(state)
    .bind(title)
    .bind(&pending)
    .execute(pool)
    .await?;
    Ok(changed.rows_affected() > 0)
}

/// Record the gates delivered to the agent here (the latest ones kept).
pub(super) async fn mark_gates_delivered(
    pool: &sqlx::SqlitePool,
    id: i64,
    mut delivered: Vec<String>,
) -> Result<(), AppError> {
    let overflow = delivered.len().saturating_sub(DELIVERED_GATES_KEPT);
    delivered.drain(..overflow);
    let json = serde_json::to_string(&delivered)
        .map_err(|error| AppError::internal(format!("delivered gates: {error}")))?;
    sqlx::query("UPDATE agent_session_remote_follows SET delivered_gates = ? WHERE id = ?")
        .bind(json)
        .bind(id)
        .execute(pool)
        .await?;
    Ok(())
}

pub(super) async fn mark_reply_delivered(
    pool: &sqlx::SqlitePool,
    id: i64,
    reply_id: i64,
) -> Result<(), AppError> {
    sqlx::query(
        "UPDATE agent_session_remote_follows SET replies_through = max(replies_through, ?)
         WHERE id = ?",
    )
    .bind(reply_id)
    .bind(id)
    .execute(pool)
    .await?;
    Ok(())
}

/// The last call to the other machine failed; whether that is news.
pub(super) async fn record_error(
    pool: &sqlx::SqlitePool,
    id: i64,
    error: &str,
) -> Result<bool, AppError> {
    let changed = sqlx::query(
        "UPDATE agent_session_remote_follows SET last_error = ?, updated_at = datetime('now')
         WHERE id = ? AND last_error IS NOT ?",
    )
    .bind(error)
    .bind(id)
    .bind(error)
    .execute(pool)
    .await?;
    Ok(changed.rows_affected() > 0)
}

/// Stop following: the conversation there is gone or archived (`gone`), or
/// this one is archived, or that machine cannot be followed. A new message
/// or spawn from here reopens it through [`upsert`].
pub(super) async fn end(pool: &sqlx::SqlitePool, id: i64, gone: bool) -> Result<(), AppError> {
    sqlx::query(
        "UPDATE agent_session_remote_follows
         SET ended_at = datetime('now'), pending_gates = '[]',
             state = CASE WHEN ? THEN 'gone' ELSE state END, updated_at = datetime('now')
         WHERE id = ?",
    )
    .bind(gone)
    .bind(id)
    .execute(pool)
    .await?;
    Ok(())
}

/// A conversation on another machine that one here follows, as clients show it.
#[derive(Debug, Clone, Serialize, ToSchema, sqlx::FromRow)]
pub struct RemoteFollow {
    pub node_id: String,
    pub session_uuid: String,
    /// `running`, `waiting` (a gate waits for an answer), `done`, `failed`
    /// or `gone` (deleted or archived there).
    pub state: String,
    pub title: Option<String>,
    /// Request ids of the gates pending there.
    #[sqlx(json)]
    pub pending_gates: Vec<String>,
    pub follow_gates: bool,
    pub follow_completion: bool,
    /// The last call to that machine failed (it may be offline); the state
    /// is the last one heard.
    pub last_error: Option<String>,
    pub updated_at: String,
}

pub(crate) async fn list_for_feature(
    pool: &sqlx::SqlitePool,
    feature_id: i64,
) -> Result<Vec<RemoteFollow>, AppError> {
    Ok(sqlx::query_as(
        "SELECT r.node_id, r.session_uuid, r.state, r.title, r.pending_gates, r.follow_gates,
                r.follow_completion, r.last_error, r.updated_at
         FROM agent_session_remote_follows r JOIN agent_sessions s ON s.id = r.source_session_id
         WHERE s.feature_id = ? ORDER BY r.id",
    )
    .bind(feature_id)
    .fetch_all(pool)
    .await?)
}
