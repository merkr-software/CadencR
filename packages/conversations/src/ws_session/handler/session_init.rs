use super::super::persistence::WsSessionPersistence;
use super::super::protocol::*;
use super::helpers::setting_or_report;
use super::{send_error, thinking_effort, SdkSessions, WsSender};
use crate::state::ConversationsContext;
use crate::ws_session::runtime::prompt::prompt_pending_prewarm;
use cadencr_agents::adapter::RuntimeSpawnConfig;
use cadencr_agents::runtime_adapter;
use cadencr_projects::workflow::worktree;
use tracing::info;
mod binding;
mod effort;
mod fast_mode;
mod feature;
mod input;
mod mode;
mod profile;
mod provider;
mod restore;
mod writes;

/// Handle session.init: DB-driven session creation.
pub async fn handle_init(
    envelope: WsEnvelope,
    sender: &WsSender,
    sdk_sessions: &SdkSessions,
    app_state: &ConversationsContext,
) -> Option<i64> {
    let (payload, feature_id, cwd) = input::parse(&envelope, sender)?;

    // Subscribe the new viewer to the feature's live events.
    app_state
        .ws_feature_senders
        .register(feature_id, sender.clone())
        .await;

    let project_id =
        feature::require_feature_project_id(app_state, sender, &envelope.id, feature_id).await?;

    let initial_read = provider::resolve(app_state, feature_id, payload.provider.as_deref());
    let (initial_provider, configured_initial_access_mode) =
        setting_or_report(sender, &envelope.id, "agent provider", initial_read.await)?;
    // Find or create DB session row
    let mut persistence = WsSessionPersistence::new(app_state.write_pool.clone(), feature_id);
    let db_session_id = match persistence
        .find_or_create_session_for_binding(payload.model.as_deref(), None, None)
        .await
    {
        Ok(id) => id,
        Err(error) => {
            send_error(
                sender,
                &envelope.id,
                "DB_ERROR",
                &format!("Failed to create or find the session in the database: {error}"),
            );
            return None;
        }
    };

    // This viewer receives the live stream from now on, but its history was
    // read before: have a running reader re-send its live blocks' full text.
    crate::ws_session::stream_readers::request_live_catch_up(db_session_id);

    let sdk_sessions = app_state
        .session_runtimes
        .bind_feature(db_session_id, feature_id, sdk_sessions)
        .await;

    let Ok(mut row) = binding::read_row(app_state, sender, &envelope.id, db_session_id).await
    else {
        return Some(db_session_id);
    };
    let binding = binding::Binding::builder()
        .app_state(app_state)
        .sdk_sessions(&sdk_sessions)
        .id(db_session_id)
        .feature_id(feature_id)
        .sender(sender)
        .ref_id(&envelope.id)
        .build();
    if binding.initialize(row.as_ref(), None).await {
        return Some(db_session_id);
    }
    let effective_cwd = match worktree::resolve_feature_cwd(&app_state.read_pool, feature_id).await
    {
        Ok(path) => path,
        Err(error) => {
            send_error(sender, &envelope.id, "WORKTREE_CHECK_FAILED", &error);
            return Some(db_session_id);
        }
    };
    if effective_cwd != cwd {
        info!(feature_id, runtime_cwd = %effective_cwd, "resolved runtime cwd from feature state");
    }
    let binding::PreparedControls {
        inherited,
        workspace_selection,
        workspace,
    } = match binding::prepare_controls(
        app_state,
        project_id,
        row.as_mut(),
        &payload,
        &effective_cwd,
    )
    .await
    {
        Ok(inherited) => inherited,
        Err(error) => {
            let (code, message) = match error {
                crate::error::AppError::Coded { code, message, .. } => (code, message),
                error => ("DB_ERROR", error.to_string()),
            };
            send_error(sender, &envelope.id, code, &message);
            return Some(db_session_id);
        }
    };
    let stored_thinking_effort = row.as_ref().and_then(|r| r.thinking_effort.clone());
    let stored_fast_mode = row.as_ref().is_some_and(|r| r.fast_mode);
    let selection = provider::effective_selection()
        .app_state(app_state)
        .cwd(&effective_cwd)
        .feature_id(feature_id)
        .maybe_row(row.as_ref())
        .maybe_requested_provider(payload.provider.clone())
        .maybe_requested_model(payload.model.clone())
        .maybe_workspace_selection(workspace_selection)
        .maybe_workspace(workspace.as_ref())
        .call()
        .await;
    let provider::InitialSelection {
        provider: effective_provider,
        model: mut effective_model,
        pin_model,
    } = match selection {
        Ok(selection) => selection,
        Err(error) => {
            send_error(sender, &envelope.id, error.code(), &error.to_string());
            return Some(db_session_id);
        }
    };

    let resolved_effort = effort::resolve(
        app_state,
        db_session_id,
        &effective_provider,
        effective_model.as_deref(),
        payload.thinking_effort.clone(),
        row.as_ref(),
    )
    .await;
    let Some((mut effective_thinking_effort, cleared_unsupported_effort)) =
        effort::reported(sender, &envelope.id, resolved_effort)
    else {
        return Some(db_session_id);
    };
    // Saved only once this init's handle is installed (see `writes`).
    let mut writes = writes::InitWrites {
        effort_anchor: effort::anchor(row.as_ref(), effective_thinking_effort.as_deref()),
        ..Default::default()
    };
    let init_input_tokens = row.as_ref().and_then(|r| r.input_tokens);
    let init_output_tokens = row.as_ref().and_then(|r| r.output_tokens);
    let init_context_window = row.as_ref().and_then(|r| r.context_window);

    let Some(adapter) = runtime_adapter(&effective_provider) else {
        send_error(
            sender,
            &envelope.id,
            "UNSUPPORTED_PROVIDER",
            &format!(
                "Runtime provider '{effective_provider}' is not available; install or enable it to continue this session"
            ),
        );
        return Some(db_session_id);
    };

    let resume_session_id = match super::session_init_resume::checked_resume_session_id()
        .adapter(&*adapter)
        .provider_id(&effective_provider)
        .maybe_row_runtime_provider(row.as_ref().and_then(|r| r.runtime_provider.as_deref()))
        .maybe_runtime_session_id(row.as_ref().and_then(|r| r.runtime_session_id.as_deref()))
        .call()
    {
        Ok(resume) => resume,
        Err(reason) => {
            send_error(
                sender,
                &envelope.id,
                "MANAGED_SESSION_OWNER_CHANGED",
                &reason,
            );
            return Some(db_session_id);
        }
    };
    let mut runtime_config = RuntimeSpawnConfig {
        cwd: effective_cwd.into(),
        model: effective_model.clone(),
        thinking_effort: effective_thinking_effort.clone(),
        ..Default::default()
    };
    let Some(mode::Prepared {
        capabilities,
        mode: permission_mode,
        offline: offline_mode,
    }) = mode::prepare()
        .app_state(app_state)
        .sender(sender)
        .ref_id(&envelope.id)
        .adapter(&*adapter)
        .cwd(&runtime_config.cwd)
        .maybe_requested(payload.permission_mode.as_deref())
        .maybe_row(row.as_ref())
        .call()
        .await
    else {
        return Some(db_session_id);
    };
    runtime_config.permission_mode = permission_mode;
    runtime_config.validate_restored_permission_mode =
        offline_mode.as_ref().is_some_and(|o| o.wire.is_some());
    let initial = (initial_provider.as_str(), configured_initial_access_mode);
    let read = provider::access_mode_for(initial, &effective_provider);
    let Some(configured_access_mode) = setting_or_report(sender, &envelope.id, "access mode", read)
    else {
        return Some(db_session_id);
    };
    // A new row's SQLite default is a placeholder until the workspace
    // has verified the provider setting. Never seed unsupported access.
    let unbound = !inherited
        && row
            .as_ref()
            .is_some_and(|r| r.runtime_provider.is_none() && r.runtime_session_id.is_none());
    let stored = row
        .as_ref()
        .and_then(|r| r.codex_permission_mode.as_deref());
    let use_default = unbound && matches!(stored, None | Some("default"));
    runtime_config.access_mode = capabilities.access_mode(
        if use_default { None } else { stored },
        configured_access_mode,
    );
    let effective_access_mode_wire = runtime_config
        .access_mode
        .as_ref()
        .map(cadencr_agents::adapter::access_mode_wire)
        .map(ToOwned::to_owned);
    if use_default && effective_access_mode_wire.as_deref() != stored {
        writes.access_mode = effective_access_mode_wire.clone();
    }
    runtime_config.system_prompt = payload.system_prompt.clone();
    let profile_config = match profile::resolve(
        profile::ResolveOptions::builder()
            .app_state(app_state)
            .project_id(project_id)
            .feature_id(feature_id)
            .db_session_id(db_session_id)
            .provider(&effective_provider)
            .maybe_row(row.as_ref())
            .maybe_workspace(workspace.as_ref())
            .pin_model(pin_model)
            .maybe_stored_effort(stored_thinking_effort.as_deref())
            .stored_fast_mode(stored_fast_mode)
            .maybe_effective_model(effective_model)
            .maybe_effective_effort(effective_thinking_effort)
            .runtime_config(&mut runtime_config)
            .build(),
    )
    .await
    {
        Ok(config) => config,
        Err((code, message)) => {
            send_error(sender, &envelope.id, code, &message);
            return Some(db_session_id);
        }
    };
    let profile::ResolvedProfileConfig {
        effective_profile,
        default_profile,
        effective_model: resolved_model,
        effective_thinking_effort: resolved_effort,
        profile_effective_fast_mode,
        inherits_profile_config,
    } = profile_config;
    effective_model = resolved_model;
    effective_thinking_effort = resolved_effort;
    writes.default_profile = default_profile;
    let (mut effective_fast_mode, clear_fast_mode) = fast_mode::resolve(
        app_state,
        fast_mode::RestoreFastModeOptions {
            db_session_id,
            provider: &effective_provider,
            model: effective_model.as_deref(),
            cwd: &runtime_config.cwd,
            profile: effective_profile.as_deref(),
            stored_fast_mode,
        },
    )
    .await;
    writes.clear_fast_mode = clear_fast_mode;
    effective_fast_mode = fast_mode::profile_effective_or_legacy(
        inherits_profile_config,
        profile_effective_fast_mode,
        effective_fast_mode,
    );
    runtime_config.fast_mode = effective_fast_mode;

    let (effective_permission_mode_wire, persist_permission_mode, permission_mode_warning) =
        mode::finalize(
            offline_mode,
            (!inherited)
                .then(|| row.as_ref().and_then(|r| r.permission_mode.as_deref()))
                .flatten(),
            inherited,
            runtime_config.permission_mode.as_ref(),
        );
    writes.permission_mode = persist_permission_mode;

    writes.selection = Some(match row.as_mut() {
        Some(row) if inherited => {
            row.permission_mode = effective_permission_mode_wire.clone();
            writes::SelectionWrite::Inherited(Box::new(row.clone()))
        }
        _ => writes::SelectionWrite::Resolved {
            provider: effective_provider.clone(),
            model: effective_model.clone(),
            initial_overrides: (inherits_profile_config
                && row.as_ref().is_none_or(|r| r.runtime_overrides.is_none()))
            .then(|| runtime_config.overrides.clone()),
            clear_thinking_effort: cleared_unsupported_effort,
        },
    });

    info!(
        db_session_id,
        feature_id, "session initialized (pending first prompt)"
    );

    let runtime_overrides = runtime_config.overrides.clone();
    let handle = binding::pending_handle()
        .receipts(capabilities.receipts)
        .runtime_config(runtime_config)
        .feature_id(feature_id)
        .runtime_provider(effective_provider.clone())
        .maybe_profile(effective_profile.clone())
        .maybe_resume_session_id(resume_session_id)
        .call();

    let pending_payload = SessionInitializedPayload {
        config_ready: false,
        runtime_session_id: None,
        session_id: db_session_id.to_string(),
        provider: Some(effective_provider.clone()),
        model: effective_model,
        thinking_effort: effective_thinking_effort,
        fast_mode: effective_fast_mode,
        profile: effective_profile,
        runtime_overrides,
        permission_mode: effective_permission_mode_wire,
        codex_permission_mode: adapter
            .legacy_access_mode_wire(effective_access_mode_wire.as_deref()),
        access_mode: effective_access_mode_wire,
        input_tokens: init_input_tokens.map(|v| v as u64),
        output_tokens: init_output_tokens.map(|v| v as u64),
        context_window: init_context_window.map(|v| v as u64),
        supports_prompt_receipts: capabilities.receipts.supported(),
        prompt_receipts_at_submission: capabilities.receipts.at_submission(),
    };
    let pending = binding::PendingInit {
        handle,
        payload: pending_payload,
        writes,
    };
    binding.initialize(row.as_ref(), Some(pending)).await;
    mode::report_warning(sender, &envelope.id, permission_mode_warning);
    prompt_pending_prewarm::prewarm_new_conversation(app_state, &sdk_sessions, db_session_id);
    Some(db_session_id)
}

#[cfg(test)]
mod tests {
    use super::{ConversationsContext, SdkSessions, SessionInitPayload, WsEnvelope};
    use crate::ws_session::handler::dispatch::dispatch_envelope;
    use crate::ws_session::handler::test_support::make_envelope;
    use crate::ws_session::handler::tests::support::{
        init_session_and_get_response, make_test_app_state,
    };
    use crate::ws_session::runtime::state::QueryState;
    use axum::extract::ws::Message;
    use cadencr_agents::claude_code::PROVIDER_ID;
    use serde_json::json;
    use std::{collections::HashMap, sync::Arc};
    use tokio::sync::{mpsc, Mutex};

    #[tokio::test]
    async fn workspace_profiles_are_scoped_to_the_project_and_persisted_on_init() {
        use cadencr_agents::claude_code::profiles::{set_active_profile, upsert_profile};
        use cadencr_base::settings_store::global_set;

        let state = make_test_app_state().await;
        sqlx::raw_sql(
            "INSERT INTO projects (id, name, path) VALUES (2, 'Other Project', '/tmp/other');
             UPDATE features SET project_id = 2 WHERE id = 2;
             INSERT INTO features (id, project_id, title) VALUES (3, 2, 'New Feature');",
        )
        .execute(&state.write_pool)
        .await
        .unwrap();
        for profile in ["studio", "research", "personal"] {
            let env = HashMap::from([("CADENCR_QA_PROFILE".to_string(), profile.to_string())]);
            upsert_profile(profile, &env).await.unwrap();
        }
        set_active_profile("personal").await.unwrap();
        global_set(
            "sidebar_workspaces",
            &json!({
                "workspaces": [
                    {"id":"default","defaultProfile":{"providerId":PROVIDER_ID,"profileId":"studio"}},
                    {"id":"research","defaultProfile":{"providerId":PROVIDER_ID,"profileId":"research"}}
                ],
                "projectWorkspaceIds": {"2":"research"}
            })
            .to_string(),
        )
        .await
        .unwrap();

        for (feature_id, profile) in [(1, "studio"), (2, "research")] {
            assert_init_profile(&state, feature_id, profile).await;
        }

        // Removing the preference follows the active provider profile on fresh
        // conversations. A conversation initialized earlier keeps its account.
        global_set(
            "sidebar_workspaces",
            r#"{"workspaces":[{"id":"default"},{"id":"research"}],"projectWorkspaceIds":{"2":"research"}}"#,
        )
        .await
        .unwrap();
        let restarted = ConversationsContext::quiet(state.read_pool.clone());
        assert_init_profile(&restarted, 2, "research").await;
        assert_init_profile(&restarted, 3, "personal").await;
    }

    async fn assert_init_profile(state: &ConversationsContext, feature_id: i64, expected: &str) {
        let (tx, mut rx) = mpsc::unbounded_channel();
        let sdk_sessions: SdkSessions = Arc::new(Mutex::new(HashMap::new()));
        let response = init_session_and_get_response(
            &tx,
            &mut rx,
            &sdk_sessions,
            state,
            workspace_profile_init(feature_id),
        )
        .await;
        assert_eq!(response.profile.as_deref(), Some(expected));
        let session_id = response.session_id.parse::<i64>().unwrap();
        let stored: Option<String> =
            sqlx::query_scalar("SELECT profile FROM agent_sessions WHERE id = ?")
                .bind(session_id)
                .fetch_one(&state.read_pool)
                .await
                .unwrap();
        assert_eq!(stored.as_deref(), Some(expected));
        let sessions = sdk_sessions.lock().await;
        let QueryState::Pending(options) = &sessions.get(&session_id).unwrap().state else {
            panic!("expected pending session after init");
        };
        let env = options.env.as_ref().unwrap();
        assert_eq!(
            env.get("CADENCR_QA_PROFILE").map(String::as_str),
            Some(expected)
        );
    }

    #[tokio::test]
    async fn a_missing_workspace_profile_does_not_start_with_another_account() {
        let state = make_test_app_state().await;
        cadencr_base::settings_store::global_set(
            "sidebar_workspaces",
            &json!({
                "workspaces":[{"id":"default","defaultProfile":{"providerId":PROVIDER_ID,"profileId":"gone"}}],
                "projectWorkspaceIds":{}
            })
            .to_string(),
        )
        .await
        .unwrap();
        let (tx, mut rx) = mpsc::unbounded_channel();
        let sdk_sessions: SdkSessions = Arc::new(Mutex::new(HashMap::new()));
        let envelope = make_envelope(
            "session",
            "init",
            serde_json::to_value(workspace_profile_init(1)).unwrap(),
        );
        dispatch_envelope(envelope, &tx, &sdk_sessions, &state).await;
        let Message::Text(text) = rx.recv().await.unwrap() else {
            panic!("expected error reply");
        };
        let response: WsEnvelope = serde_json::from_str(&text).unwrap();
        assert_eq!(response.action, "error");
        assert_eq!(response.payload["code"], "PROFILE_ERROR");
        assert!(response.payload["message"]
            .as_str()
            .unwrap()
            .contains("gone"));
        assert!(sdk_sessions.lock().await.is_empty());
    }

    fn workspace_profile_init(feature_id: i64) -> SessionInitPayload {
        SessionInitPayload {
            provider: Some(PROVIDER_ID.into()),
            model: Some("sonnet".into()),
            thinking_effort: None,
            permission_mode: None,
            system_prompt: None,
            cwd: Some("/tmp/test".into()),
            feature_id: Some(feature_id),
        }
    }
}
