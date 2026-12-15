//! A queued launch's files and images wait in the blob store, as message
//! images do, rather than as base64 in the queue row; they are read back
//! when the launch is delivered. A blob is deleted once no launch row and
//! no transcript refers to it any more (blobs are shared by content): when
//! its launches are forgotten, or when the launch that wrote it could not
//! be queued. Writing a launch's blobs and its row happens under
//! [`references::writing`], as every other writer of a blob reference does
//! (a transcript message, the image backfill), and the check before a
//! delete under [`references::reclaiming`]. A blob stored again within
//! [`RECLAIM_GRACE`] is kept as well: it is in use again.

use std::time::Duration;

use base64::Engine as _;
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;

use crate::domain::blobs::extract::BLOB_REF_SCHEME;
use crate::domain::blobs::{references, store};
use crate::domain::ws_session::protocol::PromptAttachmentPayload;
use crate::error::AppError;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StoredAttachment {
    pub blob: String,
    #[serde(rename = "mimeType")]
    pub mime_type: String,
    #[serde(rename = "fileName")]
    pub file_name: String,
    pub kind: Option<String>,
}

/// How long an unreferenced blob must go unwritten before it is deleted.
pub const RECLAIM_GRACE: Duration = Duration::from_secs(60);

/// Store each attachment's bytes; the JSON to keep on the row, `None`
/// without attachments. Hold [`references::writing`] until the row is
/// committed.
pub async fn offload(
    attachments: Vec<PromptAttachmentPayload>,
) -> Result<Option<String>, AppError> {
    if attachments.is_empty() {
        return Ok(None);
    }
    // Every payload is checked before any is written: a refused launch
    // leaves no blob behind.
    let mut decoded = Vec::with_capacity(attachments.len());
    for attachment in attachments {
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(attachment.base64.trim())
            .map_err(|error| {
                AppError::BadRequest(format!(
                    "attachment {} is not base64: {error}",
                    attachment.file_name
                ))
            })?;
        decoded.push((attachment, bytes));
    }
    let mut stored = Vec::with_capacity(decoded.len());
    for (attachment, bytes) in decoded {
        stored.push(StoredAttachment {
            blob: store::put_async(bytes).await?,
            mime_type: attachment.mime_type,
            file_name: attachment.file_name,
            kind: attachment.kind,
        });
    }
    serde_json::to_string(&stored)
        .map(Some)
        .map_err(|error| AppError::internal(error.to_string()))
}

fn parse(stored: Option<&str>) -> Result<Vec<StoredAttachment>, AppError> {
    let Some(json) = stored else {
        return Ok(Vec::new());
    };
    serde_json::from_str(json)
        .map_err(|error| AppError::internal(format!("queued attachments unreadable: {error}")))
}

/// How many attachments a row's JSON holds.
pub fn count(stored: Option<&str>) -> i64 {
    stored
        .and_then(|json| serde_json::from_str::<Vec<StoredAttachment>>(json).ok())
        .map_or(0, |list| i64::try_from(list.len()).unwrap_or(i64::MAX))
}

/// The blobs a row's JSON refers to.
pub fn blobs(stored: Option<&str>) -> Result<Vec<String>, AppError> {
    Ok(parse(stored)?
        .into_iter()
        .map(|attachment| attachment.blob)
        .collect())
}

/// After `grace`, delete those of `hashes` no launch row and no transcript
/// refers to and nothing stored again for `grace`, checked and deleted under
/// [`references::reclaiming`].
pub async fn reclaim(
    read_pool: &SqlitePool,
    mut hashes: Vec<String>,
    grace: Duration,
) -> Result<(), AppError> {
    hashes.sort();
    hashes.dedup();
    tokio::time::sleep(grace).await;
    let _reclaiming = references::reclaiming().await;
    for hash in hashes {
        if !referenced(read_pool, &hash).await? {
            store::remove_if_idle(&hash, grace).await?;
        }
    }
    Ok(())
}

/// [`reclaim`] on its own task, after [`RECLAIM_GRACE`]. A failure leaves
/// the blobs on disk (nothing refers to them) and is logged.
pub fn reclaim_later(read_pool: &SqlitePool, hashes: Vec<String>) {
    if hashes.is_empty() {
        return;
    }
    let read_pool = read_pool.clone();
    tokio::spawn(async move {
        if let Err(error) = reclaim(&read_pool, hashes, RECLAIM_GRACE).await {
            tracing::warn!(%error, "could not delete queued attachments no longer used");
        }
    });
}

async fn referenced(pool: &SqlitePool, hash: &str) -> Result<bool, AppError> {
    let reference = format!("\"blob\":\"{hash}\"");
    let in_queue: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM mesh_launch_queue WHERE instr(attachments, ?) > 0)",
    )
    .bind(&reference)
    .fetch_one(pool)
    .await?;
    if in_queue {
        return Ok(true);
    }
    // Message images are kept as `cadencr-blob://<hash>` in user messages.
    Ok(sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM agent_messages
                        WHERE message_type = 'user_message' AND instr(content, ?) > 0)",
    )
    .bind(format!("{BLOB_REF_SCHEME}{hash}"))
    .fetch_one(pool)
    .await?)
}

/// Forget launches settled for good more than a week ago; the blobs they
/// held, for [`reclaim`]. A failed one stays until it is retried or
/// dismissed.
pub async fn purge_settled(pool: &SqlitePool) -> Result<Vec<String>, AppError> {
    let purged: Vec<Option<String>> = sqlx::query_scalar(
        "DELETE FROM mesh_launch_queue
         WHERE state IN ('delivered', 'cancelled', 'skipped')
           AND updated_at < strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '-7 days')
         RETURNING attachments",
    )
    .fetch_all(pool)
    .await?;
    let mut hashes = Vec::new();
    for stored in &purged {
        hashes.extend(blobs(stored.as_deref())?);
    }
    Ok(hashes)
}

/// The attachments as the prompt carries them, bytes read back.
pub async fn restore(stored: Option<&str>) -> Result<Vec<PromptAttachmentPayload>, AppError> {
    let stored = parse(stored)?;
    let mut restored = Vec::with_capacity(stored.len());
    for attachment in stored {
        let bytes = store::get_async(&attachment.blob).await?;
        restored.push(PromptAttachmentPayload {
            base64: base64::engine::general_purpose::STANDARD.encode(bytes),
            mime_type: attachment.mime_type,
            file_name: attachment.file_name,
            kind: attachment.kind,
        });
    }
    Ok(restored)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::mesh::launch_queue::test_support;

    #[tokio::test]
    async fn attachments_round_trip_through_the_blob_store() {
        let original = PromptAttachmentPayload {
            base64: base64::engine::general_purpose::STANDARD.encode(b"queued screenshot"),
            mime_type: "image/png".into(),
            file_name: "shot.png".into(),
            kind: Some("image".into()),
        };
        let stored = offload(vec![original.clone()]).await.unwrap();
        assert!(!stored.as_deref().unwrap().contains(&original.base64));
        assert_eq!(count(stored.as_deref()), 1);
        let back = restore(stored.as_deref()).await.unwrap();
        assert_eq!(back.len(), 1);
        assert_eq!(back[0].base64, original.base64);
        assert_eq!(back[0].file_name, "shot.png");
        assert_eq!(offload(Vec::new()).await.unwrap(), None);
        assert!(restore(None).await.unwrap().is_empty());
    }

    fn payload(text: &str) -> PromptAttachmentPayload {
        PromptAttachmentPayload {
            base64: base64::engine::general_purpose::STANDARD.encode(text),
            mime_type: "text/plain".into(),
            file_name: "a.txt".into(),
            kind: None,
        }
    }

    async fn queued_with(state: &crate::app_state::AppState, project: i64, text: &str) -> String {
        let _writing = references::writing().await;
        let stored = offload(vec![payload(text)]).await.unwrap();
        let mut launch = test_support::launch(test_support::OFFLINE, project);
        launch.attachments = stored.clone();
        test_support::queued(state, &launch).await;
        launch.uuid
    }

    fn exists(hash: &str) -> bool {
        store::get(hash).is_ok()
    }

    /// A conversation `id` whose user message shows the blob `hash`.
    async fn in_transcript_of(
        state: &crate::app_state::AppState,
        project: i64,
        id: i64,
        hash: &str,
    ) {
        sqlx::query(
            "INSERT INTO features (id, project_id, title, status, uuid) VALUES (?, ?, 'f', 'active', ?)",
        )
        .bind(id)
        .bind(project)
        .bind(crate::shared::cross_machine_id::new_uuid())
        .execute(&state.write_pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO agent_sessions (id, feature_id, agent_type) VALUES (?, ?, 'session')",
        )
        .bind(id)
        .bind(id)
        .execute(&state.write_pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO agent_messages (session_id, role, content, message_type)
             VALUES (?, 'user', ?, 'user_message')",
        )
        .bind(id)
        .bind(format!("![a]({BLOB_REF_SCHEME}{hash})"))
        .execute(&state.write_pool)
        .await
        .unwrap();
    }

    /// A transcript message writes its blob before its row: a blob stored
    /// again while it waited out its grace is kept, row or not yet.
    #[tokio::test]
    async fn a_blob_stored_again_during_the_grace_is_kept() {
        let (state, _) = test_support::mesh().await;
        let text = format!("pasted {}", crate::shared::cross_machine_id::new_uuid());
        let hash = store::put_async(text.clone().into_bytes()).await.unwrap();
        tokio::time::sleep(Duration::from_millis(400)).await;
        let pool = state.read_pool.clone();
        let held = vec![hash.clone()];
        let reclaiming =
            tokio::spawn(async move { reclaim(&pool, held, Duration::from_millis(300)).await });
        tokio::time::sleep(Duration::from_millis(100)).await;
        store::put_async(text.into_bytes()).await.unwrap();
        reclaiming.await.unwrap().unwrap();
        assert!(exists(&hash));
    }

    /// A writer found the blob already stored and is about to record its
    /// reference when the reclaim, idle check passed, comes to delete it: the
    /// reclaim waits for the reference and keeps the blob.
    #[tokio::test]
    async fn a_blob_referred_to_while_it_is_reclaimed_is_kept() {
        let (state, project) = test_support::mesh().await;
        let text = format!("pasted {}", crate::shared::cross_machine_id::new_uuid());
        let hash = store::put_async(text.clone().into_bytes()).await.unwrap();
        let writing = references::writing().await;
        store::put_async(text.into_bytes()).await.unwrap();
        let (pool, held) = (state.read_pool.clone(), vec![hash.clone()]);
        // No grace: the blob reads as idle however recently it was stored.
        let reclaiming = tokio::spawn(async move { reclaim(&pool, held, Duration::ZERO).await });
        while !references::reclaim_pending() && !reclaiming.is_finished() {
            tokio::task::yield_now().await;
        }
        in_transcript_of(&state, project, 901, &hash).await;
        drop(writing);
        reclaiming.await.unwrap().unwrap();
        assert!(exists(&hash), "the transcript's blob is still there");
    }

    /// S25: forgetting launches deletes the blobs only they held, and keeps
    /// those a waiting launch or a transcript still refers to.
    #[tokio::test]
    async fn forgotten_launches_take_only_their_own_blobs_with_them() {
        let (state, project) = test_support::mesh().await;
        let unique = crate::shared::cross_machine_id::new_uuid();
        let shared = format!("shared {unique}");
        let alone = format!("alone {unique}");
        let in_transcript = format!("transcript {unique}");
        let old = [
            queued_with(&state, project, &shared).await,
            queued_with(&state, project, &alone).await,
            queued_with(&state, project, &in_transcript).await,
        ];
        queued_with(&state, project, &shared).await;
        let hash = |text: &str| store::hash_bytes(text.as_bytes());
        in_transcript_of(&state, project, 900, &hash(&in_transcript)).await;
        for uuid in &old {
            sqlx::query(
                "UPDATE mesh_launch_queue SET state = 'delivered', updated_at = '2000-01-01T00:00:00Z'
                 WHERE uuid = ?",
            )
            .bind(uuid)
            .execute(&state.write_pool)
            .await
            .unwrap();
        }

        let held = purge_settled(&state.write_pool).await.unwrap();
        assert_eq!(held.len(), 3);
        reclaim(&state.read_pool, held, Duration::ZERO)
            .await
            .unwrap();
        assert!(exists(&hash(&shared)), "a waiting launch still holds it");
        assert!(exists(&hash(&in_transcript)), "a transcript still shows it");
        assert!(!exists(&hash(&alone)), "nothing holds it any more");
    }

    #[tokio::test]
    async fn a_payload_that_is_not_base64_is_refused() {
        let bad = PromptAttachmentPayload {
            base64: "not base64!".into(),
            mime_type: "text/plain".into(),
            file_name: "a.txt".into(),
            kind: None,
        };
        assert!(matches!(
            offload(vec![bad]).await.unwrap_err(),
            AppError::BadRequest(_)
        ));
    }
}
