//! `mesh_launch_queue` rows. Every state change is one conditional UPDATE,
//! so a delivery, a cancel and a retry racing each other never both win.

use sqlx::SqlitePool;

use super::attachments;
use super::model::{LaunchError, LaunchState, NewLaunch, QueuedLaunch};
use crate::domain::mesh::session_wire::PeerBranch;
use crate::domain::placement::PlacementSummary;
use crate::error::AppError;

const COLUMNS: &str = "q.uuid, q.target_node_id, n.name AS target_name, q.project_id,
    q.origin_identity, q.remote_url, q.title, q.prompt, q.attachments, q.branch, q.provider,
    q.model, q.thinking_level, q.permission_mode, q.access_mode, q.placement,
    q.requested_by_kind, q.requested_by, q.schedule_id, q.state, q.attempts,
    q.next_attempt_at, q.sent_at, q.last_error_code, q.last_error, q.last_error_details,
    q.delivered_session_uuid, q.delivered_conversation_uuid, q.created_at, q.updated_at";

const FROM: &str = "FROM mesh_launch_queue q LEFT JOIN mesh_nodes n ON n.id = q.target_node_id";

const NOW: &str = "strftime('%Y-%m-%dT%H:%M:%SZ', 'now')";

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct LaunchRow {
    pub uuid: String,
    pub target_node_id: String,
    pub target_name: Option<String>,
    pub project_id: Option<i64>,
    pub origin_identity: String,
    pub remote_url: String,
    pub title: Option<String>,
    pub prompt: String,
    pub attachments: Option<String>,
    pub branch: String,
    pub provider: Option<String>,
    pub model: Option<String>,
    pub thinking_level: Option<String>,
    pub permission_mode: Option<String>,
    pub access_mode: Option<String>,
    pub placement: Option<String>,
    pub requested_by_kind: String,
    pub requested_by: String,
    pub schedule_id: Option<i64>,
    pub state: LaunchState,
    pub attempts: i64,
    pub next_attempt_at: Option<String>,
    pub sent_at: Option<String>,
    pub last_error_code: Option<String>,
    pub last_error: Option<String>,
    pub last_error_details: Option<String>,
    pub delivered_session_uuid: Option<String>,
    pub delivered_conversation_uuid: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

impl LaunchRow {
    pub fn branch(&self) -> Result<PeerBranch, AppError> {
        serde_json::from_str(&self.branch)
            .map_err(|error| AppError::internal(format!("queued branch unreadable: {error}")))
    }

    pub fn placement(&self) -> Result<Option<PlacementSummary>, AppError> {
        self.placement
            .as_deref()
            .map(serde_json::from_str)
            .transpose()
            .map_err(|error| AppError::internal(format!("queued placement unreadable: {error}")))
    }

    pub fn into_view(self) -> Result<QueuedLaunch, AppError> {
        let last_error = self.last_error_code.map(|code| LaunchError {
            code,
            message: self.last_error.unwrap_or_default(),
            details: self
                .last_error_details
                .as_deref()
                .and_then(|json| serde_json::from_str(json).ok()),
        });
        Ok(QueuedLaunch {
            state: self.state,
            attachment_count: attachments::count(self.attachments.as_deref()),
            uuid: self.uuid,
            target_node_id: self.target_node_id,
            target_name: self.target_name,
            project_id: self.project_id,
            origin_identity: self.origin_identity,
            title: self.title,
            prompt: self.prompt,
            provider: self.provider,
            model: self.model,
            attempts: self.attempts,
            next_attempt_at: self.next_attempt_at,
            sent: self.sent_at.is_some(),
            last_error,
            delivered_session_uuid: self.delivered_session_uuid,
            delivered_conversation_uuid: self.delivered_conversation_uuid,
            requested_by_kind: self.requested_by_kind,
            requested_by: self.requested_by,
            schedule_id: self.schedule_id,
            created_at: self.created_at,
            updated_at: self.updated_at,
        })
    }
}

fn to_json<T: serde::Serialize>(value: &T) -> Result<String, AppError> {
    serde_json::to_string(value).map_err(|error| AppError::internal(error.to_string()))
}

/// Write `launch` as waiting. A uuid already there is kept as it is (a
/// schedule's run retried after a crash): `false`.
pub async fn insert(tx: &mut sqlx::SqliteConnection, launch: &NewLaunch) -> Result<bool, AppError> {
    let placement = launch.placement.as_ref().map(to_json).transpose()?;
    let inserted = sqlx::query(
        "INSERT INTO mesh_launch_queue (uuid, target_node_id, project_id, origin_identity,
            remote_url, title, prompt, attachments, branch, provider, model, thinking_level,
            permission_mode, access_mode, placement, requested_by_kind, requested_by, schedule_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (uuid) DO NOTHING",
    )
    .bind(&launch.uuid)
    .bind(&launch.target_node_id)
    .bind(launch.project_id)
    .bind(&launch.origin_identity)
    .bind(&launch.remote_url)
    .bind(&launch.title)
    .bind(&launch.prompt)
    .bind(&launch.attachments)
    .bind(to_json(&launch.branch)?)
    .bind(&launch.provider)
    .bind(&launch.model)
    .bind(&launch.thinking_level)
    .bind(&launch.permission_mode)
    .bind(&launch.access_mode)
    .bind(placement)
    .bind(launch.requester.kind())
    .bind(launch.requester.id())
    .bind(launch.schedule_id)
    .execute(&mut *tx)
    .await?
    .rows_affected();
    Ok(inserted == 1)
}

/// The schedule's launch still waiting and not yet sent, recorded as
/// skipped: a newer run replaces it. One already sent may exist there, so it
/// keeps waiting for its answer. Its uuid, if one was replaced.
pub async fn skip_waiting_of_schedule(
    tx: &mut sqlx::SqliteConnection,
    schedule_id: i64,
    replaced_by: &str,
) -> Result<Option<String>, AppError> {
    let sql = format!(
        "UPDATE mesh_launch_queue SET state = 'skipped', last_error_code = 'MESH_QUEUE_REPLACED',
            last_error = ?, updated_at = {NOW}
         WHERE schedule_id = ? AND state = 'waiting' AND sent_at IS NULL AND uuid <> ?
         RETURNING uuid"
    );
    Ok(sqlx::query_scalar(sqlx::AssertSqlSafe(sql))
        .bind(format!(
            "A newer run of its schedule ({replaced_by}) replaced it"
        ))
        .bind(schedule_id)
        .bind(replaced_by)
        .fetch_optional(&mut *tx)
        .await?)
}

pub async fn get(pool: &SqlitePool, uuid: &str) -> Result<Option<LaunchRow>, AppError> {
    let sql = format!("SELECT {COLUMNS} {FROM} WHERE q.uuid = ?");
    Ok(sqlx::query_as(sqlx::AssertSqlSafe(sql))
        .bind(uuid)
        .fetch_optional(pool)
        .await?)
}

/// Every launch still open, and those settled within the last day, newest
/// first.
pub async fn list(pool: &SqlitePool) -> Result<Vec<LaunchRow>, AppError> {
    let sql = format!(
        "SELECT {COLUMNS} {FROM}
         WHERE q.state IN ('waiting', 'delivering', 'failed')
            OR q.updated_at >= strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '-1 day')
         ORDER BY q.created_at DESC, q.id DESC LIMIT 500"
    );
    Ok(sqlx::query_as(sqlx::AssertSqlSafe(sql))
        .fetch_all(pool)
        .await?)
}

/// Waiting launches whose retry time has come, oldest first.
pub async fn due(pool: &SqlitePool) -> Result<Vec<(String, String)>, AppError> {
    let sql = format!(
        "SELECT uuid, target_node_id FROM mesh_launch_queue
         WHERE state = 'waiting' AND (next_attempt_at IS NULL OR next_attempt_at <= {NOW})
         ORDER BY id"
    );
    Ok(sqlx::query_as(sqlx::AssertSqlSafe(sql))
        .fetch_all(pool)
        .await?)
}

/// Take a waiting launch for delivery; `false` when it is not waiting.
pub async fn claim(pool: &SqlitePool, uuid: &str) -> Result<bool, AppError> {
    let sql = format!(
        "UPDATE mesh_launch_queue SET state = 'delivering', attempts = attempts + 1,
            updated_at = {NOW} WHERE uuid = ? AND state = 'waiting'"
    );
    let rows = sqlx::query(sqlx::AssertSqlSafe(sql))
        .bind(uuid)
        .execute(pool)
        .await?
        .rows_affected();
    Ok(rows == 1)
}

/// The spawn request is about to leave: from now on it cannot be
/// cancelled. `false` when the launch was cancelled meanwhile.
pub async fn mark_sent(pool: &SqlitePool, uuid: &str) -> Result<bool, AppError> {
    let sql = format!(
        "UPDATE mesh_launch_queue SET sent_at = COALESCE(sent_at, {NOW}), updated_at = {NOW}
         WHERE uuid = ? AND state = 'delivering'"
    );
    let rows = sqlx::query(sqlx::AssertSqlSafe(sql))
        .bind(uuid)
        .execute(pool)
        .await?
        .rows_affected();
    Ok(rows == 1)
}

/// Delivered; `warning` when its first prompt did not start there.
pub async fn delivered(
    pool: &SqlitePool,
    uuid: &str,
    session_uuid: &str,
    conversation_uuid: Option<&str>,
    warning: Option<&LaunchError>,
) -> Result<bool, AppError> {
    let sql = format!(
        "UPDATE mesh_launch_queue SET state = 'delivered', delivered_session_uuid = ?,
            delivered_conversation_uuid = ?, next_attempt_at = NULL, last_error_code = ?,
            last_error = ?, last_error_details = NULL, updated_at = {NOW}
         WHERE uuid = ? AND state = 'delivering'"
    );
    let rows = sqlx::query(sqlx::AssertSqlSafe(sql))
        .bind(session_uuid)
        .bind(conversation_uuid)
        .bind(warning.map(|warning| &warning.code))
        .bind(warning.map(|warning| &warning.message))
        .bind(uuid)
        .execute(pool)
        .await?
        .rows_affected();
    Ok(rows == 1)
}

/// The attempt failed: `Some(retry_at)` puts it back to waiting until then,
/// `None` fails it for good.
pub async fn attempt_failed(
    pool: &SqlitePool,
    uuid: &str,
    error: &LaunchError,
    retry_at: Option<&str>,
) -> Result<bool, AppError> {
    let state = if retry_at.is_some() {
        LaunchState::Waiting
    } else {
        LaunchState::Failed
    };
    let details = error.details.as_ref().map(to_json).transpose()?;
    let sql = format!(
        "UPDATE mesh_launch_queue SET state = ?, next_attempt_at = ?, last_error_code = ?,
            last_error = ?, last_error_details = ?, updated_at = {NOW}
         WHERE uuid = ? AND state = 'delivering'"
    );
    let rows = sqlx::query(sqlx::AssertSqlSafe(sql))
        .bind(state)
        .bind(retry_at)
        .bind(&error.code)
        .bind(&error.message)
        .bind(details)
        .bind(uuid)
        .execute(pool)
        .await?
        .rows_affected();
    Ok(rows == 1)
}

/// Cancel a launch not yet sent, or dismiss one that failed (what its
/// machine may have kept of it stays there). `false` when it may be reaching
/// its machine, or settled.
pub async fn cancel(pool: &SqlitePool, uuid: &str) -> Result<bool, AppError> {
    let sql = format!(
        "UPDATE mesh_launch_queue SET state = 'cancelled', next_attempt_at = NULL,
            updated_at = {NOW}
         WHERE uuid = ?
           AND (state = 'failed' OR (sent_at IS NULL AND state IN ('waiting', 'delivering')))"
    );
    let rows = sqlx::query(sqlx::AssertSqlSafe(sql))
        .bind(uuid)
        .execute(pool)
        .await?
        .rows_affected();
    Ok(rows == 1)
}

/// Put a failed launch back in line, to be tried at once.
pub async fn retry(pool: &SqlitePool, uuid: &str) -> Result<bool, AppError> {
    let sql = format!(
        "UPDATE mesh_launch_queue SET state = 'waiting', next_attempt_at = NULL,
            updated_at = {NOW} WHERE uuid = ? AND state = 'failed'"
    );
    let rows = sqlx::query(sqlx::AssertSqlSafe(sql))
        .bind(uuid)
        .execute(pool)
        .await?
        .rows_affected();
    Ok(rows == 1)
}

/// A machine came back: its waiting launches are tried now, not at their
/// backoff time.
pub async fn clear_backoff(pool: &SqlitePool, node_ids: &[String]) -> Result<(), AppError> {
    if node_ids.is_empty() {
        return Ok(());
    }
    sqlx::query(
        "UPDATE mesh_launch_queue SET next_attempt_at = NULL
         WHERE state = 'waiting' AND next_attempt_at IS NOT NULL
           AND target_node_id IN (SELECT value FROM json_each(?))",
    )
    .bind(to_json(&node_ids)?)
    .execute(pool)
    .await?;
    Ok(())
}

/// Forget launches settled for good more than a week ago. A failed one
/// stays until it is retried or dismissed.
pub async fn purge_settled(pool: &SqlitePool) -> Result<u64, AppError> {
    Ok(sqlx::query(
        "DELETE FROM mesh_launch_queue
         WHERE state IN ('delivered', 'cancelled', 'skipped')
           AND updated_at < strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '-7 days')",
    )
    .execute(pool)
    .await?
    .rows_affected())
}

/// Launches a stopped service left mid-delivery wait again (their key keeps
/// a sent one from being created twice).
pub async fn requeue_interrupted(pool: &SqlitePool) -> Result<Vec<String>, AppError> {
    let sql = format!(
        "UPDATE mesh_launch_queue SET state = 'waiting', next_attempt_at = NULL,
            updated_at = {NOW} WHERE state = 'delivering' RETURNING uuid"
    );
    Ok(sqlx::query_scalar(sqlx::AssertSqlSafe(sql))
        .fetch_all(pool)
        .await?)
}

/// Cancel the schedule's launches not yet sent, and dismiss its failed ones.
pub async fn cancel_for_schedule(
    pool: &SqlitePool,
    schedule_id: i64,
) -> Result<Vec<String>, AppError> {
    let sql = format!(
        "UPDATE mesh_launch_queue SET state = 'cancelled', next_attempt_at = NULL,
            updated_at = {NOW}
         WHERE schedule_id = ?
           AND (state = 'failed' OR (sent_at IS NULL AND state IN ('waiting', 'delivering')))
         RETURNING uuid"
    );
    Ok(sqlx::query_scalar(sqlx::AssertSqlSafe(sql))
        .bind(schedule_id)
        .fetch_all(pool)
        .await?)
}

/// Fail every launch waiting for `node_id`: it was unpaired.
pub async fn fail_for_unpaired(pool: &SqlitePool, node_id: &str) -> Result<Vec<String>, AppError> {
    let sql = format!(
        "UPDATE mesh_launch_queue SET state = 'failed', next_attempt_at = NULL,
            last_error_code = 'MESH_NODE_UNPAIRED',
            last_error = 'This machine was unpaired: the launch can no longer reach it',
            last_error_details = NULL, updated_at = {NOW}
         WHERE target_node_id = ? AND state IN ('waiting', 'failed')
         RETURNING uuid"
    );
    Ok(sqlx::query_scalar(sqlx::AssertSqlSafe(sql))
        .bind(node_id)
        .fetch_all(pool)
        .await?)
}
