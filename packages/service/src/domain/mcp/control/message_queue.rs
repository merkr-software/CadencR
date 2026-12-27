//! Delivering a message another session's agent queued with
//! `delivery=next_turn`. The queue itself is the target session's prompt
//! queue (`domain::prompt_queue`); this is what differs for an agent message:
//! it is recorded as sent by its source conversation, and a failure is
//! reported back to that conversation.

use super::generated_message::{
    dispatch_generated_prompt, persist_and_broadcast_generated_user_message,
};
use super::requester_delivery;
use super::scope::resolve_session_scope;
use crate::domain::mcp::state::McpControlContext;
use crate::domain::prompt_queue::store::{QueueRow, AGENT_MESSAGE_NOTE};
use crate::error::AppError;

const QUEUED_MESSAGE_FAILURE_NOTE: &str = "queued session message delivery failure";

/// Record the message in the target's transcript as sent by its source
/// conversation, then hand it to the target's agent.
pub(crate) async fn deliver(
    state: &McpControlContext,
    target_feature_id: i64,
    message: &QueueRow,
    message_uuid: uuid::Uuid,
) -> Result<(), AppError> {
    // A sender deleted since (`ON DELETE SET NULL`) leaves nothing to attribute
    // the message to; older versions persisted automatic events before
    // queuing them. Either way the agent still receives it.
    if let Some(source_session_id) = message.source_session_id {
        let source = resolve_session_scope(&state.write_pool, source_session_id).await?;
        persist_and_broadcast_generated_user_message(
            state,
            &source,
            message.session_id,
            target_feature_id,
            &message.content,
            AGENT_MESSAGE_NOTE,
            message_uuid,
        )
        .await?;
    }
    dispatch_generated_prompt(
        state,
        target_feature_id,
        message.session_id,
        &message.content,
        message_uuid,
    )
    .await
}

/// Tell the source conversation its queued message could not be delivered.
/// Returns the error to record on the queue row.
pub(crate) async fn report_failure(
    state: &McpControlContext,
    target_feature_id: i64,
    message: &QueueRow,
    error: AppError,
) -> AppError {
    let Some(source_session_id) = message.source_session_id else {
        return error;
    };
    // Its own agent queued it (a goal): telling it would start the turn that
    // just failed or was stopped. The queue shows the user the error.
    if source_session_id == message.session_id {
        return error;
    }
    match notify_source(state, target_feature_id, source_session_id, message, &error).await {
        Ok(()) => error,
        Err(notification_error) => AppError::internal(format!(
            "{error}; additionally failed to notify the requesting session: {notification_error}"
        )),
    }
}

async fn notify_source(
    state: &McpControlContext,
    target_feature_id: i64,
    source_session_id: i64,
    message: &QueueRow,
    error: &AppError,
) -> Result<(), AppError> {
    let source = resolve_session_scope(&state.write_pool, source_session_id).await?;
    let target = resolve_session_scope(&state.write_pool, message.session_id).await?;
    // One notice per attempt. The queue moved to the prompt queue table, whose
    // ids restart, so the name differs from the old table's notices.
    let notification_uuid = uuid::Uuid::new_v5(
        &uuid::Uuid::NAMESPACE_URL,
        format!(
            "cadencr:session-queue-delivery-error:{}:{}",
            message.id, message.attempt_count
        )
        .as_bytes(),
    );
    let content = format!(
        "<cadencr-delivery-error target-session=\"{}\" target-feature=\"{target_feature_id}\" queue-id=\"{}\">\nQueued message delivery failed: {error}\n</cadencr-delivery-error>",
        message.session_id, message.id
    );
    requester_delivery::deliver(
        state,
        &target,
        &source,
        &content,
        QUEUED_MESSAGE_FAILURE_NOTE,
        notification_uuid,
    )
    .await
}
