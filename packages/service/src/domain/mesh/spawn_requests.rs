//! Spawns another machine asked for under an idempotency key (a queued
//! launch's uuid), so a retried delivery never creates a second
//! conversation: the first call claims the key, its conversation is recorded
//! against the key in the transaction that creates it, its answer is stored,
//! and a later call with the key gets that answer back.
//!
//! A claim carries a token: every later write under the key names it, so a
//! claim taken over never has its writes land. A claim is taken over only
//! when no call of this process holds the key ([`live`]): its service
//! stopped.

pub mod live;

use axum::http::StatusCode;
use sqlx::{SqliteConnection, SqlitePool};

use self::live::LiveKey;
use super::session_wire::PeerSpawnResponse;
use crate::error::AppError;
use crate::shared::cross_machine_id::new_uuid;

/// The first prompt's outcome when the service stopped while it started.
pub const PROMPT_INTERRUPTED: &str =
    "the service there stopped before the first prompt was confirmed";

/// The claim of the call that creates the key's conversation.
#[derive(Debug)]
pub struct Owned {
    pub key: String,
    pub token: String,
    /// Held until the work ends: the first prompt's delivery included.
    pub live: LiveKey,
}

/// What a call under `key` does.
#[derive(Debug)]
pub enum Claim {
    /// The first call: create the conversation, then [`answer`].
    Claimed(Owned),
    /// An earlier call created it: answer the same.
    Answered(Box<PeerSpawnResponse>),
    /// An earlier call created it but failed to complete it ([`fail`]).
    Failed(String),
}

/// What is known of `key` here, for a caller that only asks.
#[derive(Debug)]
pub enum Lookup {
    /// Never claimed here, or freed: a spawn may create it.
    Unknown,
    InProgress,
    Answered(Box<PeerSpawnResponse>),
    Failed(String),
}

#[derive(sqlx::FromRow)]
struct Stored {
    from_node_id: String,
    feature_id: Option<i64>,
    response: Option<String>,
    failure: Option<String>,
}

async fn stored(conn: &mut SqliteConnection, key: &str) -> Result<Option<Stored>, AppError> {
    Ok(sqlx::query_as(
        "SELECT from_node_id, feature_id, response, failure
         FROM mesh_spawn_requests WHERE idempotency_key = ?",
    )
    .bind(key)
    .fetch_optional(conn)
    .await?)
}

fn key_taken() -> AppError {
    AppError::coded(
        StatusCode::CONFLICT,
        "MESH_SPAWN_KEY_TAKEN",
        "another machine already used this idempotency key",
    )
}

pub fn in_progress() -> AppError {
    AppError::coded(
        StatusCode::CONFLICT,
        "MESH_SPAWN_IN_PROGRESS",
        "this launch is being created here already: retry shortly",
    )
}

fn parse(response: &str) -> Result<Box<PeerSpawnResponse>, AppError> {
    serde_json::from_str(response)
        .map(Box::new)
        .map_err(|error| AppError::internal(format!("stored spawn answer is unreadable: {error}")))
}

fn to_json(response: &PeerSpawnResponse) -> Result<String, AppError> {
    serde_json::to_string(response).map_err(|error| AppError::internal(error.to_string()))
}

/// What a settled key answers, or `None` while it has no outcome.
fn settled(row: &Stored) -> Result<Option<Lookup>, AppError> {
    if let Some(response) = &row.response {
        return Ok(Some(Lookup::Answered(parse(response)?)));
    }
    Ok(row.failure.clone().map(Lookup::Failed))
}

/// A key left without an outcome by a stopped service: with a conversation
/// already recorded, its failure (it is never created again); else `None`.
async fn abandoned(
    conn: &mut SqliteConnection,
    key: &str,
    feature_id: Option<i64>,
) -> Result<Option<String>, AppError> {
    let Some(feature_id) = feature_id else {
        return Ok(None);
    };
    let failure = format!("the service stopped before conversation {feature_id} was ready");
    sqlx::query(
        "UPDATE mesh_spawn_requests SET failure = ?
         WHERE idempotency_key = ? AND response IS NULL AND failure IS NULL",
    )
    .bind(&failure)
    .bind(key)
    .execute(conn)
    .await?;
    Ok(Some(failure))
}

pub async fn claim(pool: &SqlitePool, key: &str, from_node: &str) -> Result<Claim, AppError> {
    let Some(live) = live::hold(key) else {
        return held_here(pool, key, from_node).await;
    };
    let token = new_uuid();
    let mut tx = pool.begin().await?;
    let inserted = sqlx::query(
        "INSERT INTO mesh_spawn_requests (idempotency_key, from_node_id, claim_token)
         VALUES (?, ?, ?) ON CONFLICT (idempotency_key) DO NOTHING",
    )
    .bind(key)
    .bind(from_node)
    .bind(&token)
    .execute(&mut *tx)
    .await?
    .rows_affected();
    if inserted == 0 {
        if let Some(outcome) = take_over(&mut tx, key, from_node, &token).await? {
            tx.commit().await?;
            return Ok(outcome);
        }
    }
    tx.commit().await?;
    Ok(Claim::Claimed(Owned {
        key: key.to_string(),
        token,
        live,
    }))
}

/// What a settled key answers a claim, or `None` while it has no outcome.
fn settled_claim(row: &Stored) -> Result<Option<Claim>, AppError> {
    Ok(match settled(row)? {
        Some(Lookup::Answered(response)) => Some(Claim::Answered(response)),
        Some(Lookup::Failed(failure)) => Some(Claim::Failed(failure)),
        _ => None,
    })
}

/// A claim while another call of this process works on `key`.
async fn held_here(pool: &SqlitePool, key: &str, from_node: &str) -> Result<Claim, AppError> {
    let mut conn = pool.acquire().await?;
    match stored(&mut conn, key).await? {
        Some(row) if row.from_node_id != from_node => Err(key_taken()),
        Some(row) => settled_claim(&row)?.ok_or_else(in_progress),
        None => Err(in_progress()),
    }
}

/// Take over the claim on a key already stored: its outcome when it has
/// one, else `None` once it carries `token`. Every write is made in `tx`.
async fn take_over(
    tx: &mut SqliteConnection,
    key: &str,
    from_node: &str,
    token: &str,
) -> Result<Option<Claim>, AppError> {
    let row = stored(tx, key)
        .await?
        .ok_or_else(|| AppError::internal(format!("spawn key {key} vanished")))?;
    if row.from_node_id != from_node {
        return Err(key_taken());
    }
    if let Some(outcome) = settled_claim(&row)? {
        return Ok(Some(outcome));
    }
    if let Some(failure) = abandoned(tx, key, row.feature_id).await? {
        return Ok(Some(Claim::Failed(failure)));
    }
    sqlx::query(
        "UPDATE mesh_spawn_requests SET claim_token = ?,
            created_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
         WHERE idempotency_key = ?",
    )
    .bind(token)
    .bind(key)
    .execute(tx)
    .await?;
    Ok(None)
}

/// What `from_node` may learn of `key`; never claims it.
pub async fn lookup(pool: &SqlitePool, key: &str, from_node: &str) -> Result<Lookup, AppError> {
    let mut tx = pool.begin().await?;
    let Some(row) = stored(&mut tx, key).await? else {
        return Ok(Lookup::Unknown);
    };
    if row.from_node_id != from_node {
        return Err(key_taken());
    }
    match settled(&row)? {
        Some(Lookup::Answered(response)) if response.dispatch_pending && !live::is_live(key) => {
            // Answered while its first prompt was starting, then the service
            // stopped before it knew how that ended.
            let settled = PeerSpawnResponse {
                dispatch_pending: false,
                dispatch_error: Some(PROMPT_INTERRUPTED.into()),
                ..*response
            };
            sqlx::query("UPDATE mesh_spawn_requests SET response = ? WHERE idempotency_key = ?")
                .bind(to_json(&settled)?)
                .bind(key)
                .execute(&mut *tx)
                .await?;
            tx.commit().await?;
            return Ok(Lookup::Answered(Box::new(settled)));
        }
        Some(outcome) => return Ok(outcome),
        None => {}
    }
    if live::is_live(key) {
        return Ok(Lookup::InProgress);
    }
    let outcome = match abandoned(&mut tx, key, row.feature_id).await? {
        Some(failure) => Lookup::Failed(failure),
        None => Lookup::Unknown,
    };
    tx.commit().await?;
    Ok(outcome)
}

/// The key's outcome columns.
#[derive(Clone, Copy)]
enum Outcome {
    Response,
    Failure,
}

/// Write the key's outcome under the claim `owned`; a claim taken over is
/// an error.
async fn fenced(
    pool: &SqlitePool,
    owned: &Owned,
    column: Outcome,
    value: String,
) -> Result<(), AppError> {
    let column = match column {
        Outcome::Response => "response",
        Outcome::Failure => "failure",
    };
    let sql = format!(
        "UPDATE mesh_spawn_requests SET {column} = ?
         WHERE idempotency_key = ? AND claim_token = ?"
    );
    let rows = sqlx::query(sqlx::AssertSqlSafe(sql))
        .bind(value)
        .bind(&owned.key)
        .bind(&owned.token)
        .execute(pool)
        .await?
        .rows_affected();
    if rows == 0 {
        return Err(in_progress());
    }
    Ok(())
}

/// The conversation's row exists: from now on the key never creates
/// another. Written in the transaction that creates it.
pub async fn created_in(
    conn: &mut SqliteConnection,
    owned: &Owned,
    feature_id: i64,
) -> Result<(), AppError> {
    let rows = sqlx::query(
        "UPDATE mesh_spawn_requests SET feature_id = ?
         WHERE idempotency_key = ? AND claim_token = ?",
    )
    .bind(feature_id)
    .bind(&owned.key)
    .bind(&owned.token)
    .execute(&mut *conn)
    .await?
    .rows_affected();
    if rows == 0 {
        return Err(in_progress());
    }
    Ok(())
}

/// Keep the answer for later calls under the key (again once its first
/// prompt's outcome is known).
pub async fn answer(
    pool: &SqlitePool,
    owned: &Owned,
    response: &PeerSpawnResponse,
) -> Result<(), AppError> {
    fenced(pool, owned, Outcome::Response, to_json(response)?).await
}

/// The spawn failed after creating its conversation: later calls under the
/// key get this failure instead of creating another one.
pub async fn fail(pool: &SqlitePool, owned: &Owned, message: &str) -> Result<(), AppError> {
    fenced(pool, owned, Outcome::Failure, message.to_string()).await
}

/// The spawn failed before creating anything kept: a retry starts over.
pub async fn release(pool: &SqlitePool, owned: &Owned) -> Result<(), AppError> {
    sqlx::query(
        "DELETE FROM mesh_spawn_requests
         WHERE idempotency_key = ? AND claim_token = ? AND feature_id IS NULL
           AND response IS NULL AND failure IS NULL",
    )
    .bind(&owned.key)
    .bind(&owned.token)
    .execute(pool)
    .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shared::test_query_plan::migrated_pool as test_pool;

    fn response(pending: bool) -> PeerSpawnResponse {
        PeerSpawnResponse {
            feature_id: 7,
            feature_uuid: Some("f".into()),
            session_id: 9,
            session_uuid: "s".into(),
            project_id: 1,
            project_name: "app".into(),
            branch: None,
            worktree_path: None,
            dispatch_error: None,
            dispatch_pending: pending,
            reply_wait_id: None,
        }
    }

    fn claimed(claim: Claim) -> Owned {
        match claim {
            Claim::Claimed(owned) => owned,
            other => panic!("expected a claim, got {other:?}"),
        }
    }

    /// A claim whose token was taken over: what a slow owner still holds.
    fn stale(owned: &Owned) -> Owned {
        Owned {
            key: owned.key.clone(),
            token: owned.token.clone(),
            live: live::hold(&new_uuid()).unwrap(),
        }
    }

    #[tokio::test]
    async fn a_second_call_gets_the_first_answer() {
        let pool = test_pool().await;
        let key = new_uuid();
        let owned = claimed(claim(&pool, &key, "a").await.unwrap());
        // Still being created: the caller retries later.
        assert_eq!(
            claim(&pool, &key, "a").await.unwrap_err().code(),
            "MESH_SPAWN_IN_PROGRESS"
        );
        answer(&pool, &owned, &response(false)).await.unwrap();
        let Claim::Answered(again) = claim(&pool, &key, "a").await.unwrap() else {
            panic!("expected the stored answer while its work still runs");
        };
        assert_eq!(again.session_uuid, "s");
        drop(owned);
        assert!(matches!(
            claim(&pool, &key, "a").await.unwrap(),
            Claim::Answered(_)
        ));
        // Another machine cannot read it.
        assert_eq!(
            claim(&pool, &key, "b").await.unwrap_err().code(),
            "MESH_SPAWN_KEY_TAKEN"
        );
        assert_eq!(
            lookup(&pool, &key, "b").await.unwrap_err().code(),
            "MESH_SPAWN_KEY_TAKEN"
        );
    }

    /// S6: a claim its service left is taken over at once, and the writes
    /// of the claim it replaced no longer land.
    #[tokio::test]
    async fn a_claim_taken_over_never_writes_again() {
        let pool = test_pool().await;
        let key = new_uuid();
        let first = claimed(claim(&pool, &key, "a").await.unwrap());
        let old = stale(&first);
        drop(first);
        let second = claimed(claim(&pool, &key, "a").await.unwrap());
        assert_ne!(second.token, old.token);

        let mut conn = pool.acquire().await.unwrap();
        assert_eq!(
            created_in(&mut conn, &old, 12).await.unwrap_err().code(),
            "MESH_SPAWN_IN_PROGRESS"
        );
        drop(conn);
        assert!(answer(&pool, &old, &response(false)).await.is_err());
        assert!(fail(&pool, &old, "late").await.is_err());
        release(&pool, &old).await.unwrap();
        // The new claim is untouched by any of it.
        assert!(matches!(
            lookup(&pool, &key, "a").await.unwrap(),
            Lookup::InProgress
        ));
        answer(&pool, &second, &response(false)).await.unwrap();
        drop(second);
        assert!(matches!(
            claim(&pool, &key, "a").await.unwrap(),
            Claim::Answered(_)
        ));
    }

    #[tokio::test]
    async fn a_failed_or_abandoned_claim_lets_a_retry_start_over() {
        let pool = test_pool().await;
        let key = new_uuid();
        let owned = claimed(claim(&pool, &key, "a").await.unwrap());
        release(&pool, &owned).await.unwrap();
        drop(owned);
        assert!(matches!(
            lookup(&pool, &key, "a").await.unwrap(),
            Lookup::Unknown
        ));
        drop(claimed(claim(&pool, &key, "a").await.unwrap()));
        // Left without anything kept: nobody holds it, a retry takes it.
        assert!(matches!(
            lookup(&pool, &key, "a").await.unwrap(),
            Lookup::Unknown
        ));
        claimed(claim(&pool, &key, "a").await.unwrap());
    }

    #[tokio::test]
    async fn a_conversation_left_incomplete_is_never_created_again() {
        let pool = test_pool().await;
        let key = new_uuid();
        let owned = claimed(claim(&pool, &key, "a").await.unwrap());
        fail(&pool, &owned, "the agent could not start")
            .await
            .unwrap();
        // Neither a release nor a takeover reopens it.
        release(&pool, &owned).await.unwrap();
        drop(owned);
        let Claim::Failed(why) = claim(&pool, &key, "a").await.unwrap() else {
            panic!("expected the stored failure");
        };
        assert_eq!(why, "the agent could not start");
    }

    #[tokio::test]
    async fn a_conversation_interrupted_by_a_stop_is_never_created_again() {
        let pool = test_pool().await;
        let key = new_uuid();
        let owned = claimed(claim(&pool, &key, "a").await.unwrap());
        let mut tx = pool.begin().await.unwrap();
        created_in(&mut tx, &owned, 12).await.unwrap();
        tx.commit().await.unwrap();
        release(&pool, &owned).await.unwrap();
        // Still being completed: the caller waits.
        assert_eq!(
            claim(&pool, &key, "a").await.unwrap_err().code(),
            "MESH_SPAWN_IN_PROGRESS"
        );
        assert!(matches!(
            lookup(&pool, &key, "a").await.unwrap(),
            Lookup::InProgress
        ));
        // The service stopped before answering: the claim is not reopened.
        drop(owned);
        let Claim::Failed(why) = claim(&pool, &key, "a").await.unwrap() else {
            panic!("expected a failure");
        };
        assert!(why.contains("conversation 12"), "{why}");
        assert!(matches!(
            lookup(&pool, &key, "a").await.unwrap(),
            Lookup::Failed(_)
        ));
    }

    /// S21: an answer given while the first prompt was starting reads as
    /// such while it starts, and as interrupted once nobody runs it.
    #[tokio::test]
    async fn a_pending_first_prompt_reads_as_interrupted_once_its_work_is_gone() {
        let pool = test_pool().await;
        let key = new_uuid();
        let owned = claimed(claim(&pool, &key, "a").await.unwrap());
        answer(&pool, &owned, &response(true)).await.unwrap();
        let Lookup::Answered(pending) = lookup(&pool, &key, "a").await.unwrap() else {
            panic!("expected the answer");
        };
        assert!(pending.dispatch_pending);
        drop(owned);
        let Lookup::Answered(settled) = lookup(&pool, &key, "a").await.unwrap() else {
            panic!("expected the answer");
        };
        assert!(!settled.dispatch_pending);
        assert_eq!(settled.dispatch_error.as_deref(), Some(PROMPT_INTERRUPTED));
        let Claim::Answered(again) = claim(&pool, &key, "a").await.unwrap() else {
            panic!("expected the answer");
        };
        assert!(!again.dispatch_pending);
    }
}
