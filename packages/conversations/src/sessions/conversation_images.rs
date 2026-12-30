//! `GET /api/features/{feature_id}/images` — every image a conversation shows,
//! in reading order, so the image viewer can step through all of them.
//!
//! The client holds a page of the transcript, often less than one long turn:
//! a gallery built from its loaded messages would stop at that page's edge.
//! This lists the images without their bytes, which the viewer fetches as the
//! reader reaches them (`agent-image` for a file, the blob store for an
//! attachment).

use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use utoipa::ToSchema;

use super::markdown_images::{local_images, MarkdownImage};
use crate::error::AppError;

/// An image the conversation shows, named by the message it belongs to.
#[derive(Debug, PartialEq, Eq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ConversationImage {
    /// A local file a message shows in its markdown.
    Posted {
        /// `agent_messages.id` — matches the transcript block's `messageDbId`.
        message_id: i64,
        /// The image's source as the message writes it.
        src: String,
        alt: String,
    },
    /// An image attached to a prompt.
    Attached {
        message_id: i64,
        media_type: String,
        /// A `cadencr-blob://` reference, or the base64 of a small image.
        data: String,
    },
}

/// The messages that may show an image: the agent's own replies and the
/// prompts. A sub-agent's messages sit in its card, thinking is folded.
///
/// A prompt reads where the agent took it in (`reading_order.rs`), one it never
/// took in where it was sent. Sorting by an expression also leaves the choice
/// of the index to the filters, as `+id` does in `prompt_index.rs`.
const MESSAGES_SQL: &str = r#"
SELECT id, message_type, content FROM agent_messages
WHERE session_id IN (SELECT id FROM agent_sessions WHERE feature_id = ?1)
  AND message_type IN ('text', 'user_message')
  AND parent_tool_use_id IS NULL
  AND (instr(content, '![') > 0 OR instr(content, '<img') > 0
       OR (message_type = 'user_message' AND instr(content, '"image"') > 0))
ORDER BY max(id, coalesce(received_through, 0)), message_type = 'user_message', id"#;

/// The parts of a structured prompt read here, mirrored from
/// `parseUserMessageContent` on the frontend.
#[derive(Deserialize)]
struct PromptPart {
    #[serde(rename = "type")]
    kind: String,
    text: Option<String>,
    source: Option<PromptImageSource>,
}

#[derive(Deserialize)]
struct PromptImageSource {
    media_type: Option<String>,
    data: Option<String>,
}

pub async fn list_conversation_images(
    pool: &SqlitePool,
    feature_id: i64,
) -> Result<Vec<ConversationImage>, AppError> {
    let messages: Vec<(i64, String, String)> = sqlx::query_as(MESSAGES_SQL)
        .bind(feature_id)
        .fetch_all(pool)
        .await?;
    Ok(messages
        .into_iter()
        .flat_map(|(id, message_type, content)| {
            if message_type == "user_message" {
                prompt_images(id, &content)
            } else {
                posted_images(id, &content)
            }
        })
        .collect())
}

/// A prompt's images as its bubble lays them out: its text's, then its attachments.
fn prompt_images(message_id: i64, content: &str) -> Vec<ConversationImage> {
    let parts = match serde_json::from_str::<Vec<PromptPart>>(content) {
        Ok(parts) => parts,
        // A plain-text prompt, which the chat draws as it is.
        Err(_) => return posted_images(message_id, content),
    };
    let mut images = Vec::new();
    let mut attached = Vec::new();
    for part in parts {
        match (part.kind.as_str(), part.text, part.source) {
            ("text", Some(text), _) => images.extend(posted_images(message_id, &text)),
            (
                "image",
                _,
                Some(PromptImageSource {
                    media_type: Some(media_type),
                    data: Some(data),
                }),
            ) => attached.push(ConversationImage::Attached {
                message_id,
                media_type,
                data,
            }),
            _ => {}
        }
    }
    images.extend(attached);
    images
}

fn posted_images(message_id: i64, markdown: &str) -> Vec<ConversationImage> {
    local_images(markdown)
        .into_iter()
        .map(|MarkdownImage { src, alt, .. }| ConversationImage::Posted {
            message_id,
            src,
            alt,
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn posted(message_id: i64, src: &str, alt: &str) -> ConversationImage {
        ConversationImage::Posted {
            message_id,
            src: src.into(),
            alt: alt.into(),
        }
    }

    #[test]
    fn a_prompt_lists_its_text_then_its_attachments() {
        let prompt = serde_json::json!([
            {"type": "image", "source": {"type": "base64", "media_type": "image/png", "data": "AAAA"}},
            {"type": "text", "text": "like ![this](/tmp/a.png)"},
            {"type": "attachment", "file_name": "a.txt", "media_type": "text/plain"},
        ]);
        assert_eq!(
            prompt_images(3, &prompt.to_string()),
            [
                posted(3, "/tmp/a.png", "this"),
                ConversationImage::Attached {
                    message_id: 3,
                    media_type: "image/png".into(),
                    data: "AAAA".into(),
                },
            ]
        );
    }

    #[tokio::test]
    async fn lists_the_whole_conversation_in_order_and_nothing_else() {
        let pool = crate::shared::test_db::migrated_pool().await;
        sqlx::raw_sql(
            "INSERT INTO projects (id, name, path) VALUES (1, 'p', '/tmp/p');
             INSERT INTO features (id, project_id, title, status) VALUES (1, 1, 'f', 'active'), (2, 1, 'g', 'active');
             INSERT INTO agent_sessions (id, feature_id, agent_type) VALUES (1, 1, 'claude'), (2, 2, 'claude');
             INSERT INTO agent_messages (id, session_id, role, message_type, parent_tool_use_id, content) VALUES
               (1, 1, 'assistant', 'text', NULL, '![one](/tmp/1.png)'),
               (2, 1, 'user', 'user_message', NULL, 'see ![two](/tmp/2.png)'),
               (3, 1, 'user', 'tool_result', NULL, '![output](/tmp/no.png)'),
               (4, 1, 'assistant', 'text', 'task', '![nested](/tmp/no.png)'),
               (5, 2, 'assistant', 'text', NULL, '![other](/tmp/no.png)'),
               (6, 1, 'assistant', 'text', NULL, 'no image'),
               (7, 1, 'assistant', 'text', NULL, '![three](/tmp/3.png)'),
               (8, 1, 'user', 'user_message', NULL, 'sent early ![five](/tmp/5.png)'),
               (9, 1, 'assistant', 'text', NULL, '![four](/tmp/4.png)');
             UPDATE agent_messages SET received_through = 9 WHERE id = 8;",
        )
        .execute(&pool)
        .await
        .unwrap();
        assert_eq!(
            list_conversation_images(&pool, 1).await.unwrap(),
            [
                posted(1, "/tmp/1.png", "one"),
                posted(2, "/tmp/2.png", "two"),
                posted(7, "/tmp/3.png", "three"),
                posted(9, "/tmp/4.png", "four"),
                posted(8, "/tmp/5.png", "five"),
            ]
        );
    }
}
