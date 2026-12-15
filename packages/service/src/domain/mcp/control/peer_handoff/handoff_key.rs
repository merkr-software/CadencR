//! A conversation handed to another machine is asked for under a key kept
//! here before the request leaves (`mesh_handoff_keys`): its answer can be
//! lost after the conversation was created there, and nothing would find it
//! again, so it would run there with no link nor follow here. When the
//! request fails, the key's lookup there tells what it made. When that
//! cannot be told now, the key stays: the same call repeated (same session,
//! machine and request, within [`KEY_LIFETIME`]) goes out under it again,
//! and the other machine answers what it made instead of making a second
//! one. The key goes once the link and the follow are made ([`settled`]),
//! or when the other machine tells nothing was made or it failed for good.

use axum::http::StatusCode;
use sqlx::SqlitePool;

use crate::domain::mesh::peer_api::{refused_with, PeerApi};
use crate::domain::mesh::session_wire::{PeerSpawnRequest, PeerSpawnResponse};
use crate::error::AppError;
use crate::shared::cross_machine_id::new_uuid;
use crate::shared::file_digest::sha256_hex;

/// How long a repeated call still resumes the request a key went out for: a
/// later identical call is a new handoff.
const KEY_LIFETIME: chrono::Duration = chrono::Duration::hours(1);

/// `created_at` of a key past [`KEY_LIFETIME`] sorts before this.
fn expired_before() -> String {
    (chrono::Utc::now() - KEY_LIFETIME)
        .format("%Y-%m-%dT%H:%M:%SZ")
        .to_string()
}

/// The machine a conversation is handed to.
pub(super) trait HandoffPeer {
    fn id(&self) -> &str;
    async fn spawn(&self, request: &PeerSpawnRequest) -> Result<PeerSpawnResponse, AppError>;
    async fn look_up(&self, key: &str) -> Result<PeerSpawnResponse, AppError>;
}

impl HandoffPeer for PeerApi<'_> {
    fn id(&self) -> &str {
        PeerApi::id(self)
    }

    async fn spawn(&self, request: &PeerSpawnRequest) -> Result<PeerSpawnResponse, AppError> {
        PeerApi::spawn(self, request).await
    }

    async fn look_up(&self, key: &str) -> Result<PeerSpawnResponse, AppError> {
        self.look_up_spawn(key).await
    }
}

/// Ask `peer` for the conversation `request` describes, for the session
/// `source_session_id`, under the key of this request: what it made and
/// that key, to drop once the link and the follow exist ([`settled`]).
pub(super) async fn hand_over(
    pool: &SqlitePool,
    peer: &impl HandoffPeer,
    source_session_id: i64,
    mut request: PeerSpawnRequest,
) -> Result<(PeerSpawnResponse, String), AppError> {
    let key = key_for(pool, source_session_id, peer.id(), &request).await?;
    request.idempotency_key = Some(key.clone());
    let sent = match peer.spawn(&request).await {
        Ok(answer) => return Ok((answer, key)),
        Err(error) => error,
    };
    match peer.look_up(&key).await {
        Ok(answer) => Ok((answer, key)),
        // Nothing was made there: the request's own error.
        Err(lookup) if refused_with(&lookup, "MESH_SPAWN_KEY_UNKNOWN") => {
            settled(pool, &key).await?;
            Err(sent)
        }
        // Made there, then failed for good: repeating it gives the same.
        Err(lookup) if refused_with(&lookup, "MESH_SPAWN_FAILED") => {
            settled(pool, &key).await?;
            Err(lookup)
        }
        Err(_) => Err(outcome_unknown(&sent)),
    }
}

/// The key's link and follow exist, or nothing was made under it.
pub(super) async fn settled(pool: &SqlitePool, key: &str) -> Result<(), AppError> {
    sqlx::query("DELETE FROM mesh_handoff_keys WHERE idempotency_key = ?")
        .bind(key)
        .execute(pool)
        .await?;
    Ok(())
}

/// The key a repeat of this request went out under within [`KEY_LIFETIME`],
/// else a new one, kept before the request leaves. `request` carries no key
/// yet: the digest is of everything else it sends.
async fn key_for(
    pool: &SqlitePool,
    source_session_id: i64,
    node_id: &str,
    request: &PeerSpawnRequest,
) -> Result<String, AppError> {
    let bytes = serde_json::to_vec(request).map_err(|e| AppError::internal(e.to_string()))?;
    // A key past its lifetime is replaced (always an update, so that
    // RETURNING answers whichever key stands).
    Ok(sqlx::query_scalar(
        "INSERT INTO mesh_handoff_keys
             (idempotency_key, source_session_id, target_node_id, request_digest)
         VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT (source_session_id, target_node_id, request_digest) DO UPDATE SET
             idempotency_key = CASE WHEN created_at < ?5
                 THEN excluded.idempotency_key ELSE idempotency_key END,
             created_at = CASE WHEN created_at < ?5
                 THEN excluded.created_at ELSE created_at END
         RETURNING idempotency_key",
    )
    .bind(new_uuid())
    .bind(source_session_id)
    .bind(node_id)
    .bind(sha256_hex(&bytes))
    .bind(expired_before())
    .fetch_one(pool)
    .await?)
}

fn outcome_unknown(sent: &AppError) -> AppError {
    AppError::coded(
        StatusCode::BAD_GATEWAY,
        "MESH_HANDOFF_OUTCOME_UNKNOWN",
        format!(
            "{sent}. The other machine may have started the session: repeat this same call \
             to find it there instead of starting a second one."
        ),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::mesh::launch_queue::test_support::{refused, FakePeer, Next};
    use crate::domain::mesh::session_wire::PeerBranch;

    impl HandoffPeer for FakePeer {
        fn id(&self) -> &str {
            "devbox"
        }

        async fn spawn(&self, request: &PeerSpawnRequest) -> Result<PeerSpawnResponse, AppError> {
            self.spawn_request(request)
        }

        async fn look_up(&self, key: &str) -> Result<PeerSpawnResponse, AppError> {
            FakePeer::look_up(self, key)
        }
    }

    fn unreachable() -> AppError {
        AppError::coded(
            StatusCode::GATEWAY_TIMEOUT,
            "MESH_PEER_OUTCOME_UNKNOWN",
            "no answer",
        )
    }

    /// The pool and the session handing over (id 1).
    async fn source() -> SqlitePool {
        let pool = crate::shared::test_query_plan::migrated_pool().await;
        sqlx::raw_sql(
            "INSERT INTO projects (id, name, path) VALUES (1, 'p', '/tmp/p');
             INSERT INTO features (id, project_id, title, status) VALUES (1, 1, 'f', 'active');
             INSERT INTO agent_sessions (id, feature_id, agent_type) VALUES (1, 1, 'session');",
        )
        .execute(&pool)
        .await
        .unwrap();
        pool
    }

    fn request(brief: &str) -> PeerSpawnRequest {
        PeerSpawnRequest {
            project_id: 41,
            title: None,
            initial_message: brief.into(),
            branch: PeerBranch::None,
            provider: None,
            model: None,
            thinking_level: None,
            permission_mode: None,
            codex_permission_mode: None,
            source_session_uuid: Some("0b7d5c2e-6f1a-4c3b-9d8e-1a2b3c4d5e70".into()),
            idempotency_key: None,
            attachments: Vec::new(),
            placement: None,
            lookup: false,
        }
    }

    async fn pending(pool: &SqlitePool) -> i64 {
        sqlx::query_scalar("SELECT COUNT(*) FROM mesh_handoff_keys")
            .fetch_one(pool)
            .await
            .unwrap()
    }

    fn keys_sent(peer: &FakePeer) -> Vec<String> {
        let requests = peer.requests.lock().unwrap();
        requests
            .iter()
            .map(|request| request.idempotency_key.clone().unwrap())
            .collect()
    }

    /// The conversation was made there, the answer lost: the key's lookup
    /// finds it, so its link and follow are made from it.
    #[tokio::test]
    async fn a_lost_answer_is_found_again_under_the_key() {
        let pool = source().await;
        let peer = FakePeer::new(vec![Next::LoseAnswer]);

        let (answer, key) = hand_over(&pool, &peer, 1, request("go")).await.unwrap();

        assert_eq!(
            peer.created.lock().unwrap()[&key].session_uuid,
            answer.session_uuid
        );
        assert_eq!(peer.conversations(), 1);
        assert_eq!(
            pending(&pool).await,
            1,
            "kept until the link and follow exist"
        );
        settled(&pool, &key).await.unwrap();
        assert_eq!(pending(&pool).await, 0);
    }

    /// Nothing can be told now: the same call repeated goes out under the
    /// same key, and gets what the first one made.
    #[tokio::test]
    async fn a_repeated_call_resumes_under_the_same_key() {
        let pool = source().await;
        let peer = FakePeer::new(vec![Next::LoseAnswer]);
        *peer.lookup_error.lock().unwrap() = Some(unreachable());
        let error = hand_over(&pool, &peer, 1, request("go")).await.unwrap_err();
        assert_eq!(error.code(), "MESH_HANDOFF_OUTCOME_UNKNOWN");

        let (answer, key) = hand_over(&pool, &peer, 1, request("go")).await.unwrap();

        assert_eq!(keys_sent(&peer), vec![key.clone(), key.clone()]);
        assert_eq!(peer.conversations(), 1, "made once");
        assert_eq!(
            peer.created.lock().unwrap()[&key].session_uuid,
            answer.session_uuid
        );
        // Another request is another handoff.
        hand_over(&pool, &peer, 1, request("other")).await.unwrap();
        assert_eq!(peer.conversations(), 2);
    }

    /// A key past its lifetime resumes nothing: the same call made later is
    /// a new handoff.
    #[tokio::test]
    async fn a_call_repeated_after_the_key_expired_is_a_new_handoff() {
        let pool = source().await;
        let peer = FakePeer::new(vec![Next::LoseAnswer]);
        *peer.lookup_error.lock().unwrap() = Some(unreachable());
        hand_over(&pool, &peer, 1, request("go")).await.unwrap_err();
        sqlx::query("UPDATE mesh_handoff_keys SET created_at = '2026-01-01T00:00:00Z'")
            .execute(&pool)
            .await
            .unwrap();

        let (_, key) = hand_over(&pool, &peer, 1, request("go")).await.unwrap();

        let sent = keys_sent(&peer);
        assert_ne!(sent[0], key);
        assert_eq!(peer.conversations(), 2);
        assert_eq!(pending(&pool).await, 1);
    }

    /// Refused before anything was made: the request's own error, and the
    /// key goes.
    #[tokio::test]
    async fn a_refusal_returns_its_error_and_drops_the_key() {
        let pool = source().await;
        let peer = FakePeer::new(vec![Next::Refuse(refused(409, "MESH_BASE_UNRESOLVED"))]);
        let error = hand_over(&pool, &peer, 1, request("go")).await.unwrap_err();
        assert!(refused_with(&error, "MESH_BASE_UNRESOLVED"), "{error}");
        assert_eq!(pending(&pool).await, 0);
    }

    /// Made there, then failed for good: the lookup's failure is the answer,
    /// and the key goes (repeating it would only fail again).
    #[tokio::test]
    async fn a_conversation_that_failed_there_returns_that_failure() {
        let pool = source().await;
        let peer = FakePeer::new(vec![Next::LoseAnswer]);
        *peer.lookup_error.lock().unwrap() = Some(refused(409, "MESH_SPAWN_FAILED"));
        let error = hand_over(&pool, &peer, 1, request("go")).await.unwrap_err();
        assert!(refused_with(&error, "MESH_SPAWN_FAILED"), "{error}");
        assert_eq!(pending(&pool).await, 0);
    }
}
