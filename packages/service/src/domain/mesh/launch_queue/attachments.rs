//! A queued launch's files and images wait in the blob store, as message
//! images do, rather than as base64 in the queue row; they are read back
//! when the launch is delivered.

use base64::Engine as _;
use serde::{Deserialize, Serialize};

use crate::domain::blobs::store;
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

/// Store each attachment's bytes; the JSON to keep on the row, `None`
/// without attachments.
pub async fn offload(
    attachments: Vec<PromptAttachmentPayload>,
) -> Result<Option<String>, AppError> {
    if attachments.is_empty() {
        return Ok(None);
    }
    let mut stored = Vec::with_capacity(attachments.len());
    for attachment in attachments {
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(attachment.base64.trim())
            .map_err(|error| {
                AppError::BadRequest(format!(
                    "attachment {} is not base64: {error}",
                    attachment.file_name
                ))
            })?;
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

/// How many attachments a row's JSON holds.
pub fn count(stored: Option<&str>) -> i64 {
    stored
        .and_then(|json| serde_json::from_str::<Vec<StoredAttachment>>(json).ok())
        .map_or(0, |list| i64::try_from(list.len()).unwrap_or(i64::MAX))
}

/// The attachments as the prompt carries them, bytes read back.
pub async fn restore(stored: Option<&str>) -> Result<Vec<PromptAttachmentPayload>, AppError> {
    let Some(json) = stored else {
        return Ok(Vec::new());
    };
    let stored: Vec<StoredAttachment> = serde_json::from_str(json)
        .map_err(|error| AppError::internal(format!("queued attachments unreadable: {error}")))?;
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
