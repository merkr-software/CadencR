use super::super::content::{
    build_content_value_for_provider, expand_prompt_for_provider, payload_attachments,
};
use super::super::errors::persist_pause_and_send_session_error;
use super::super::prompt_checkpoint::capture_pre_turn_pending;
use super::super::prompt_pending_prewarm::{adopt_prewarmed, release_prewarmed, Adoption};
use super::super::prompt_receipt::confirm_prompt_delivery;
use super::super::user_selection::{DeliveredSelection, PromptedSelection};
use super::super::user_shell_context::PendingUserShellContext;
use super::{delivery_lifecycle, reported_failure, runtime_registration, PendingPromptContext};
use crate::domain::agents::adapter::{
    AgentRuntimeAdapter, AgentRuntimeSession, RuntimeError, RuntimeSpawnConfig,
};
use tracing::{debug, error, info};

/// What the first prompt hands its runtime start, besides its context.
pub(in crate::domain::ws_session) struct SpawnInputs {
    pub naming: super::super::prompt_worktree::FirstPromptNaming,
    pub receipt_message_uuid: Option<String>,
    pub dispatch_claim: Option<(i64, String)>,
    pub directives: super::super::directives::PromptDirectives,
    pub user_shell_context: PendingUserShellContext,
    /// The prompt's message, checkpointed before the agent's first tool.
    pub checkpoint_message_id: Option<i64>,
}

pub(in crate::domain::ws_session) async fn spawn_runtime(
    mut context: PendingPromptContext,
    adapter: &dyn AgentRuntimeAdapter,
    inputs: SpawnInputs,
) -> Result<(), String> {
    let SpawnInputs {
        naming,
        receipt_message_uuid,
        dispatch_claim,
        directives,
        user_shell_context,
        checkpoint_message_id,
    } = inputs;
    let claims = (receipt_message_uuid.as_deref(), dispatch_claim.as_ref());
    log_spawn(&context);
    let attachments = payload_attachments(&context.payload);
    // Expand Cadencr prompt directives only for the provider while keeping the
    // concise command and conversation-reference tokens persisted.
    let prompt_text =
        expand_prompt_for_provider(&context.payload.text, context.db_session_id, &directives);
    let prompt_text = match user_shell_context.append_to_prompt(prompt_text) {
        Ok(prompt) => prompt,
        Err(error) => {
            return fail_user_shell_context(&context, &user_shell_context, claims, &error).await;
        }
    };
    let content_value =
        build_content_value_for_provider(&context.provider_id, &prompt_text, &attachments);
    let options = std::mem::take(&mut context.options);
    let selection = context
        .remember_selection
        .then(|| PromptedSelection::starting(&context.provider_id, &options));
    match start_runtime(
        &context,
        adapter,
        content_value,
        options,
        checkpoint_message_id,
    )
    .await
    {
        Ok(runtime_session) => {
            if let Some(selection) = selection {
                DeliveredSelection::accepted(selection, &*runtime_session)
                    .await
                    .remember(
                        (&context.app_state.write_pool, context.db_session_id),
                        &context.sender,
                        &context.envelope_id,
                    )
                    .await;
            }
            user_shell_context
                .mark_delivered_or_warn(
                    &context.app_state.write_pool,
                    &context.sender,
                    &context.envelope_id,
                )
                .await;
            delivery_lifecycle::mark_pending_dispatch_succeeded(&context, claims.1).await;
            if let Some(message_uuid) = claims.0 {
                confirm_prompt_delivery(
                    &context.app_state.write_pool,
                    &context.app_state.ws_feature_senders,
                    &context.sender,
                    context.feature_id,
                    context.db_session_id,
                    message_uuid,
                )
                .await;
            }
            runtime_registration::register_runtime(context, runtime_session, naming).await?;
            Ok(())
        }
        Err(error) => {
            let message = error.to_string();
            user_shell_context
                .release_or_warn(
                    &context.app_state.write_pool,
                    &context.sender,
                    &context.envelope_id,
                )
                .await;
            let wait_for_delivery = context.wait_for_delivery;
            delivery_lifecycle::fail_pending_receipt(&context, claims.0, claims.1, &message).await;
            let failure = message.clone();
            report_spawn_error(context, message).await;
            reported_failure(wait_for_delivery, &failure)
        }
    }
}

/// The user shell context could not be added to the prompt: fail it.
async fn fail_user_shell_context(
    context: &PendingPromptContext,
    user_shell_context: &PendingUserShellContext,
    (receipt_message_uuid, dispatch_claim): (Option<&str>, Option<&(i64, String)>),
    error: &str,
) -> Result<(), String> {
    user_shell_context
        .release_or_warn(
            &context.app_state.write_pool,
            &context.sender,
            &context.envelope_id,
        )
        .await;
    delivery_lifecycle::fail_pending_receipt(context, receipt_message_uuid, dispatch_claim, error)
        .await;
    persist_pause_and_send_session_error()
        .pool(&context.app_state.write_pool)
        .session_status_tx(&context.app_state.session_status_tx)
        .sender(&context.sender)
        .ref_id(&context.envelope_id)
        .feature_id(context.feature_id)
        .session_id(context.db_session_id)
        .code("USER_SHELL_CONTEXT_ERROR")
        .message(error)
        .call()
        .await;
    reported_failure(context.wait_for_delivery, error)
}

/// Hand the prompt to the conversation's prewarmed runtime when it matches,
/// else spawn one, while the pre-turn checkpoint runs when it can (see
/// [`super::spawn_overlap`]). The checkpoint is taken before the prompt goes in, or,
/// when the runtime can hold its tools, alongside it before its first tool.
async fn start_runtime(
    context: &PendingPromptContext,
    adapter: &dyn AgentRuntimeAdapter,
    content: serde_json::Value,
    options: RuntimeSpawnConfig,
    checkpoint_message_id: Option<i64>,
) -> Result<Box<dyn AgentRuntimeSession>, RuntimeError> {
    let checkpoint = || capture_pre_turn_pending(context, checkpoint_message_id);
    // A branch the prompt just switched would leave the warm CLI's git context stale.
    if context.payload.new_project_branch.is_some() {
        release_prewarmed(context.db_session_id);
    } else {
        let adoption = adopt_prewarmed(
            context.db_session_id,
            &context.provider_id,
            &options,
            &content,
            checkpoint(),
        )
        .await;
        match adoption {
            Adoption::Adopted(runtime) => {
                info!(
                    context.db_session_id,
                    "first prompt handed to the prewarmed runtime"
                );
                return Ok(runtime);
            }
            Adoption::Refused => return adapter.spawn(content, options).await,
            Adoption::Unavailable => {}
        }
    }
    if checkpoint_message_id.is_none() {
        return adapter.spawn(content, options).await;
    }
    super::spawn_overlap::spawn_beside_checkpoint(adapter, content, options, checkpoint()).await
}

async fn report_spawn_error(context: PendingPromptContext, message: String) {
    error!(context.db_session_id, error = %message, "runtime query spawn failed");
    persist_pause_and_send_session_error()
        .pool(&context.app_state.write_pool)
        .session_status_tx(&context.app_state.session_status_tx)
        .sender(&context.sender)
        .ref_id(&context.envelope_id)
        .feature_id(context.feature_id)
        .session_id(context.db_session_id)
        .code("SDK_SPAWN_ERROR")
        .message(&message)
        .call()
        .await;
}

/// The prompt's text only at debug: info and above reach the service log on
/// disk, which never keeps the user's words (`shared::service_log`).
fn log_spawn(context: &PendingPromptContext) {
    debug!(
        context.db_session_id,
        prompt = %context.payload.text,
        "runtime query prompt"
    );
    info!(
        context.db_session_id,
        prompt_len = context.payload.text.chars().count(),
        model = ?context.options.model,
        provider = %context.provider_id,
        mcp_count = context.options.mcp_servers.as_ref().map_or(0, std::collections::HashMap::len),
        mcp_servers = ?context.options.mcp_servers.as_ref().map(|servers| {
            servers.keys().cloned().collect::<Vec<_>>()
        }),
        "spawning runtime query"
    );
}
