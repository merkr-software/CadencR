//! A delivery's writes. A delivery holds its launch under a lease
//! (`lease_token`, until `lease_until`): every write it makes names the
//! token, so once its lease expired and the launch went back to waiting
//! (`reclaim_expired`), a slow delivery can no longer move it.

use sqlx::SqlitePool;

use super::super::model::{LaunchError, LaunchState};
use super::sql::{fail_if, to_json, unpaired, wait_unless_unpaired, NOW};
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
/// (nothing more will come of that request), so a retry starts unsent. A
/// launch whose machine was unpaired meanwhile fails instead of waiting
/// again (`wait_unless_unpaired`), keeping whether it was sent.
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
    // Only one put back to waiting (`?2`, its retry time) can wait for good.
    let failure = fail_if(
        &format!("(?2 IS NOT NULL AND {})", unpaired()),
        ["?1", "?2", "?3", "?4", "?5"],
    );
    let sql = format!(
        "UPDATE mesh_launch_queue SET {failure}, updated_at = {NOW},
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
/// record its own outcome. Its error stays the last attempt's (unless its
/// machine was unpaired meanwhile: `wait_unless_unpaired`).
pub async fn release_lease(
    pool: &SqlitePool,
    uuid: &str,
    lease: &Lease,
    retry_at: &str,
) -> Result<bool, AppError> {
    let sql = format!(
        "UPDATE mesh_launch_queue SET {},
            lease_token = NULL, lease_until = NULL, updated_at = {NOW}
         WHERE uuid = ? AND state = 'delivering' AND lease_token = ?",
        wait_unless_unpaired("?")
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
/// a sent one from being created twice), or fail if their machine was
/// unpaired.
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
        "UPDATE mesh_launch_queue SET {},
            lease_token = NULL, lease_until = NULL, updated_at = {NOW}
         WHERE state = 'delivering' AND {condition} RETURNING uuid",
        wait_unless_unpaired("NULL")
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

#[cfg(test)]
mod tests {
    use axum::extract::{Path, State};

    use super::super::super::test_support::{launch, mesh, queued, OFFLINE};
    use super::super::super::{on_node_unpaired, on_unpairing_stored, routes};
    use super::super::{get, retry};
    use super::*;
    use crate::domain::mesh::revoke::revoke_everywhere;
    use crate::domain::mesh::state::MeshState;
    use crate::domain::mesh::wire::RevocationKind;

    fn transient() -> LaunchError {
        LaunchError {
            code: "MESH_PEER_UNREACHABLE".into(),
            message: "no answer".into(),
            details: None,
        }
    }

    fn later() -> Retry {
        Retry {
            at: "2999-01-01T00:00:00Z".into(),
            counted: true,
        }
    }

    async fn row(state: &MeshState, uuid: &str) -> (LaunchState, Option<String>) {
        let row = get(&state.read_pool, uuid).await.unwrap().unwrap();
        (row.state, row.last_error_code)
    }

    /// A launch queued for `laptop`, taken for delivery and sent.
    async fn sent(state: &MeshState, project: i64) -> (String, Lease) {
        let item = launch(OFFLINE, project);
        queued(state, &item).await;
        let lease = claim(&state.write_pool, &item.uuid).await.unwrap().unwrap();
        assert!(mark_sent(&state.write_pool, &item.uuid, &lease)
            .await
            .unwrap());
        (item.uuid, lease)
    }

    /// A delivery under way when its machine is unpaired used to go back to
    /// waiting on a transient failure, for a machine it can never reach: it
    /// fails, as one that may exist there.
    #[tokio::test]
    async fn a_delivery_ending_after_its_machine_is_unpaired_fails_as_maybe_sent() {
        let (state, project) = mesh().await;
        let (uuid, lease) = sent(&state, project).await;
        revoke_everywhere(&state, RevocationKind::Node, OFFLINE)
            .await
            .unwrap();
        assert_eq!(row(&state, &uuid).await.0, LaunchState::Delivering);

        let error = transient();
        assert!(
            attempt_failed(&state.write_pool, &uuid, &lease, &error, Some(&later()))
                .await
                .unwrap()
        );

        let failed = (LaunchState::Failed, Some("MESH_NODE_UNPAIRED_SENT".into()));
        assert_eq!(row(&state, &uuid).await, failed);
        assert!(requeue_interrupted(&state.write_pool)
            .await
            .unwrap()
            .is_empty());
    }

    /// Put back to waiting between the unpairing and its revocation being
    /// stored: failed once it is.
    #[tokio::test]
    async fn a_launch_back_to_waiting_while_unpairing_fails_once_it_is_stored() {
        let (state, project) = mesh().await;
        let (uuid, lease) = sent(&state, project).await;
        on_node_unpaired(&state, OFFLINE).await.unwrap();
        let error = transient();
        attempt_failed(&state.write_pool, &uuid, &lease, &error, Some(&later()))
            .await
            .unwrap();
        assert_eq!(row(&state, &uuid).await.0, LaunchState::Waiting);

        on_unpairing_stored(&state, OFFLINE).await.unwrap();

        let failed = (LaunchState::Failed, Some("MESH_NODE_UNPAIRED_SENT".into()));
        assert_eq!(row(&state, &uuid).await, failed);
    }

    /// A stopped service's delivery for a machine unpaired since fails
    /// instead of waiting again.
    #[tokio::test]
    async fn an_interrupted_delivery_for_an_unpaired_machine_fails() {
        let (state, project) = mesh().await;
        let item = launch(OFFLINE, project);
        queued(&state, &item).await;
        claim(&state.write_pool, &item.uuid).await.unwrap().unwrap();
        revoke_everywhere(&state, RevocationKind::Node, OFFLINE)
            .await
            .unwrap();

        requeue_interrupted(&state.write_pool).await.unwrap();

        let failed = (LaunchState::Failed, Some("MESH_NODE_UNPAIRED".into()));
        assert_eq!(row(&state, &item.uuid).await, failed);
    }

    /// Retrying a launch whose machine was unpaired would leave it waiting
    /// for good: refused, it stays failed.
    #[tokio::test]
    async fn a_launch_for_an_unpaired_machine_cannot_be_retried() {
        let (state, project) = mesh().await;
        let item = launch(OFFLINE, project);
        queued(&state, &item).await;
        revoke_everywhere(&state, RevocationKind::Node, OFFLINE)
            .await
            .unwrap();
        let failed = (LaunchState::Failed, Some("MESH_NODE_UNPAIRED".into()));
        assert_eq!(row(&state, &item.uuid).await, failed);

        assert!(!retry(&state.write_pool, &item.uuid).await.unwrap());
        let refused = routes::retry_launch(State(state.state.clone()), Path(item.uuid.clone()))
            .await
            .unwrap_err();
        assert_eq!(refused.code(), "MESH_NODE_UNPAIRED");
        assert_eq!(row(&state, &item.uuid).await, failed);
    }

    /// Failed as unpaired, retried once paired again, then unpaired again
    /// before any attempt: it fails again instead of waiting for good.
    #[tokio::test]
    async fn a_launch_retried_after_pairing_again_fails_when_unpaired_again() {
        let (state, project) = mesh().await;
        let item = launch(OFFLINE, project);
        queued(&state, &item).await;
        revoke_everywhere(&state, RevocationKind::Node, OFFLINE)
            .await
            .unwrap();
        crate::domain::mesh::revocations::lift_node(&state.write_pool, OFFLINE, "me")
            .await
            .unwrap();
        let retried = routes::retry_launch(State(state.state.clone()), Path(item.uuid.clone()))
            .await
            .unwrap();
        assert_eq!(retried.state, LaunchState::Waiting);

        revoke_everywhere(&state, RevocationKind::Node, OFFLINE)
            .await
            .unwrap();

        let failed = (LaunchState::Failed, Some("MESH_NODE_UNPAIRED".into()));
        assert_eq!(row(&state, &item.uuid).await, failed);
    }
}
