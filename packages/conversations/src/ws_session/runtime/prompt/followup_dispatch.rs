//! A follow-up's dispatch record (`agent_message_dispatches`), which control
//! callers such as MCP steers wait on for settlement and queued user prompts
//! update asynchronously after transport submission.

use tracing::{error, info};

use crate::ws_session::protocol::PromptSendPayload;
use cadencr_agents::adapter::RuntimeError;

use super::errors::persist_pause_and_send_session_error;
use super::prompt_followup::FollowupPromptContext;
use super::prompt_receipt::clear_pending_prompt_receipt;
use super::user_shell_context::{claim_pending_user_shell_context, PendingUserShellContext};

pub(super) async fn mark_followup_dispatch_failed(
    context: &FollowupPromptContext,
    claim: Option<&(i64, String)>,
    error: &str,
) {
    let Some((message_id, token)) = claim else {
        return;
    };
    if let Err(status_error) = crate::sessions::message_dispatch::mark_failed(
        &context.app_state.write_pool,
        *message_id,
        token,
        error,
    )
    .await
    {
        tracing::error!(context.db_session_id, error = %status_error, "failed to persist prompt dispatch failure");
    }
}

pub(super) async fn mark_followup_succeeded(
    context: &FollowupPromptContext,
    dispatch_claim: Option<&(i64, String)>,
) {
    if let Some((message_id, token)) = dispatch_claim {
        if let Err(error) = crate::sessions::message_dispatch::mark_succeeded(
            &context.app_state.write_pool,
            *message_id,
            token,
        )
        .await
        {
            error!(context.db_session_id, error = %error, "failed to persist prompt dispatch success");
        }
    }
}

pub(super) async fn claim_followup_shell_context(
    context: &FollowupPromptContext,
    payload: &PromptSendPayload,
    dispatch_claim: Option<&(i64, String)>,
) -> Result<PendingUserShellContext, String> {
    let shell_delivery_id = payload
        .message_uuid
        .as_deref()
        .unwrap_or(&context.envelope_id);
    match claim_pending_user_shell_context(
        &context.app_state.write_pool,
        context.db_session_id,
        shell_delivery_id,
    )
    .await
    {
        Ok(shell_context) => Ok(shell_context),
        Err(message) => {
            mark_followup_dispatch_failed(context, dispatch_claim, &message).await;
            persist_pause_and_send_session_error()
                .pool(&context.app_state.write_pool)
                .session_status_tx(&context.app_state.session_status_tx)
                .sender(&context.sender)
                .ref_id(&context.envelope_id)
                .feature_id(context.feature_id)
                .session_id(context.db_session_id)
                .code("USER_SHELL_CONTEXT_ERROR")
                .message(&message)
                .call()
                .await;
            Err(message)
        }
    }
}

pub(super) async fn append_shell_context_or_fail<'a>(
    context: &FollowupPromptContext,
    shell_context: &PendingUserShellContext,
    prompt_text: std::borrow::Cow<'a, str>,
    dispatch_claim: Option<&(i64, String)>,
) -> Result<std::borrow::Cow<'a, str>, String> {
    match shell_context.append_to_prompt(prompt_text) {
        Ok(prompt) => Ok(prompt),
        Err(message) => {
            shell_context
                .release_or_warn(
                    &context.app_state.write_pool,
                    &context.sender,
                    &context.envelope_id,
                )
                .await;
            mark_followup_dispatch_failed(context, dispatch_claim, &message).await;
            persist_pause_and_send_session_error()
                .pool(&context.app_state.write_pool)
                .session_status_tx(&context.app_state.session_status_tx)
                .sender(&context.sender)
                .ref_id(&context.envelope_id)
                .feature_id(context.feature_id)
                .session_id(context.db_session_id)
                .code("USER_SHELL_CONTEXT_ERROR")
                .message(&message)
                .call()
                .await;
            Err(message)
        }
    }
}

#[bon::builder]
pub(super) async fn fail_followup_stream(
    context: &FollowupPromptContext,
    dispatch_claim: Option<&(i64, String)>,
    receipt_message_uuid: Option<String>,
    error: &RuntimeError,
    preserve_running_turn: bool,
    caller_still_waiting: bool,
) -> Result<(), String> {
    let message = error.to_string();
    mark_followup_dispatch_failed(context, dispatch_claim, &message).await;
    let runtime = std::sync::Arc::downgrade(&context.query);
    let quit_closes = context.app_state.active_turns.quit_closes();
    // Only the end the quit itself caused: a provider's own refusal that
    // reaches this prompt during the quit is still shown.
    let ended_with_runtime = error.is_stop_escalation()
        || error.is_connection_lost()
        || matches!(error, RuntimeError::PromptDeliveryFailed { .. });
    let cut_off_by_quit =
        ended_with_runtime && quit_closes.contains(context.db_session_id, &runtime);
    if cut_off_by_quit {
        info!(context.db_session_id, error = %message, "prompt cut off by the app quitting");
    } else {
        error!(context.db_session_id, error = %message, "stream_input failed");
    }
    if let Some(message_uuid) = receipt_message_uuid {
        let owner_closed = clear_pending_prompt_receipt(
            &context.app_state.write_pool,
            &context.app_state.ws_feature_senders,
            &context.sender,
            context.feature_id,
            context.db_session_id,
            message_uuid,
        )
        .await;
        if owner_closed {
            error!(
                context.db_session_id,
                "prompt delivery-failed receipt owner disconnected"
            );
        }
    }
    if let RuntimeError::PromptDeliveryFailed {
        surfaced_on_stream, ..
    } = error
    {
        if !caller_still_waiting && !surfaced_on_stream {
            surface_followup_warning(context, "PROMPT_DELIVERY_FAILED", &message).await;
        }
        return Err(message);
    }
    // The quit settles the turn and its transcript (`dev_quit`).
    if error.is_stop_escalation() || cut_off_by_quit {
        return Err(message);
    }
    // Refusing this queued steer does not end the already-running turn.
    // The control caller surfaces the error on the durable queue entry; if it
    // already returned on transport submission, surface a visible warning.
    if preserve_running_turn {
        if !caller_still_waiting {
            surface_followup_warning(context, error.session_error_code(), &message).await;
        }
        return Err(message);
    }
    let agent_message_id = persist_pause_and_send_session_error()
        .pool(&context.app_state.write_pool)
        .session_status_tx(&context.app_state.session_status_tx)
        .sender(&context.sender)
        .ref_id(&context.envelope_id)
        .feature_id(context.feature_id)
        .session_id(context.db_session_id)
        .code(error.session_error_code())
        .message(&message)
        .call()
        .await;
    // If a DeliveryWait::Submission caller already returned and dropped its
    // headless output collector, broadcast the live session.error frame so
    // viewers see the bubble immediately without waiting for reload.
    if context.delivery_wait == super::prompt_followup::DeliveryWait::Submission
        && !caller_still_waiting
    {
        crate::ws_session::runtime::saved_errors::broadcast_saved_session_error(
            &context.app_state.ws_feature_senders,
            context.feature_id,
            error.session_error_code(),
            message.clone(),
            agent_message_id,
        )
        .await;
    }
    Err(message)
}

async fn surface_followup_warning(
    context: &FollowupPromptContext,
    code: &'static str,
    message: &str,
) {
    if context.delivery_wait == super::prompt_followup::DeliveryWait::None {
        crate::ws_session::runtime::helpers::send_warning(
            &context.sender,
            &context.envelope_id,
            code,
            message,
        );
        return;
    }
    crate::ws_session::runtime::helpers::broadcast_session_warning(
        &context.app_state.ws_feature_senders,
        context.feature_id,
        code,
        message,
    )
    .await;
}
