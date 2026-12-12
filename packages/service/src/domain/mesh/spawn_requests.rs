//! Spawns another machine asked for under an idempotency key (a queued
//! launch's uuid), so a retried delivery never creates a second
//! conversation: the first call claims the key, its answer is stored, and a
//! later call with the key gets that answer back.

use axum::http::StatusCode;
use sqlx::SqlitePool;

use super::session_wire::PeerSpawnResponse;
use crate::error::AppError;

/// A claim left without an answer this long (the service stopped mid-spawn)
/// is taken over by the next call, unless its conversation already exists.
const STALE_CLAIM_MINUTES: i64 = 15;

/// What a call under `key` does.
#[derive(Debug)]
pub enum Claim {
    /// The first call: create the conversation, then [`answer`].
    Claimed,
    /// An earlier call created it: answer the same.
    Answered(Box<PeerSpawnResponse>),
    /// An earlier call created it but failed to complete it ([`fail`]).
    Failed(String),
}

/// Owner, conversation, answer, failure, and whether the claim is stale.
type StoredClaim = (String, Option<i64>, Option<String>, Option<String>, bool);

pub async fn claim(pool: &SqlitePool, key: &str, from_node: &str) -> Result<Claim, AppError> {
    let mut tx = pool.begin().await?;
    let inserted = sqlx::query(
        "INSERT INTO mesh_spawn_requests (idempotency_key, from_node_id) VALUES (?, ?)
         ON CONFLICT (idempotency_key) DO NOTHING",
    )
    .bind(key)
    .bind(from_node)
    .execute(&mut *tx)
    .await?
    .rows_affected();
    if inserted == 1 {
        tx.commit().await?;
        return Ok(Claim::Claimed);
    }
    let (owner, feature_id, response, failure, stale): StoredClaim = sqlx::query_as(
        "SELECT from_node_id, feature_id, response, failure,
                created_at < strftime('%Y-%m-%dT%H:%M:%SZ', 'now', ?)
         FROM mesh_spawn_requests WHERE idempotency_key = ?",
    )
    .bind(format!("-{STALE_CLAIM_MINUTES} minutes"))
    .bind(key)
    .fetch_one(&mut *tx)
    .await?;
    if owner != from_node {
        return Err(AppError::coded(
            StatusCode::CONFLICT,
            "MESH_SPAWN_KEY_TAKEN",
            "another machine already used this idempotency key",
        ));
    }
    if let Some(failure) = failure {
        tx.commit().await?;
        return Ok(Claim::Failed(failure));
    }
    if let Some(response) = response {
        tx.commit().await?;
        let response = serde_json::from_str(&response).map_err(|error| {
            AppError::internal(format!("stored spawn answer is unreadable: {error}"))
        })?;
        return Ok(Claim::Answered(Box::new(response)));
    }
    if !stale {
        return Err(AppError::coded(
            StatusCode::CONFLICT,
            "MESH_SPAWN_IN_PROGRESS",
            "this launch is being created here already: retry shortly",
        ));
    }
    if let Some(feature_id) = feature_id {
        // The service stopped after creating it: it is not created again.
        let failure = format!("the service stopped before conversation {feature_id} was ready");
        sqlx::query("UPDATE mesh_spawn_requests SET failure = ? WHERE idempotency_key = ?")
            .bind(&failure)
            .bind(key)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        return Ok(Claim::Failed(failure));
    }
    sqlx::query(
        "UPDATE mesh_spawn_requests SET created_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
         WHERE idempotency_key = ?",
    )
    .bind(key)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Claim::Claimed)
}

/// The conversation's row exists: from now on `key` never creates another.
pub async fn created(pool: &SqlitePool, key: &str, feature_id: i64) -> Result<(), AppError> {
    sqlx::query("UPDATE mesh_spawn_requests SET feature_id = ? WHERE idempotency_key = ?")
        .bind(feature_id)
        .bind(key)
        .execute(pool)
        .await?;
    Ok(())
}

/// Keep the answer for later calls under `key`.
pub async fn answer(
    pool: &SqlitePool,
    key: &str,
    response: &PeerSpawnResponse,
) -> Result<(), AppError> {
    let response =
        serde_json::to_string(response).map_err(|error| AppError::internal(error.to_string()))?;
    sqlx::query("UPDATE mesh_spawn_requests SET response = ? WHERE idempotency_key = ?")
        .bind(response)
        .bind(key)
        .execute(pool)
        .await?;
    Ok(())
}

/// The spawn failed after creating its conversation: later calls under
/// `key` get this failure instead of creating another one.
pub async fn fail(pool: &SqlitePool, key: &str, message: &str) -> Result<(), AppError> {
    sqlx::query("UPDATE mesh_spawn_requests SET failure = ? WHERE idempotency_key = ?")
        .bind(message)
        .bind(key)
        .execute(pool)
        .await?;
    Ok(())
}

/// The spawn failed before creating anything kept: a retry starts over.
pub async fn release(pool: &SqlitePool, key: &str) -> Result<(), AppError> {
    sqlx::query(
        "DELETE FROM mesh_spawn_requests
         WHERE idempotency_key = ? AND feature_id IS NULL
           AND response IS NULL AND failure IS NULL",
    )
    .bind(key)
    .execute(pool)
    .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shared::test_query_plan::migrated_pool as test_pool;

    fn response() -> PeerSpawnResponse {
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
            dispatch_pending: false,
        }
    }

    #[tokio::test]
    async fn a_second_call_gets_the_first_answer() {
        let pool = test_pool().await;
        assert!(matches!(
            claim(&pool, "k", "a").await.unwrap(),
            Claim::Claimed
        ));
        // Still being created: the caller retries later.
        assert_eq!(
            claim(&pool, "k", "a").await.unwrap_err().code(),
            "MESH_SPAWN_IN_PROGRESS"
        );
        answer(&pool, "k", &response()).await.unwrap();
        let Claim::Answered(again) = claim(&pool, "k", "a").await.unwrap() else {
            panic!("expected the stored answer");
        };
        assert_eq!(again.session_uuid, "s");
        // Another machine cannot read it.
        assert_eq!(
            claim(&pool, "k", "b").await.unwrap_err().code(),
            "MESH_SPAWN_KEY_TAKEN"
        );
    }

    #[tokio::test]
    async fn a_failed_or_abandoned_claim_lets_a_retry_start_over() {
        let pool = test_pool().await;
        claim(&pool, "k", "a").await.unwrap();
        release(&pool, "k").await.unwrap();
        assert!(matches!(
            claim(&pool, "k", "a").await.unwrap(),
            Claim::Claimed
        ));
        sqlx::query("UPDATE mesh_spawn_requests SET created_at = '2000-01-01T00:00:00Z'")
            .execute(&pool)
            .await
            .unwrap();
        assert!(matches!(
            claim(&pool, "k", "a").await.unwrap(),
            Claim::Claimed
        ));
    }

    #[tokio::test]
    async fn a_conversation_left_incomplete_is_never_created_again() {
        let pool = test_pool().await;
        claim(&pool, "k", "a").await.unwrap();
        fail(&pool, "k", "the agent could not start").await.unwrap();
        // Neither a release nor an old claim reopens it.
        release(&pool, "k").await.unwrap();
        sqlx::query("UPDATE mesh_spawn_requests SET created_at = '2000-01-01T00:00:00Z'")
            .execute(&pool)
            .await
            .unwrap();
        let Claim::Failed(why) = claim(&pool, "k", "a").await.unwrap() else {
            panic!("expected the stored failure");
        };
        assert_eq!(why, "the agent could not start");
    }

    #[tokio::test]
    async fn a_conversation_interrupted_by_a_stop_is_never_created_again() {
        let pool = test_pool().await;
        claim(&pool, "k", "a").await.unwrap();
        created(&pool, "k", 12).await.unwrap();
        release(&pool, "k").await.unwrap();
        // Still being completed: the caller waits.
        assert_eq!(
            claim(&pool, "k", "a").await.unwrap_err().code(),
            "MESH_SPAWN_IN_PROGRESS"
        );
        // The service stopped before answering: the old claim is not reopened.
        sqlx::query("UPDATE mesh_spawn_requests SET created_at = '2000-01-01T00:00:00Z'")
            .execute(&pool)
            .await
            .unwrap();
        let Claim::Failed(why) = claim(&pool, "k", "a").await.unwrap() else {
            panic!("expected a failure");
        };
        assert!(why.contains("conversation 12"), "{why}");
        assert!(matches!(
            claim(&pool, "k", "a").await.unwrap(),
            Claim::Failed(_)
        ));
    }
}
