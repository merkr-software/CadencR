use std::sync::atomic::Ordering;
use std::sync::Arc;

use serde_json::Value;

use super::session_prompt::spawn_stream_reader;
use super::session_prompt::{
    permission_response_channel, PermissionResponseSender, WsBridgeCanUseTool,
};
use super::{seed_known_subagents, send_error, QueryState, SdkSessions, WsSender};
use crate::state::ConversationsContext;
use crate::ws_session::persistence::WsSessionPersistence;
use crate::ws_session::runtime::helpers::send_state_not_saved;
use crate::ws_session::runtime::prompt::prompt_suggestions::prompt_suggestions_or_off;
use cadencr_agents::adapter::{RuntimePermissionMode, RuntimeSessionHandle, RuntimeSpawnConfig};
use cadencr_agents::runtime_adapter;

pub async fn spawn_pending_runtime_for_compact(
    envelope_id: &str,
    sender: &WsSender,
    sdk_sessions: &SdkSessions,
    db_session_id: i64,
    app_state: &ConversationsContext,
) -> Option<RuntimeSessionHandle> {
    let Some(_launch) = app_state.session_runtimes.claim_spawn(db_session_id).await else {
        send_error(
            sender,
            envelope_id,
            "APP_QUITTING",
            crate::ws_session::runtime::registry::APP_QUITTING,
        );
        return None;
    };
    let row = match WsSessionPersistence::get_session_row(&app_state.read_pool, db_session_id).await
    {
        Ok(row) => row,
        Err(error) => {
            send_error(
                sender,
                envelope_id,
                "DB_ERROR",
                &format!("Failed to read the session before compacting: {error}"),
            );
            return None;
        }
    };
    let Some(row) = row else {
        send_error(
            sender,
            envelope_id,
            "SESSION_NOT_FOUND",
            "Session no longer exists",
        );
        return None;
    };
    let mut spawn = match pending_spawn_config(sdk_sessions, db_session_id, sender, app_state).await
    {
        PendingCompactSpawnResult::Ready(spawn) => spawn,
        PendingCompactSpawnResult::Missing => {
            send_error(
                sender,
                envelope_id,
                "SESSION_NOT_FOUND",
                "Session not found",
            );
            return None;
        }
        PendingCompactSpawnResult::NotPending => {
            send_error(
                sender,
                envelope_id,
                "COMPACT_REJECTED",
                "Session is not ready to start compaction",
            );
            return None;
        }
    };
    let adapter = match runtime_adapter(&spawn.provider_id) {
        Some(adapter) => adapter,
        None => {
            send_error(
                sender,
                envelope_id,
                "UNSUPPORTED_PROVIDER",
                &format!(
                    "No runtime adapter registered for provider '{}'",
                    spawn.provider_id
                ),
            );
            return None;
        }
    };
    match super::session_init_resume::checked_resume_session_id()
        .adapter(&*adapter)
        .provider_id(&spawn.provider_id)
        .maybe_row_runtime_provider(row.runtime_provider.as_deref())
        .maybe_runtime_session_id(
            row.runtime_session_id
                .as_deref()
                .or(spawn.options.resume_session_id.as_deref()),
        )
        .call()
    {
        Ok(resume) => spawn.options.resume_session_id = resume,
        Err(reason) => {
            send_error(
                sender,
                envelope_id,
                "MANAGED_SESSION_OWNER_CHANGED",
                &reason,
            );
            return None;
        }
    }

    let spawn_options = std::mem::take(&mut spawn.options);
    let mut runtime_session = match adapter.spawn(Value::Null, spawn_options).await {
        Ok(session) => session,
        Err(error) => {
            send_error(sender, envelope_id, "SDK_SPAWN_ERROR", &error.to_string());
            return None;
        }
    };
    let provider_context_window = runtime_session.context_window();
    let runtime_control_endpoint = runtime_session.runtime_control_endpoint();
    if let Some(cw) = provider_context_window {
        if let Err(error) = WsSessionPersistence::update_context_window(
            &app_state.write_pool,
            db_session_id,
            Some(cw),
        )
        .await
        {
            send_state_not_saved(sender, envelope_id, "its context window", &error);
        }
    }
    seed_known_subagents(
        sender,
        envelope_id,
        &app_state.read_pool,
        db_session_id,
        runtime_session.as_mut(),
    )
    .await;
    let message_rx = runtime_session.take_message_rx();
    let query = Arc::new(tokio::sync::RwLock::new(runtime_session));
    if !activate_spawned_runtime(
        sdk_sessions,
        db_session_id,
        &spawn,
        query.clone(),
        runtime_control_endpoint,
    )
    .await
    {
        if let Err(error) = query.write().await.close().await {
            send_error(
                sender,
                envelope_id,
                "RUNTIME_CLOSE_FAILED",
                &error.to_string(),
            );
        }
        return None;
    }

    spawn_stream_reader()
        .db_session_id(db_session_id)
        .feature_id(spawn.feature_id)
        .message_rx(message_rx)
        .runtime_session_handle(std::sync::Arc::downgrade(&query))
        .sender(sender.clone().into())
        .feature_senders(app_state.ws_feature_senders.clone())
        .write_pool(app_state.write_pool.clone())
        .session_status_tx(app_state.session_status_tx.clone())
        .sdk_sessions(sdk_sessions.clone())
        .runtime_provider(spawn.provider_id.clone())
        .maybe_provider_context_window(provider_context_window)
        .app_state(app_state.clone())
        .cleanup_session_on_end(false)
        .call();
    Some(query)
}

struct PendingCompactSpawn {
    feature_id: i64,
    handle_identity: crate::ws_session::runtime::state::RuntimeHandleIdentity,
    provider_id: String,
    permission_tx: PermissionResponseSender,
    spawned_model: Option<String>,
    spawned_permission_mode: Option<RuntimePermissionMode>,
    spawned_access_mode: Option<cadencr_agents::adapter::RuntimeAccessMode>,
    spawned_thinking_effort: Option<String>,
    spawned_claude_profile: Option<String>,
    options: RuntimeSpawnConfig,
}

#[expect(
    clippy::large_enum_variant,
    reason = "returned once per compaction and destructured immediately; Ready is \
              the expected case, so boxing it would only add an allocation"
)]
enum PendingCompactSpawnResult {
    Ready(PendingCompactSpawn),
    Missing,
    NotPending,
}

async fn pending_spawn_config(
    sdk_sessions: &SdkSessions,
    db_session_id: i64,
    sender: &WsSender,
    app_state: &ConversationsContext,
) -> PendingCompactSpawnResult {
    let mut sessions = app_state
        .session_runtimes
        .lock_settled(sdk_sessions, db_session_id)
        .await;
    let Some(handle) = sessions.get_mut(&db_session_id) else {
        return PendingCompactSpawnResult::Missing;
    };
    let QueryState::Pending(pending) = &handle.state else {
        return PendingCompactSpawnResult::NotPending;
    };
    let (permission_tx, permission_waiters) = permission_response_channel();
    let resume_session_id = pending
        .resume_session_id
        .clone()
        .or_else(|| handle.resume_session_id.clone());
    let spawned_permission_mode = handle.desired_permission_mode.clone();
    let spawned_access_mode = handle.desired_access_mode.clone();
    let spawned_thinking_effort = handle.desired_thinking_effort.clone();
    let spawned_model = handle.desired_model.clone();
    let bridge = WsBridgeCanUseTool {
        app_state: app_state.clone(),
        sender: sender.clone().into(),
        feature_senders: app_state.ws_feature_senders.clone(),
        permission_waiters,
        feature_id: handle.feature_id,
        db_session_id,
        write_pool: app_state.write_pool.clone(),
        session_status_tx: app_state.session_status_tx.clone(),
        sdk_sessions: sdk_sessions.clone(),
    };
    PendingCompactSpawnResult::Ready(PendingCompactSpawn {
        feature_id: handle.feature_id,
        handle_identity: handle.identity.clone(),
        provider_id: handle.runtime_provider.clone(),
        permission_tx,
        spawned_model: spawned_model.clone(),
        spawned_permission_mode: spawned_permission_mode.clone(),
        spawned_access_mode: spawned_access_mode.clone(),
        spawned_thinking_effort: spawned_thinking_effort.clone(),
        spawned_claude_profile: handle.config.claude_profile.clone(),
        options: RuntimeSpawnConfig {
            cwd: handle.config.cwd.clone(),
            permission_mode: spawned_permission_mode,
            validate_restored_permission_mode: pending.validate_restored_permission_mode,
            access_mode: spawned_access_mode,
            model: spawned_model,
            thinking_effort: spawned_thinking_effort,
            fast_mode: handle.config.fast_mode,
            system_prompt: handle.config.system_prompt.clone(),
            purpose: None,
            resume_session_id,
            allow_bypass_permissions: handle.config.allow_bypass_permissions,
            mcp_servers: pending.mcp_servers.clone(),
            permission_handler: Some(Arc::new(bridge)),
            prompt_suggestions: prompt_suggestions_or_off(),
            env: handle.config.env.clone().or_else(|| pending.env.clone()),
            profile: pending.profile.clone(),
            env_unset: pending.env_unset.clone(),
            overrides: pending.overrides.clone(),
            profile_revision: pending.profile_revision.clone(),
            profile_state_identity: pending.profile_state_identity.clone(),
        },
    })
}

async fn activate_spawned_runtime(
    sdk_sessions: &SdkSessions,
    db_session_id: i64,
    spawn: &PendingCompactSpawn,
    query: RuntimeSessionHandle,
    runtime_control_endpoint: Option<String>,
) -> bool {
    let mut sessions = sdk_sessions.lock().await;
    let Some(handle) = sessions.get_mut(&db_session_id) else {
        return false;
    };
    if !handle.identity.same_instance(&spawn.handle_identity) {
        return false;
    }
    if !handle.manual_compact_spawn_pending.load(Ordering::SeqCst) {
        return false;
    }
    if !matches!(handle.state, QueryState::Pending(_)) {
        handle
            .manual_compact_spawn_pending
            .store(false, Ordering::SeqCst);
        return false;
    };
    handle.state = QueryState::Active {
        query,
        permission_tx: spawn.permission_tx.clone(),
    };
    handle.spawned_model = spawn.spawned_model.clone();
    handle.spawned_permission_mode = spawn.spawned_permission_mode.clone();
    handle.spawned_access_mode = spawn.spawned_access_mode.clone();
    handle.spawned_thinking_effort = spawn.spawned_thinking_effort.clone();
    // As a prompt spawn records it: a stale value reads as a profile change,
    // and the next prompt would respawn the runtime compaction just started.
    handle.spawned_claude_profile = spawn.spawned_claude_profile.clone();
    handle.runtime_control_endpoint = runtime_control_endpoint;
    handle.resume_session_id = None;
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ws_session::handler::tests::support::{make_active_handle, make_test_app_state};
    use crate::ws_session::handler::types::new_sdk_sessions;
    use crate::ws_session::runtime::prompt::prompt_runtime_config::dispatch_changes;

    #[tokio::test]
    async fn a_compaction_runtime_records_the_profile_it_was_spawned_with() {
        let app_state = make_test_app_state().await;
        let sessions = new_sdk_sessions();
        let (tx, _rx) = tokio::sync::mpsc::unbounded_channel();
        let mut handle = make_active_handle(1, None);
        let query = handle.state.active_query().unwrap();
        handle.state = QueryState::Pending(RuntimeSpawnConfig::default());
        handle.desired_claude_profile = Some("work".to_string());
        handle.config.claude_profile = Some("work".to_string());
        handle.spawned_claude_profile = Some("previous".to_string());
        handle
            .manual_compact_spawn_pending
            .store(true, Ordering::SeqCst);
        sessions.lock().await.insert(71, handle);
        let PendingCompactSpawnResult::Ready(spawn) =
            pending_spawn_config(&sessions, 71, &tx, &app_state).await
        else {
            panic!("the pending handle yields a spawn config");
        };

        assert!(activate_spawned_runtime(&sessions, 71, &spawn, query, None).await);

        let sessions = sessions.lock().await;
        let changes = dispatch_changes(&sessions[&71]);
        assert!(!changes.profile_changed && !changes.needs_respawn);
    }
}
