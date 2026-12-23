use crate::domain::ws_session::runtime::session_runtime_config::{self, RuntimeSettingsContext};
use std::sync::Arc;

use crate::app_state::AppState;
use crate::domain::agents::adapter::{PromptReceipts, RuntimeSpawnConfig};
use crate::domain::agents::permission_modes::{
    initial_permission_mode, permission_mode_wire, resolve_permission_mode,
};
use crate::domain::agents::selection::sidebar_workspace::SidebarWorkspace;
use crate::domain::agents::{default_provider_id, resolve_effective_provider, runtime_adapter};
use crate::domain::settings;
use crate::domain::workflow::worktree;
use crate::domain::ws_session::persistence::SessionRow;
use crate::error::AppError;

use crate::domain::ws_session::runtime::state::{QueryState, SdkHandle, SessionConfig};

pub(in crate::domain::ws_session) async fn build_pending_handle(
    app_state: &AppState,
    project_id: i64,
    mut row: SessionRow,
    user_prompt: bool,
) -> Result<SdkHandle, AppError> {
    let runtime_cwd = worktree::resolve_feature_cwd(&app_state.read_pool, row.feature_id)
        .await
        .map(std::path::PathBuf::from)
        .map_err(|error| AppError::internal(error))?;
    let workspace = if row.profile.is_none() && row.runtime_session_id.is_none() {
        SidebarWorkspace::for_project(project_id)?
    } else {
        None
    };
    let pool = &app_state.read_pool;
    let inherited = user_prompt
        && (row
            .inherit_workspace_model(pool, &runtime_cwd, workspace.as_ref())
            .await?
            || row
                .inherit_last_prompt(pool, &runtime_cwd, workspace.as_ref())
                .await?);
    let provider = effective_provider(app_state, project_id, &runtime_cwd, &row).await?;
    let (options, claude_profile, receipts) = runtime_options(
        app_state,
        project_id,
        runtime_cwd,
        &provider,
        &row,
        inherited,
        workspace.as_ref(),
    )
    .await?;
    if inherited {
        row.profile = claude_profile.clone();
        row.permission_mode = options.permission_mode.as_ref().map(permission_mode_wire);
        row.persist_inherited_controls(&app_state.write_pool)
            .await?;
    } else {
        persist_resolved_provider(app_state, &row, &provider).await?;
    }
    let config = SessionConfig::from_runtime(&options, claude_profile.clone(), receipts);
    Ok(SdkHandle {
        identity: crate::domain::ws_session::runtime::state::RuntimeHandleIdentity::default(),
        state: QueryState::Pending(options),
        feature_id: row.feature_id,
        runtime_provider: provider,
        desired_model: row.model.clone(),
        spawned_model: None,
        desired_permission_mode: config.permission_mode.clone(),
        spawned_permission_mode: None,
        desired_access_mode: config.access_mode.clone(),
        spawned_access_mode: None,
        desired_thinking_effort: row.thinking_effort.clone(),
        spawned_thinking_effort: None,
        desired_claude_profile: claude_profile,
        spawned_claude_profile: None,
        runtime_control_endpoint: None,
        resume_session_id: row.runtime_session_id.clone(),
        config,
        manual_compact_start: Default::default(),
        manual_compact_spawn_pending: Arc::new(std::sync::atomic::AtomicBool::new(false)),
    })
}

async fn persist_resolved_provider(
    app_state: &AppState,
    row: &SessionRow,
    provider: &str,
) -> Result<(), AppError> {
    if row.runtime_provider.is_some() {
        return Ok(());
    }
    crate::domain::ws_session::persistence::WsSessionPersistence::update_runtime_selection_static()
        .pool(&app_state.write_pool)
        .session_id(row.id)
        .runtime_provider(provider)
        .maybe_model(row.model.as_deref())
        .clear_thinking_effort(false)
        .call()
        .await?;
    Ok(())
}

async fn effective_provider(
    app_state: &AppState,
    project_id: i64,
    cwd: &std::path::Path,
    row: &SessionRow,
) -> Result<String, AppError> {
    if let Some(provider) = row.runtime_provider.as_ref() {
        return Ok(provider.clone());
    }
    let configured = settings::resolve_setting(
        &app_state.read_pool,
        &crate::domain::agents::runtime::runtime_setting_key("session"),
        Some(row.feature_id),
        Some(project_id),
        Some(default_provider_id()),
    )
    .await?
    .unwrap_or_else(|| default_provider_id().to_string());
    Ok(resolve_effective_provider(
        &app_state.read_pool,
        Some(cwd),
        configured,
        row.model.as_deref(),
    )
    .await)
}

async fn runtime_options(
    app_state: &AppState,
    project_id: i64,
    cwd: std::path::PathBuf,
    provider: &str,
    row: &SessionRow,
    inherited: bool,
    workspace: Option<&SidebarWorkspace>,
) -> Result<(RuntimeSpawnConfig, Option<String>, PromptReceipts), AppError> {
    let mut options = RuntimeSpawnConfig {
        cwd,
        model: row.model.clone(),
        thinking_effort: row.thinking_effort.clone(),
        fast_mode: row.fast_mode,
        resume_session_id: row.runtime_session_id.clone(),
        ..Default::default()
    };
    options.overrides = crate::domain::agents::runtime_overrides::restore(
        crate::domain::agents::runtime_overrides::RestoreOptions::builder()
            .provider(provider)
            .maybe_runtime_session_id(row.runtime_session_id.as_deref())
            .maybe_stored_json(row.runtime_overrides.as_deref())
            .maybe_model(row.model.as_deref())
            .maybe_thinking_effort(row.thinking_effort.as_deref())
            .fast_mode(row.fast_mode)
            .build(),
    )
    .map_err(AppError::BadRequest)?;
    let Some(adapter) = runtime_adapter(provider) else {
        // Keep the missing provider for resolve_adapter_or_report: its canonical
        // dispatch rejection pauses the session and closes the failed receipt.
        // Returning options here does not authorize a runtime or choose a fallback.
        return Ok((options, None, PromptReceipts::Unsupported));
    };
    let capabilities = adapter
        .workspace_capabilities(&options.cwd)
        .await
        .map_err(|error| AppError::internal(error.to_string()))?;
    options.permission_mode = if inherited {
        initial_permission_mode(&capabilities, row.permission_mode.as_deref())
    } else {
        resolve_permission_mode(&capabilities, row.permission_mode.as_deref())
    };
    if row.runtime_overrides.is_none() && adapter.supports_profile_config_inheritance() {
        crate::domain::ws_session::persistence::WsSessionPersistence::update_runtime_overrides_static(
            &app_state.write_pool,
            row.id,
            &options.overrides,
        )
        .await?;
    }
    options.access_mode = runtime_access_mode(provider, row, &capabilities)?;
    let selection =
        session_runtime_config::initial_profile_selection(provider, Some(row), workspace)?;
    let context = RuntimeSettingsContext::builder()
        .read_pool(&app_state.read_pool)
        .write_pool(&app_state.write_pool)
        .persist_default_profile(!inherited)
        .build();
    let claude_profile = session_runtime_config::apply_provider_settings(
        &context,
        row.id,
        provider,
        &selection,
        &mut options,
    )
    .await?;
    session_runtime_config::apply_bypass_opt_in(
        &context,
        project_id,
        row.feature_id,
        row.id,
        provider,
        &mut options,
    )
    .await?;
    Ok((options, claude_profile, capabilities.receipts))
}

fn runtime_access_mode(
    provider: &str,
    row: &SessionRow,
    capabilities: &crate::domain::agents::adapter::RuntimeCapabilities,
) -> Result<Option<crate::domain::agents::adapter::RuntimeAccessMode>, AppError> {
    use crate::domain::ws_session::runtime::access::configured_access_mode;

    let stored = row.codex_permission_mode.as_deref();
    let configured = if stored
        .and_then(crate::domain::agents::adapter::parse_access_mode_wire)
        .is_some()
    {
        None
    } else {
        configured_access_mode(provider)?
    };
    Ok(capabilities.access_mode(stored, configured))
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::path::PathBuf;

    use super::*;

    #[tokio::test]
    async fn queued_first_prompt_checks_its_workspace_model_profile_before_global_provider() {
        use crate::domain::settings_store::global_set;
        use crate::domain::ws_session::handler::tests::support::make_test_app_state;
        use crate::domain::ws_session::persistence::WsSessionPersistence;

        let state = make_test_app_state().await;
        global_set("agent_runtime_session", "codex_cli")
            .await
            .unwrap();
        let workspace = serde_json::json!({
            "workspaces": [{"id": "default",
                "defaultModel": {"providerId": "claude_code", "modelId": "haiku"},
                "defaultProfile": {"providerId": "claude_code", "profileId": "deleted-workspace-profile"}}],
            "projectWorkspaceIds": {}
        });
        global_set("sidebar_workspaces", &workspace.to_string())
            .await
            .unwrap();
        let session_id = WsSessionPersistence::new(state.write_pool.clone(), 1)
            .find_or_create_session_for_binding(None, None, None)
            .await
            .unwrap();
        let row = WsSessionPersistence::get_session_row(&state.read_pool, session_id)
            .await
            .unwrap()
            .unwrap();

        let Err(error) = build_pending_handle(&state, 1, row, true).await else {
            panic!("expected the missing workspace model profile to fail before dispatch");
        };
        assert!(error.to_string().contains("deleted-workspace-profile"));
        let stored = WsSessionPersistence::get_session_row(&state.read_pool, session_id)
            .await
            .unwrap()
            .unwrap();
        assert!(stored.runtime_provider.is_none());
    }

    #[tokio::test]
    async fn missing_adapter_defers_rejection_to_dispatch_but_validates_overrides() {
        let pool = sqlx::SqlitePool::connect("sqlite::memory:").await.unwrap();
        let app_state = AppState::with_pool(pool);
        let mut row = SessionRow {
            id: 1,
            feature_id: 1,
            runtime_provider: Some("missing_provider".into()),
            runtime_session_id: Some("existing-runtime".into()),
            model: Some("existing-model".into()),
            profile: Some("existing-profile".into()),
            permission_mode: None,
            codex_permission_mode: None,
            status: "completed".into(),
            pending_permission: None,
            pending_questions: None,
            input_tokens: None,
            output_tokens: None,
            context_window: None,
            thinking_effort: Some("high".into()),
            fast_mode: false,
            runtime_overrides: None,
        };
        for stored_json in [None, Some(r#"{"model":"explicit-model"}"#)] {
            row.runtime_overrides = stored_json.map(str::to_owned);
            let (options, profile, _) = runtime_options(
                &app_state,
                1,
                PathBuf::from("/tmp"),
                "missing_provider",
                &row,
                false,
                None,
            )
            .await
            .expect("missing adapters are rejected by the ordinary dispatch cleanup");
            assert_eq!(options.model.as_deref(), Some("existing-model"));
            assert_eq!(
                options.resume_session_id.as_deref(),
                Some("existing-runtime")
            );
            assert_eq!(options.thinking_effort.as_deref(), Some("high"));
            assert!(profile.is_none());
            assert!(options.env.is_none());
        }

        row.runtime_overrides = Some("{".into());
        let error = runtime_options(
            &app_state,
            1,
            PathBuf::from("/tmp"),
            "missing_provider",
            &row,
            false,
            None,
        )
        .await
        .err()
        .expect("malformed provenance must still fail closed");
        assert!(matches!(error, AppError::BadRequest(ref message)
            if message.contains("invalid persisted runtime overrides")));
    }

    #[tokio::test]
    async fn reconstructed_handle_drops_an_unsupported_permission_mode() {
        let pool = sqlx::SqlitePool::connect("sqlite::memory:").await.unwrap();
        let app_state = AppState::with_pool(pool);
        let row = SessionRow {
            id: 1,
            feature_id: 1,
            runtime_provider: Some("opencode".to_string()),
            runtime_session_id: None,
            model: None,
            profile: None,
            permission_mode: Some("ask".to_string()),
            codex_permission_mode: None,
            status: "paused".to_string(),
            pending_permission: None,
            pending_questions: None,
            input_tokens: None,
            output_tokens: None,
            context_window: None,
            thinking_effort: None,
            fast_mode: false,
            runtime_overrides: None,
        };

        let (options, _, _) = runtime_options(
            &app_state,
            1,
            PathBuf::from("/tmp"),
            "opencode",
            &row,
            false,
            None,
        )
        .await
        .unwrap();
        assert!(options.permission_mode.is_none());
    }

    #[tokio::test]
    async fn reconstructed_claude_handle_restores_profile_environment() {
        let pool = sqlx::SqlitePool::connect("sqlite::memory:").await.unwrap();
        sqlx::raw_sql(
            "CREATE TABLE projects (id INTEGER PRIMARY KEY, name TEXT NOT NULL DEFAULT 'test', path TEXT NOT NULL);
             CREATE TABLE features (id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL);
             CREATE TABLE feature_settings (feature_id INTEGER, key TEXT, value TEXT);
             INSERT INTO projects (id, path) VALUES (1, '/tmp/test');
             INSERT INTO features (id, project_id) VALUES (1, 1);",
        )
        .execute(&pool)
        .await
        .unwrap();
        let app_state = AppState::with_pool(pool);
        let profile_env = HashMap::from([
            (
                "ANTHROPIC_BASE_URL".to_string(),
                "http://localhost:8317".to_string(),
            ),
            ("ANTHROPIC_AUTH_TOKEN".to_string(), "token".to_string()),
        ]);
        crate::domain::agents::claude_code::profiles::upsert_profile(
            "control-routing-proxy",
            &profile_env,
        )
        .await
        .unwrap();
        let row = SessionRow {
            id: 44,
            feature_id: 1,
            runtime_provider: Some("claude_code".to_string()),
            runtime_session_id: None,
            model: Some("gpt-5.6-sol".to_string()),
            profile: Some("control-routing-proxy".to_string()),
            permission_mode: Some("bypassPermissions".to_string()),
            codex_permission_mode: None,
            status: "paused".to_string(),
            pending_permission: None,
            pending_questions: None,
            input_tokens: None,
            output_tokens: None,
            context_window: None,
            thinking_effort: None,
            fast_mode: false,
            runtime_overrides: None,
        };

        let handle = build_pending_handle(&app_state, 1, row, false)
            .await
            .unwrap();
        assert_eq!(
            handle.desired_claude_profile.as_deref(),
            Some("control-routing-proxy")
        );
        assert_eq!(
            handle.config.claude_profile.as_deref(),
            Some("control-routing-proxy")
        );
        assert_eq!(handle.config.env.as_ref(), Some(&profile_env));
        assert_eq!(
            handle.config.permission_mode,
            Some(crate::domain::agents::adapter::RuntimePermissionMode::Auto)
        );
        let QueryState::Pending(options) = handle.state else {
            panic!("expected pending handle");
        };
        assert_eq!(options.env.as_ref(), Some(&profile_env));
        crate::domain::agents::claude_code::profiles::delete_profile("control-routing-proxy")
            .await
            .unwrap();
    }
}
