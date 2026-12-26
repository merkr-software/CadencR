use axum::http::StatusCode;

use crate::error::AppError;
use crate::goals;
use crate::sessions::user_messages::canonical_user_message_uuid;
use crate::state::ConversationsContext;
use crate::ws_session::protocol::PromptSendPayload;
use crate::ws_session::runtime::prompt::McpSettings;

use super::{delivery, store};

/// A prompt Cadencr generated (a widget submission) arrived while compaction
/// holds prompts back; it was not accepted and can be sent again.
const GENERATED_PROMPT_NOT_QUEUED: &str = "GENERATED_PROMPT_NOT_QUEUED";

pub(super) fn validated(content: &str) -> Result<&str, AppError> {
    let trimmed = content.trim();
    if trimmed.is_empty() {
        return Err(AppError::BadRequest(
            "A queued message can't be empty.".into(),
        ));
    }
    if trimmed.len() > 256 * 1024 {
        return Err(AppError::BadRequest(
            "This message is too long to queue.".into(),
        ));
    }
    Ok(trimmed)
}

/// The user is sending `message_uuid` themselves, now or through the queue:
/// what was planned or shown for the turn before gives way.
pub(crate) async fn user_prompted(
    state: &ConversationsContext,
    session_id: i64,
    message_uuid: &str,
) -> Result<(), AppError> {
    goals::user_moved_on(state, session_id).await?;
    state.host.user_prompted(session_id, message_uuid).await
}

pub(super) async fn enqueue(
    state: &ConversationsContext,
    session_id: i64,
    content: &str,
    message_uuid: Option<&str>,
) -> Result<store::QueuedPrompt, AppError> {
    let content = validated(content)?;
    let uuid = canonical_user_message_uuid(message_uuid)
        .map_err(|_| AppError::BadRequest("message_uuid must be a valid UUID".into()))?;
    McpSettings::read()?;
    let uuid_text = uuid.to_string();
    if !already_deferred(state, session_id, &uuid_text).await? {
        user_prompted(state, session_id, &uuid_text).await?;
    }
    let (prompt, inserted) =
        store::enqueue_user(&state.write_pool, session_id, content, uuid).await?;
    // A replay must not wake a queue held by Stop or retry an uncertain delivery.
    if inserted {
        accepted(state, session_id).await;
    }
    Ok(prompt.into())
}

/// A retransmission of a deferred request remains accepted, including after
/// delivery, editing or cancellation. Only a new request may start a new turn.
pub async fn defer_if_required(
    state: &ConversationsContext,
    session_id: i64,
    payload: &PromptSendPayload,
) -> Result<bool, AppError> {
    let message_uuid = payload.message_uuid.as_deref().ok_or_else(|| {
        AppError::BadRequest("A prompt must have a canonical message identity.".into())
    })?;
    if already_deferred(state, session_id, message_uuid).await? {
        return Ok(true);
    }
    if !delivery::requires_queue(state, session_id).await {
        return Ok(false);
    }
    McpSettings::read()?;
    let text = deferrable_text(payload)?;
    user_prompted(state, session_id, message_uuid).await?;
    if store::enqueue_deferred(&state.write_pool, session_id, text, message_uuid).await? {
        accepted(state, session_id).await;
    }
    Ok(true)
}

/// The text a prompt held back by compaction is queued with, or why it can't
/// wait in the queue and must be sent again later.
fn deferrable_text(payload: &PromptSendPayload) -> Result<&str, AppError> {
    // The queue shows its prompts above the composer, editable, and delivers
    // them as the person's own: a widget submission would lose its origin.
    if payload.source.is_some() {
        return Err(AppError::coded(
            StatusCode::CONFLICT,
            GENERATED_PROMPT_NOT_QUEUED,
            "Compaction is in progress. Submit again once it finishes.",
        ));
    }
    if !payload.attachments.is_empty() || !payload.images.is_empty() {
        return Err(AppError::BadRequest(
            "Compaction is in progress. Keep attachments in the composer until it finishes.".into(),
        ));
    }
    validated(&payload.text)
}

pub(crate) async fn already_deferred(
    state: &ConversationsContext,
    session_id: i64,
    message_uuid: &str,
) -> Result<bool, AppError> {
    store::has_source(
        &state.read_pool,
        session_id,
        store::QueueOrigin::User,
        message_uuid,
    )
    .await
}

/// Queue a message another session's agent sent with `delivery=next_turn`, or
/// one an agent leaves for the end of its own turn. The caller validated it.
pub async fn enqueue_agent_message(
    state: &ConversationsContext,
    target_session_id: i64,
    source_session_id: i64,
    content: &str,
    message_uuid: uuid::Uuid,
) -> Result<store::EnqueuedMessage, AppError> {
    let queued = store::enqueue_agent_message(
        &state.write_pool,
        target_session_id,
        source_session_id,
        content,
        message_uuid,
    )
    .await?;
    super::notify_changed(state, target_session_id);
    // The target may have gone idle since the sender saw it busy; the sweep
    // delivers it then, outside this request. One left for the sender's own
    // turn waits for its end: gone idle meanwhile, that turn was stopped.
    if target_session_id != source_session_id {
        super::sweep::wake();
    }
    Ok(queued)
}

async fn accepted(state: &ConversationsContext, session_id: i64) {
    super::notify_changed(state, session_id);
    // The turn may have ended before acceptance. Delivery failures belong on
    // the queue row; rejecting acceptance would also restore the composer.
    if let Err(error) = delivery::drain_next_if_idle(state, session_id).await {
        tracing::warn!(session_id, %error, "queued prompt could not be delivered right away");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn payload(extra: serde_json::Value) -> PromptSendPayload {
        let mut payload = serde_json::json!({ "session_id": "1", "text": " Next step " });
        payload
            .as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        serde_json::from_value(payload).unwrap()
    }

    #[test]
    fn a_typed_prompt_waits_for_compaction_but_a_widget_submission_does_not() {
        assert_eq!(
            deferrable_text(&payload(serde_json::json!({}))).unwrap(),
            "Next step"
        );
        let refused = deferrable_text(&payload(serde_json::json!({ "source": "ui_submission" })))
            .unwrap_err();
        assert_eq!(refused.code(), GENERATED_PROMPT_NOT_QUEUED);
        let with_image = payload(serde_json::json!({
            "images": [{ "base64": "AAAA", "mimeType": "image/png" }],
        }));
        assert_eq!(
            deferrable_text(&with_image).unwrap_err().code(),
            "BAD_REQUEST"
        );
    }
}
