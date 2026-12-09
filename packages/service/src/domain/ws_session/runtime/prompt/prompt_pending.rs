use crate::domain::ws_session::runtime::output::SessionOutput;
mod active_session;
mod delivery_lifecycle;
mod mode_fallback;
mod runtime_registration;
mod spawn;
mod spawn_overlap;
use super::super::{SdkSessions, SessionConfig};
use super::bridge::WsBridgeCanUseTool;
use super::content::{build_persist_content, payload_attachments};
use super::errors::persist_pause_and_send_session_error;
use super::permission_responses::{permission_response_channel, PermissionResponseSender};
use super::prompt_resume_resolution::refresh_resume_session_id_from_db;
use super::prompt_status::{
    mark_agent_running, persist_and_publish_prompt, PromptPersistenceOutcome,
};
use super::prompt_worktree::{
    prepare_branch_provisioning, record_new_worktree_choice, FirstPromptNaming,
};
use super::user_shell_context::claim_pending_user_shell_context;
use crate::app_state::AppState;
use crate::domain::agents::adapter::{AgentRuntimeAdapter, RuntimeSpawnConfig};
use crate::domain::agents::providers::ProviderAdapterHandle;
use crate::domain::agents::runtime_adapter;
use crate::domain::feature_events::FeatureEventAction;
use crate::domain::workflow::worktree;
use crate::domain::ws_session::permissions;
use crate::domain::ws_session::protocol::PromptSendPayload;
use spawn::spawn_runtime;
use std::sync::Arc;
use tracing::{error, info, warn};
pub(in crate::domain::ws_session) struct PendingPromptContext {
    pub envelope_id: String,
    pub sender: SessionOutput,
    pub sdk_sessions: SdkSessions,
    pub app_state: AppState,
    pub db_session_id: i64,
    pub feature_id: i64,
    pub provider_id: String,
    pub spawned_model: Option<String>,
    pub spawned_thinking_effort: Option<String>,
    pub config: SessionConfig,
    pub options: RuntimeSpawnConfig,
    pub payload: PromptSendPayload,
    pub(in crate::domain::ws_session) permission_tx: Option<PermissionResponseSender>,
    pub internal_replay: bool,
    pub wait_for_delivery: bool,
    pub remember_selection: bool,
    pub spawn_claim: Option<tokio::sync::OwnedMutexGuard<()>>,
    /// Identity of the exact Pending handle, preserved across in-place controls.
    pub handle_identity: super::super::state::RuntimeHandleIdentity,
}
pub(in crate::domain::ws_session) async fn handle_pending_prompt(
    mut context: PendingPromptContext,
) -> Result<(), String> {
    super::prompt_pending_prewarm::note_first_prompt(context.db_session_id);
    let pool = &context.app_state.write_pool;
    if let Err(error) = record_new_worktree_choice(pool, context.feature_id, &context.payload).await
    {
        let failure = format!("branch setup failed: {error}");
        let wait_for_delivery = context.wait_for_delivery;
        report_branch_setup_error(context, error).await;
        return reported_failure(wait_for_delivery, &failure);
    }
    let persistence = persist_initial_user_message(&context).await?;
    if !persistence.should_dispatch() {
        return Ok(());
    }
    let dispatch_claim = persistence
        .dispatch_claim()
        .map(|(message_id, token)| (message_id, token.to_string()));
    let receipt_message_uuid = persistence.tracked_message_uuid(&context.payload);
    let conversation_references = match super::conversation_references::resolve(
        &context.app_state.read_pool,
        context.feature_id,
        &context.payload.text,
        !context.internal_replay,
    )
    .await
    {
        Ok(references) => references,
        Err(error) => {
            delivery_lifecycle::fail_pending_receipt(
                &context,
                receipt_message_uuid.as_deref(),
                dispatch_claim.as_ref(),
                &error,
            )
            .await;
            return Err(error);
        }
    };
    let Some(adapter) = resolve_adapter_or_report(&context).await else {
        delivery_lifecycle::fail_pending_receipt(
            &context,
            receipt_message_uuid.as_deref(),
            dispatch_claim.as_ref(),
            "runtime adapter unavailable",
        )
        .await;
        return reported_failure(context.wait_for_delivery, "runtime adapter unavailable");
    };
    mark_agent_running(
        &context.app_state.write_pool,
        &context.app_state.session_status_tx,
        &context.app_state.ws_feature_senders,
        &context.app_state.active_turns,
        &context.sdk_sessions,
        context.db_session_id,
        context.feature_id,
    )
    .await;
    // Working, with the launch claimed: a Stop now waits for the runtime and
    // stops its turn, instead of waiting behind the worktree setup and spawn.
    if context.spawn_claim.is_some() {
        crate::domain::ws_session::handler::let_controls_through();
    }
    let naming = match prepare_worktree(&mut context).await {
        Ok(naming) => naming,
        Err(error) => {
            delivery_lifecycle::fail_pending_receipt(
                &context,
                receipt_message_uuid.as_deref(),
                dispatch_claim.as_ref(),
                &error,
            )
            .await;
            let wait_for_delivery = context.wait_for_delivery;
            // Keep the underlying git error in the internal-caller reply so
            // MCP spawns don't surface an opaque "branch setup failed" (#210).
            let failure = format!("branch setup failed: {error}");
            report_branch_setup_error(context, error).await;
            return reported_failure(wait_for_delivery, &failure);
        }
    };
    if let Err(error) = reresolve_worktree_and_resume(&mut context, &naming).await {
        delivery_lifecycle::fail_pending_receipt(
            &context,
            receipt_message_uuid.as_deref(),
            dispatch_claim.as_ref(),
            &error,
        )
        .await;
        let wait_for_delivery = context.wait_for_delivery;
        report_branch_setup_error(context, error).await;
        return reported_failure(wait_for_delivery, "worktree verification failed");
    }
    attach_permission_bridge(&mut context);
    if let Err(error) = super::prompt_pending_mcp::attach_cadencr_mcp(&mut context) {
        let code = error.code();
        let message = error.to_string();
        delivery_lifecycle::fail_pending_receipt(
            &context,
            receipt_message_uuid.as_deref(),
            dispatch_claim.as_ref(),
            &message,
        )
        .await;
        let wait_for_delivery = context.wait_for_delivery;
        report_mcp_attach_error(context, code, &message).await;
        return reported_failure(wait_for_delivery, &message);
    }
    validate_resume_id(&*adapter, &mut context);
    mode_fallback::apply_spawn_mode_fallback(&mut context, &*adapter).await;
    let shell_delivery_id = context
        .payload
        .message_uuid
        .as_deref()
        .unwrap_or(&context.envelope_id);
    let user_shell_context = match claim_pending_user_shell_context(
        &context.app_state.write_pool,
        context.db_session_id,
        shell_delivery_id,
    )
    .await
    {
        Ok(shell_context) => shell_context,
        Err(error) => {
            delivery_lifecycle::fail_pending_receipt(
                &context,
                receipt_message_uuid.as_deref(),
                dispatch_claim.as_ref(),
                &error,
            )
            .await;
            persist_pause_and_send_session_error()
                .pool(&context.app_state.write_pool)
                .session_status_tx(&context.app_state.session_status_tx)
                .sender(&context.sender)
                .ref_id(&context.envelope_id)
                .feature_id(context.feature_id)
                .session_id(context.db_session_id)
                .code("USER_SHELL_CONTEXT_ERROR")
                .message(&error)
                .call()
                .await;
            return reported_failure(context.wait_for_delivery, &error);
        }
    };
    let inputs = spawn::SpawnInputs {
        naming,
        receipt_message_uuid,
        dispatch_claim,
        conversation_references,
        user_shell_context,
        checkpoint_message_id: persistence.message_id(),
    };
    spawn_runtime(context, &*adapter, inputs).await
}

fn reported_failure(wait_for_delivery: bool, message: &str) -> Result<(), String> {
    if wait_for_delivery {
        Err(message.to_string())
    } else {
        Ok(())
    }
}
/// Correct stale session state from `session.init` before spawning. When a
/// conversation was started on another device, this connection's `Pending`
/// handle can carry a pre-worktree cwd and no resume id (init ran before the
/// worktree existed / before the runtime session id was persisted). Re-read
/// both from the DB — the source of truth — so a follow-up from any device
/// always resumes the SAME provider session in the SAME worktree instead of
/// starting a fresh agent in the project root.
///
/// A new worktree this prompt just recorded (`naming` renames its branch) is
/// already the runtime cwd, checked as this prompt recorded it (made now, or a
/// prewarmed one found still in place): checking it again would list every
/// worktree of the project on the first prompt's path.
async fn reresolve_worktree_and_resume(
    context: &mut PendingPromptContext,
    naming: &FirstPromptNaming,
) -> Result<(), String> {
    if !matches!(naming, FirstPromptNaming::NameThenRenameBranch(_)) {
        let path =
            worktree::resolve_feature_cwd(&context.app_state.read_pool, context.feature_id).await?;
        let cwd = std::path::PathBuf::from(&path);
        if context.options.cwd != cwd {
            info!(context.db_session_id, runtime_cwd = %path, "re-resolved runtime cwd from DB before spawn");
            context.config.canonical_cwd = permissions::canonicalize_worktree(&cwd);
            context.config.cwd = cwd.clone();
            context.options.cwd = cwd;
        }
    }
    if let Some(sid) = refresh_resume_session_id_from_db(
        &mut context.options,
        &context.app_state.read_pool,
        context.db_session_id,
        &context.provider_id,
    )
    .await?
    {
        info!(context.db_session_id, runtime_session_id = %sid, "re-resolved resume id from DB before spawn");
    }
    Ok(())
}
async fn persist_initial_user_message(
    context: &PendingPromptContext,
) -> Result<PromptPersistenceOutcome, String> {
    let attachments = payload_attachments(&context.payload);
    let persist_content = build_persist_content(&context.payload.text, &attachments);
    // The previous turn's closing line goes before this prompt.
    let app_state = &context.app_state;
    app_state
        .session_status_tx
        .journal()
        .flush(&app_state.write_pool, &app_state.ws_feature_senders)
        .await;
    let outcome = persist_and_publish_prompt()
        .pool(&context.app_state.write_pool)
        .feature_senders(&context.app_state.ws_feature_senders)
        .sender(&context.sender)
        .feature_id(context.feature_id)
        .session_id(context.db_session_id)
        .payload(&context.payload)
        .content(&persist_content)
        .internal_replay(context.internal_replay)
        .call()
        .await?;
    if outcome.inserted() {
        context.app_state.feature_events_tx.emit(
            context.feature_id,
            None,
            FeatureEventAction::Reordered,
        );
    }
    Ok(outcome)
}
async fn resolve_adapter_or_report(
    context: &PendingPromptContext,
) -> Option<ProviderAdapterHandle> {
    match runtime_adapter(&context.provider_id) {
        Some(adapter) => Some(adapter),
        None => {
            let message = format!(
                "No runtime adapter registered for provider '{}'",
                context.provider_id
            );
            persist_pause_and_send_session_error()
                .pool(&context.app_state.write_pool)
                .session_status_tx(&context.app_state.session_status_tx)
                .sender(&context.sender)
                .ref_id(&context.envelope_id)
                .feature_id(context.feature_id)
                .session_id(context.db_session_id)
                .code("UNSUPPORTED_PROVIDER")
                .message(&message)
                .call()
                .await;
            None
        }
    }
}
async fn prepare_worktree(context: &mut PendingPromptContext) -> Result<FirstPromptNaming, String> {
    prepare_branch_provisioning(
        &context.app_state,
        &context.app_state.write_pool,
        &context.sender,
        &context.payload,
        context.feature_id,
        &mut context.config,
        &mut context.options,
    )
    .await
}
/// Abort the prompt when first-prompt branch setup fails (e.g. the "From
/// branch" `git checkout -b` hit a dirty tree). Pauses the session and surfaces
/// the git error so the agent never runs on an unexpected branch.
async fn report_branch_setup_error(context: PendingPromptContext, message: String) {
    error!(context.db_session_id, error = %message, "branch setup failed before spawn");
    persist_pause_and_send_session_error()
        .pool(&context.app_state.write_pool)
        .session_status_tx(&context.app_state.session_status_tx)
        .sender(&context.sender)
        .ref_id(&context.envelope_id)
        .feature_id(context.feature_id)
        .session_id(context.db_session_id)
        .code("BRANCH_SETUP_ERROR")
        .message(&message)
        .call()
        .await;
}

async fn report_mcp_attach_error(context: PendingPromptContext, code: &'static str, message: &str) {
    error!(context.db_session_id, error = %message, "failed to attach Cadencr MCP servers");
    persist_pause_and_send_session_error()
        .pool(&context.app_state.write_pool)
        .session_status_tx(&context.app_state.session_status_tx)
        .sender(&context.sender)
        .ref_id(&context.envelope_id)
        .feature_id(context.feature_id)
        .session_id(context.db_session_id)
        .code(code)
        .message(message)
        .call()
        .await;
}

fn attach_permission_bridge(context: &mut PendingPromptContext) {
    let (permission_tx, permission_waiters) = permission_response_channel();
    let bridge = WsBridgeCanUseTool {
        app_state: context.app_state.clone(),
        sender: context.sender.clone(),
        feature_senders: context.app_state.ws_feature_senders.clone(),
        permission_waiters,
        feature_id: context.feature_id,
        db_session_id: context.db_session_id,
        write_pool: context.app_state.write_pool.clone(),
        session_status_tx: context.app_state.session_status_tx.clone(),
        sdk_sessions: context.sdk_sessions.clone(),
    };
    context.options.permission_handler = Some(Arc::new(bridge));
    context.permission_tx = Some(permission_tx);
}
fn validate_resume_id(adapter: &dyn AgentRuntimeAdapter, context: &mut PendingPromptContext) {
    let Some(ref session_id) = context.options.resume_session_id else {
        return;
    };
    if adapter.is_valid_resume_session_id(session_id) {
        return;
    }
    warn!(
        context.db_session_id,
        resume_session_id = %session_id,
        provider = %context.provider_id,
        "dropping invalid resume_session_id before spawn"
    );
    context.options.resume_session_id = None;
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::ws_session::handler::tests::support::make_in_place_effort_handle;
    use crate::domain::ws_session::runtime::state::new_sdk_sessions;
    use crate::domain::ws_session::runtime::QueryState;
    use crate::shared::migrate::{run_migrations, MigrationContext};

    /// A first prompt that fails before its worktree is provisioned is retried
    /// without its branch setup: the new worktree it chose is recorded first,
    /// so the retry provisions it instead of running in the project folder.
    #[tokio::test]
    async fn a_failed_first_prompt_keeps_its_new_worktree_choice() {
        let pool = sqlx::SqlitePool::connect("sqlite::memory:").await.unwrap();
        run_migrations(&MigrationContext::pool_only(&pool))
            .await
            .unwrap();
        sqlx::query("INSERT INTO projects (id, name, path) VALUES (1, 'QA', '/tmp/qa')")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO features (id, project_id, title) VALUES (1, 1, 'Fresh')")
            .execute(&pool)
            .await
            .unwrap();
        worktree::set_setting(&pool, 1, "worktree_mode", "skip")
            .await
            .unwrap();
        let options = RuntimeSpawnConfig::default();
        let mut handle = make_in_place_effort_handle(1);
        handle.state = QueryState::Pending(options.clone());
        let (handle_identity, config) = (handle.identity.clone(), handle.config.clone());
        let sessions = new_sdk_sessions();
        sessions.lock().await.insert(7, handle);
        let context = PendingPromptContext {
            envelope_id: "first".into(),
            sender: SessionOutput::headless(),
            sdk_sessions: sessions,
            app_state: AppState::with_pool(pool.clone()),
            db_session_id: 7,
            feature_id: 1,
            // No adapter: the prompt fails before any worktree is provisioned.
            provider_id: "no-such-provider".into(),
            spawned_model: None,
            spawned_thinking_effort: None,
            config,
            options,
            payload: serde_json::from_value(serde_json::json!({
                "session_id": "7",
                "text": "first",
                "use_worktree": true,
                "new_worktree": { "base_branch": null },
            }))
            .unwrap(),
            permission_tx: Some(permission_response_channel().0),
            internal_replay: true,
            wait_for_delivery: true,
            remember_selection: false,
            spawn_claim: None,
            handle_identity,
        };

        assert!(handle_pending_prompt(context).await.is_err());

        let mode = worktree::get_setting(&pool, 1, "worktree_mode")
            .await
            .unwrap();
        assert_eq!(mode.as_deref(), Some("new"));
        assert!(worktree::provisioning_unfinished(&pool, 1).await.unwrap());
    }
}
