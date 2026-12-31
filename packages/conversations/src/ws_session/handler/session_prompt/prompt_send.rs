use tracing::info;

use super::prompt_send_pending::spawn_pending_prompt;

use crate::state::ConversationsContext;
use crate::ws_session::protocol::{PromptSendPayload, WsEnvelope};

use cadencr_agents::adapter::RuntimeSessionHandle;

use super::super::session_profile::{
    apply_profile_update, desired_profile_name, prompt_profile, resolve_supported_profile,
    validate_resume_profile_state, SessionProfileUpdate,
};
use super::super::{send_error, QueryState, SdkHandle, SdkSessions, WsSender};
use super::prompt_send_entry::report_prompt_result;
use super::prompt_send_project::{join_project, kept_its_project};
use super::prompt_send_refusal::report_settings_refusal;
use super::prompt_validation;
use super::user_shell::user_shell_command;
use crate::ws_session::runtime::prompt::prompt_followup::{
    handle_followup_prompt, DeliveryWait, FollowupPromptContext,
};
use crate::ws_session::runtime::prompt::prompt_runtime_config::{
    apply_respawn_if_needed, dispatch_changes, log_dispatch_decision, notify_deferred_respawn,
    runtime_outdated,
};
use crate::ws_session::runtime::prompt::prompt_selection_sync::{self, StoredSelection};
use crate::ws_session::runtime::prompt::user_selection::PromptedSelection;
use crate::ws_session::runtime::prompt::McpSettings;

pub(in crate::ws_session) struct PreparedPrompt {
    pub payload: PromptSendPayload,
    pub db_session_id: i64,
    pub profile_update: Option<SessionProfileUpdate>,
}

pub(in crate::ws_session) async fn prepare_prompt(
    envelope: &WsEnvelope,
    sender: &WsSender,
    sdk_sessions: &SdkSessions,
    app_state: &ConversationsContext,
) -> Option<PreparedPrompt> {
    let mut payload = prompt_validation::parse_prompt_payload(envelope, sender)?;
    let db_session_id = prompt_validation::parse_prompt_session_id(&payload, envelope, sender)?;
    if let Err(message) = prompt_validation::normalize_message_uuid(&mut payload) {
        send_error(sender, &envelope.id, "INVALID_MESSAGE_UUID", &message);
        return None;
    }
    if !kept_its_project(&payload, envelope, sender, sdk_sessions, app_state).await {
        return None;
    }
    // Reused runtimes bypass MCP attachment. Check before accepting a new
    // provider prompt, including one that would be deferred by compaction.
    if user_shell_command(&payload).is_none() {
        if let Err(error) = McpSettings::read() {
            // The refused prompt is saved in the conversation: it has started.
            if !join_project(&payload, envelope, sender, sdk_sessions, app_state).await {
                return None;
            }
            report_settings_refusal()
                .sender(sender)
                .correlation_id(&envelope.id)
                .app_state(app_state)
                .sdk_sessions(sdk_sessions)
                .session_id(db_session_id)
                .payload(&payload)
                .error(&error)
                .call()
                .await;
            return None;
        }
    }
    let profile_update = match resolve_prompt_profile_update(
        app_state,
        sdk_sessions,
        db_session_id,
        &payload,
        sender,
        envelope,
    )
    .await
    {
        Ok(update) => update,
        Err((code, error)) => {
            send_error(sender, &envelope.id, code, &error);
            return None;
        }
    };
    // Before a branch, a worktree or a message is made for this prompt.
    if !join_project(&payload, envelope, sender, sdk_sessions, app_state).await {
        return None;
    }
    Some(PreparedPrompt {
        payload,
        db_session_id,
        profile_update,
    })
}

#[bon::builder]
pub(in crate::ws_session) async fn dispatch_local_phase(
    envelope: &WsEnvelope,
    sender: &WsSender,
    sdk_sessions: &SdkSessions,
    app_state: &ConversationsContext,
    db_session_id: i64,
    payload: PromptSendPayload,
    profile_update: Option<&SessionProfileUpdate>,
    stored: &StoredSelection,
) -> Option<PromptSendPayload> {
    let mut sessions = sdk_sessions.lock().await;
    let Some(handle) = sessions.get_mut(&db_session_id) else {
        send_error(
            sender,
            &envelope.id,
            "SESSION_NOT_FOUND",
            &format!("Session {db_session_id} not found. Send session.init first."),
        );
        return None;
    };
    prompt_selection_sync::sync_handle(handle, stored, app_state, db_session_id);
    apply_prompt_profile_update(handle, profile_update);
    let (changes, retired) = apply_respawn_if_needed(handle, app_state, db_session_id).await;
    log_dispatch_decision(handle, db_session_id, &changes);
    notify_deferred_respawn(sender, &envelope.id, &changes);

    if let QueryState::Active { query, .. } = &handle.state {
        let selection = handle.prompted_selection();
        let context = build_followup_context()
            .selection(selection)
            .query(query.clone())
            .delivery_lease(handle.identity.begin_delivery())
            .feature_id(handle.feature_id)
            .db_session_id(db_session_id)
            .provider_id(handle.runtime_provider.clone())
            .sender(sender)
            .sdk_sessions(sdk_sessions)
            .app_state(app_state)
            .envelope_id(envelope.id.clone())
            .call();
        drop(sessions);
        let result = handle_followup_prompt(context, payload).await;
        report_prompt_result(sender, &envelope.id, result);
        return None;
    }
    drop(sessions);
    // Closed before the prompt spawns its replacement.
    if let Some(retired) = retired {
        retired.close_in(app_state).await;
    }
    Some(payload)
}

pub(in crate::ws_session) async fn dispatch_owner_phase(
    envelope: &WsEnvelope,
    sender: &WsSender,
    app_state: &ConversationsContext,
    db_session_id: i64,
    payload: PromptSendPayload,
    profile_update: Option<&SessionProfileUpdate>,
    stored: &StoredSelection,
) -> Option<PromptSendPayload> {
    if let Some(owner) = app_state.active_turns.owner_sessions(db_session_id).await {
        if let Some(target) = owner_prompt_target(
            &owner,
            stored,
            db_session_id,
            sender,
            app_state,
            &envelope.id,
            profile_update,
        )
        .await
        {
            match target {
                OwnerPromptTarget::Followup(context) => {
                    let result = handle_followup_prompt(context, payload).await;
                    report_prompt_result(sender, &envelope.id, result);
                }
                OwnerPromptTarget::Pending(owner_sessions) => {
                    spawn_pending_prompt(
                        envelope,
                        sender,
                        &owner_sessions,
                        app_state,
                        db_session_id,
                        payload,
                    )
                    .await;
                }
            }
            return None;
        }
    }
    Some(payload)
}

/// Assemble a [`FollowupPromptContext`]. `sdk_sessions` is whichever map holds
/// the live turn — this connection's own map (Phase 1) or the owning
/// connection's map (Phase 2) — so the turn's timer/owner re-stamp keeps a
/// single source of truth.
#[bon::builder]
pub(super) fn build_followup_context(
    query: RuntimeSessionHandle,
    selection: PromptedSelection,
    delivery_lease: crate::ws_session::runtime::state::RuntimeDeliveryLease,
    feature_id: i64,
    db_session_id: i64,
    provider_id: String,
    sender: &WsSender,
    sdk_sessions: &SdkSessions,
    app_state: &ConversationsContext,
    envelope_id: String,
) -> FollowupPromptContext {
    FollowupPromptContext {
        query,
        user_selection: Some(selection),
        delivery_lease: Some(delivery_lease),
        feature_id,
        db_session_id,
        app_state: app_state.clone(),
        sender: sender.clone().into(),
        envelope_id,
        sdk_sessions: sdk_sessions.clone(),
        provider_id,
        internal_replay: false,
        delivery_wait: DeliveryWait::None,
        cancels_ui_asks: true,
        resume_admission: None,
    }
}

/// Build a follow-up context against a live turn owned by *another* connection,
/// resolved via the active-turn registry. Returns `None` when that connection's
/// turn is no longer live.
#[expect(
    clippy::large_enum_variant,
    reason = "returned once per prompt and matched immediately; Followup is the \
              common case, so boxing it would only add an allocation"
)]
enum OwnerPromptTarget {
    Followup(FollowupPromptContext),
    Pending(SdkSessions),
}

async fn owner_prompt_target(
    owner: &SdkSessions,
    stored: &StoredSelection,
    db_session_id: i64,
    sender: &WsSender,
    app_state: &ConversationsContext,
    envelope_id: &str,
    profile_update: Option<&SessionProfileUpdate>,
) -> Option<OwnerPromptTarget> {
    let (query, delivery_lease, feature_id, provider_id, selection) = {
        let mut sessions = owner.lock().await;
        let handle = sessions.get_mut(&db_session_id)?;
        // An idle runtime still on another model or on older settings
        // respawns before taking the prompt; a live turn is steered as is.
        let adopted = prompt_selection_sync::sync_handle(handle, stored, app_state, db_session_id);
        let (changes, retired) =
            if profile_update.is_some() || adopted || runtime_outdated(handle).await {
                apply_prompt_profile_update(handle, profile_update);
                apply_respawn_if_needed(handle, app_state, db_session_id).await
            } else {
                (dispatch_changes(handle), None)
            };
        log_dispatch_decision(handle, db_session_id, &changes);
        notify_deferred_respawn(sender, envelope_id, &changes);

        match &handle.state {
            QueryState::Active { query, .. } => (
                query.clone(),
                handle.identity.begin_delivery(),
                handle.feature_id,
                handle.runtime_provider.clone(),
                handle.prompted_selection(),
            ),
            QueryState::Pending(_) => {
                drop(sessions);
                if let Some(retired) = retired {
                    retired.close_in(app_state).await;
                }
                return Some(OwnerPromptTarget::Pending(owner.clone()));
            }
        }
    };
    info!(
        db_session_id,
        "steering live turn owned by another connection (no new agent)"
    );
    Some(OwnerPromptTarget::Followup(
        build_followup_context()
            .query(query)
            .selection(selection)
            .delivery_lease(delivery_lease)
            .feature_id(feature_id)
            .db_session_id(db_session_id)
            .provider_id(provider_id)
            .sender(sender)
            .sdk_sessions(owner)
            .app_state(app_state)
            .envelope_id(envelope_id.to_string())
            .call(),
    ))
}

async fn resolve_prompt_profile_update(
    app_state: &ConversationsContext,
    sdk_sessions: &SdkSessions,
    db_session_id: i64,
    payload: &PromptSendPayload,
    sender: &WsSender,
    envelope: &WsEnvelope,
) -> Result<Option<SessionProfileUpdate>, (&'static str, String)> {
    let (provider, current_profile, cwd) = {
        let sessions = sdk_sessions.lock().await;
        let Some(handle) = sessions.get(&db_session_id) else {
            let message = format!("Session {db_session_id} not found. Send session.init first.");
            // A prompt without a profile reports the missing session and
            // carries on; one with a profile has nothing to apply it to.
            if prompt_profile(payload).is_some() {
                return Err(("SESSION_NOT_FOUND", message));
            }
            send_error(sender, &envelope.id, "SESSION_NOT_FOUND", &message);
            return Ok(None);
        };
        (
            handle.runtime_provider.clone(),
            desired_profile_name(handle).map(str::to_string),
            handle.config.cwd.clone(),
        )
    };
    let selected_profile = prompt_profile(payload)
        .map(ToOwned::to_owned)
        .or_else(|| current_profile.clone());
    let Some(profile_name) = selected_profile.as_deref() else {
        return Ok(None);
    };
    let profile_error = |error: String| ("PROFILE_ERROR", error);
    // The composer can attach a profile while it shows another provider than
    // the one the session runs; that provider has no profile to apply.
    let Some(update) = resolve_supported_profile(&provider, profile_name, &cwd)
        .await
        .map_err(|error| (error.coded_error_or("PROFILE_ERROR"), error.to_string()))?
    else {
        tracing::debug!(db_session_id, provider = %provider, "ignoring a prompt profile the session's provider does not support");
        return Ok(None);
    };
    {
        let sessions = sdk_sessions.lock().await;
        if let Some(handle) = sessions.get(&db_session_id) {
            validate_resume_profile_state(handle, &update).map_err(profile_error)?;
        }
    }
    if current_profile.as_deref() != Some(update.name.as_str()) {
        crate::ws_session::persistence::WsSessionPersistence::update_profile_static(
            &app_state.write_pool,
            db_session_id,
            &update.name,
        )
        .await
        .map_err(|error| profile_error(format!("Failed to save the selected profile: {error}")))?;
    }
    Ok(Some(update))
}

fn apply_prompt_profile_update(handle: &mut SdkHandle, update: Option<&SessionProfileUpdate>) {
    let Some(update) = update else {
        return;
    };
    apply_profile_update(handle, update);
}
