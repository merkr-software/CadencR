//! A delivery's writes. A delivery holds its launch under a lease
//! (`lease_token`, until `lease_until`): every write it makes names the
//! token, so once its lease expired and the launch went back to waiting
//! (`reclaim_expired`), a slow delivery can no longer move it.

use sqlx::SqlitePool;

use super::super::model::{LaunchError, LaunchState};
use super::sql::{to_json, NOW};
use crate::error::AppError;
use crate::shared::cross_machine_id::new_uuid;

/// How long a delivery may hold its launch: the key's lookup (30 s), finding
/// or cloning the project there (15 min in all, restarts included), then the
/// spawn (2 min).
const LEASE_MINUTES: i64 = 20;

/// A delivery's hold on its launch.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Lease {
    pub token: String,
}

/// Take a waiting launch for delivery; `None` when it is not waiting.
pub async fn claim(pool: &SqlitePool, uuid: &str) -> Result<Option<Lease>, AppError> {
    let lease = Lease { token: new_uuid() };
    let sql = format!(
        "UPDATE mesh_launch_queue SET state = 'delivering', attempts = attempts + 1,
            lease_token = ?, updated_at = {NOW},
            lease_until = strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '+{LEASE_MINUTES} minutes')
         WHERE uuid = ? AND state = 'waiting'"
    );
    let rows = sqlx::query(sqlx::AssertSqlSafe(sql))
        .bind(&lease.token)
        .bind(uuid)
        .execute(pool)
        .await?
        .rows_affected();
    Ok((rows == 1).then_some(lease))
}

/// The spawn request is about to leave: from now on it cannot be
/// cancelled. `false` when the launch was cancelled meanwhile, or its lease
/// was lost.
pub async fn mark_sent(pool: &SqlitePool, uuid: &str, lease: &Lease) -> Result<bool, AppError> {
    let sql = format!(
        "UPDATE mesh_launch_queue SET sent_at = COALESCE(sent_at, {NOW}), updated_at = {NOW}
         WHERE uuid = ? AND state = 'delivering' AND lease_token = ?"
    );
    let rows = sqlx::query(sqlx::AssertSqlSafe(sql))
        .bind(uuid)
        .bind(&lease.token)
        .execute(pool)
        .await?
        .rows_affected();
    Ok(rows == 1)
}

/// What a delivery learnt of the conversation it created there.
pub struct DeliveredTo<'a> {
    pub session_uuid: &'a str,
    pub conversation_uuid: Option<&'a str>,
    /// Its first prompt did not start there.
    pub warning: Option<&'a LaunchError>,
    /// Its first prompt was still starting: its outcome is asked for later.
    pub outcome_pending: bool,
}

/// Delivered. `false` when the lease was lost (the launch is another
/// delivery's now, or was cancelled).
pub async fn delivered(
    pool: &SqlitePool,
    uuid: &str,
    lease: &Lease,
    to: &DeliveredTo<'_>,
) -> Result<bool, AppError> {
    let sql = format!(
        "UPDATE mesh_launch_queue SET state = 'delivered', delivered_session_uuid = ?,
            delivered_conversation_uuid = ?, last_error_code = ?, last_error = ?,
            last_error_details = NULL, lease_token = NULL, lease_until = NULL,
            outcome_pending_since = CASE WHEN ? THEN {NOW} END,
            next_attempt_at = CASE WHEN ? THEN {NOW} END, updated_at = {NOW}
         WHERE uuid = ? AND state = 'delivering' AND lease_token = ?"
    );
    let rows = sqlx::query(sqlx::AssertSqlSafe(sql))
        .bind(to.session_uuid)
        .bind(to.conversation_uuid)
        .bind(to.warning.map(|warning| &warning.code))
        .bind(to.warning.map(|warning| &warning.message))
        .bind(to.outcome_pending)
        .bind(to.outcome_pending)
        .bind(uuid)
        .bind(&lease.token)
        .execute(pool)
        .await?
        .rows_affected();
    Ok(rows == 1)
}

/// When a launch whose attempt failed is tried again.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Retry {
    /// RFC 3339.
    pub at: String,
    /// The attempt counts in `attempts` (and the backoff after it). A
    /// machine still syncing after its restart never took the launch up.
    pub counted: bool,
}

/// The attempt failed: `Some(retry)` puts it back to waiting until then,
/// `None` fails it for good. A final failure is the machine's own answer
/// (nothing more will come of that request), so a retry starts unsent.
pub async fn attempt_failed(
    pool: &SqlitePool,
    uuid: &str,
    lease: &Lease,
    error: &LaunchError,
    retry: Option<&Retry>,
) -> Result<bool, AppError> {
    let state = if retry.is_some() {
        LaunchState::Waiting
    } else {
        LaunchState::Failed
    };
    let uncounted = retry.is_some_and(|retry| !retry.counted);
    let details = error.details.as_ref().map(to_json).transpose()?;
    let sql = format!(
        "UPDATE mesh_launch_queue SET state = ?1, next_attempt_at = ?2, last_error_code = ?3,
            last_error = ?4, last_error_details = ?5, updated_at = {NOW},
            lease_token = NULL, lease_until = NULL,
            attempts = attempts - CASE WHEN ?8 THEN 1 ELSE 0 END,
            sent_at = CASE WHEN ?2 IS NULL THEN NULL ELSE sent_at END
         WHERE uuid = ?6 AND state = 'delivering' AND lease_token = ?7"
    );
    let rows = sqlx::query(sqlx::AssertSqlSafe(sql))
        .bind(state)
        .bind(retry.map(|retry| &retry.at))
        .bind(&error.code)
        .bind(&error.message)
        .bind(details)
        .bind(uuid)
        .bind(&lease.token)
        .bind(uncounted)
        .execute(pool)
        .await?
        .rows_affected();
    Ok(rows == 1)
}

/// Hand the launch back to waiting until `retry_at`: the delivery could not
/// record its own outcome. Its error stays the last attempt's.
pub async fn release_lease(
    pool: &SqlitePool,
    uuid: &str,
    lease: &Lease,
    retry_at: &str,
) -> Result<bool, AppError> {
    let sql = format!(
        "UPDATE mesh_launch_queue SET state = 'waiting', next_attempt_at = ?,
            lease_token = NULL, lease_until = NULL, updated_at = {NOW}
         WHERE uuid = ? AND state = 'delivering' AND lease_token = ?"
    );
    let rows = sqlx::query(sqlx::AssertSqlSafe(sql))
        .bind(retry_at)
        .bind(uuid)
        .bind(&lease.token)
        .execute(pool)
        .await?
        .rows_affected();
    Ok(rows == 1)
}

/// Launches a stopped service left mid-delivery wait again (their key keeps
/// a sent one from being created twice).
pub async fn requeue_interrupted(pool: &SqlitePool) -> Result<Vec<String>, AppError> {
    requeue(pool, "TRUE").await
}

/// Launches whose delivery outlived its lease wait again.
pub async fn reclaim_expired(pool: &SqlitePool) -> Result<Vec<String>, AppError> {
    requeue(
        pool,
        &format!("(lease_until IS NULL OR lease_until <= {NOW})"),
    )
    .await
}

async fn requeue(pool: &SqlitePool, condition: &str) -> Result<Vec<String>, AppError> {
    let sql = format!(
        "UPDATE mesh_launch_queue SET state = 'waiting', next_attempt_at = NULL,
            lease_token = NULL, lease_until = NULL, updated_at = {NOW}
         WHERE state = 'delivering' AND {condition} RETURNING uuid"
    );
    Ok(sqlx::query_scalar(sqlx::AssertSqlSafe(sql))
        .fetch_all(pool)
        .await?)
}

/// Delivered launches whose first prompt's outcome is due to be asked for:
/// `(uuid, target, pending since)`.
pub async fn outcome_pending(pool: &SqlitePool) -> Result<Vec<(String, String, String)>, AppError> {
    let sql = format!(
        "SELECT uuid, target_node_id, outcome_pending_since FROM mesh_launch_queue
         WHERE state = 'delivered' AND outcome_pending_since IS NOT NULL
           AND (next_attempt_at IS NULL OR next_attempt_at <= {NOW})
         ORDER BY id"
    );
    Ok(sqlx::query_as(sqlx::AssertSqlSafe(sql))
        .fetch_all(pool)
        .await?)
}

/// What became of a delivered launch's first prompt: `Ok(warning)` once
/// known (`None`: it started), `Err(retry_at)` to ask again then. `false`
/// when nothing was pending.
pub async fn outcome_known(
    pool: &SqlitePool,
    uuid: &str,
    known: Result<Option<&LaunchError>, &str>,
) -> Result<bool, AppError> {
    let (pending, retry_at, warning) = match known {
        Ok(warning) => (false, None, warning),
        Err(retry_at) => (true, Some(retry_at), None),
    };
    let sql = format!(
        "UPDATE mesh_launch_queue SET next_attempt_at = ?1,
            outcome_pending_since = CASE WHEN ?2 THEN outcome_pending_since END,
            last_error_code = CASE WHEN ?2 THEN last_error_code ELSE ?3 END,
            last_error = CASE WHEN ?2 THEN last_error ELSE ?4 END, updated_at = {NOW}
         WHERE uuid = ?5 AND state = 'delivered' AND outcome_pending_since IS NOT NULL"
    );
    let rows = sqlx::query(sqlx::AssertSqlSafe(sql))
        .bind(retry_at)
        .bind(pending)
        .bind(warning.map(|warning| &warning.code))
        .bind(warning.map(|warning| &warning.message))
        .bind(uuid)
        .execute(pool)
        .await?
        .rows_affected();
    Ok(rows == 1)
}
