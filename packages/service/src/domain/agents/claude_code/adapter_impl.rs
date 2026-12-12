use async_trait::async_trait;
use serde_json::Value;
use sqlx::SqlitePool;
use std::borrow::Cow;
use std::path::Path;

use super::catalog::fallback_models;
use super::custom_models;
use super::events::context_window_for_model_from_raw;
use super::worktree_config;
use super::{ClaudeCodeAdapter, CLAUDE_CODE_ADAPTER};
use crate::domain::agents::adapter::{
    static_config_paths, AgentRuntimeAdapter, AgentRuntimeSession, RuntimeError, RuntimeEvent,
    RuntimePermissionMode, RuntimePermissionResponseRoute, RuntimePromptCommandPlacement,
    RuntimePromptCommandPolicy, RuntimeSkillReferenceTrigger, RuntimeSlashCommand,
    RuntimeSpawnConfig, RuntimeUserShellStrategy,
};
use crate::domain::agents::runtime::{ModelCatalogEntry, ProviderCatalogEntry, ProviderStatus};

#[async_trait]
impl AgentRuntimeAdapter for ClaudeCodeAdapter {
    async fn bypass_permission_opt_in(
        &self,
        pool: &SqlitePool,
        feature_id: Option<i64>,
        project_id: Option<i64>,
    ) -> Result<Option<bool>, crate::error::AppError> {
        super::bypass_permissions::enabled(pool, feature_id, project_id)
            .await
            .map(Some)
    }

    async fn profile_catalog(
        &self,
        _cwd: Option<&Path>,
    ) -> Result<Option<crate::domain::agents::runtime::ProviderProfilesResponse>, RuntimeError>
    {
        super::profile_adapter::catalog().map(Some)
    }

    fn default_profile_id(&self) -> Option<&'static str> {
        Some(super::profiles::DEFAULT_PROFILE_NAME)
    }

    fn active_profile_id(&self) -> Result<Option<String>, RuntimeError> {
        super::profiles::get_active_profile_name()
            .map(Some)
            .map_err(RuntimeError::Profile)
    }

    async fn resolve_profile(
        &self,
        selection: Option<&str>,
        _cwd: &Path,
    ) -> Result<Option<crate::domain::agents::adapter::ResolvedRuntimeProfile>, RuntimeError> {
        super::profile_adapter::resolve(selection, _cwd).map(Some)
    }

    fn user_shell_strategy(&self) -> RuntimeUserShellStrategy {
        RuntimeUserShellStrategy::CadencrManaged
    }

    fn prompt_command_policy(&self) -> RuntimePromptCommandPolicy {
        RuntimePromptCommandPolicy {
            slash_command_placement: RuntimePromptCommandPlacement::Anywhere,
            skill_reference_trigger: RuntimeSkillReferenceTrigger::Slash,
            user_shell: true,
        }
    }

    fn is_valid_resume_session_id(&self, session_id: &str) -> bool {
        uuid::Uuid::parse_str(session_id).is_ok()
    }

    fn session_branching(&self) -> Option<&dyn crate::domain::agents::adapter::SessionBranching> {
        Some(&super::CLAUDE_SESSION_BRANCHING)
    }

    fn resolve_resume_session_id(&self, runtime_session_id: Option<&str>) -> Option<String> {
        runtime_session_id
            .filter(|sid| uuid::Uuid::parse_str(sid).is_ok())
            .map(ToOwned::to_owned)
    }

    fn provider_error_is_transient(&self, code: &str) -> bool {
        super::events::api_error_is_transient(code)
    }

    fn catalog_entry(&self) -> ProviderCatalogEntry {
        // Fast, sync path used for registry bootstrap and routing. The
        // authoritative catalog comes from `catalog_entry_live()`.
        let models = fallback_models();
        let default_model = Self::default_model_from(&models);
        ProviderCatalogEntry {
            id: "claude_code".to_string(),
            label: "Claude".to_string(),
            icon_data: None,
            status: ProviderStatus::Available,
            status_message: None,
            refresh_error: None,
            models,
            modes: Vec::new(),
            access_modes: Vec::new(),
            default_model,
        }
    }

    fn canonicalize_model_id(&self, model_id: &str, catalog: &[ModelCatalogEntry]) -> String {
        super::model_alias::resolve_model_alias(model_id, catalog)
    }

    fn spawn_startup_warmup(&self) {
        tokio::spawn(async {
            let _ = CLAUDE_CODE_ADAPTER.load_models().await;
        });
        tokio::spawn(async {
            let _ = CLAUDE_CODE_ADAPTER.load_builtin_slash_commands().await;
        });
    }

    fn worktree_config_paths(&self) -> Vec<Cow<'static, str>> {
        static_config_paths(worktree_config::CONFIG_PATHS)
    }

    fn resume_command(&self) -> Option<crate::domain::agents::runtime::ProviderResumeCommand> {
        Some(crate::domain::agents::runtime::ProviderResumeCommand::new(
            "claude",
            &["--resume", "{session_id}"],
        ))
    }

    fn supports_builtin_compact_command(&self) -> bool {
        false
    }

    /// Claude Code blocks inside the `can_use_tool` callback until the
    /// user's answer for that control request id is routed to it.
    fn permission_response_route(&self) -> RuntimePermissionResponseRoute {
        RuntimePermissionResponseRoute::PermissionCallback
    }

    async fn runtime_slash_commands(
        &self,
        cwd: &str,
    ) -> Result<Vec<RuntimeSlashCommand>, RuntimeError> {
        self.discover_runtime_slash_commands(cwd, None).await
    }

    async fn runtime_slash_commands_for_profile(
        &self,
        cwd: &str,
        profile: Option<&str>,
    ) -> Result<Vec<RuntimeSlashCommand>, RuntimeError> {
        self.discover_runtime_slash_commands(cwd, profile).await
    }

    fn provider_capabilities(&self) -> crate::domain::agents::adapter::RuntimeCapabilities {
        use crate::domain::agents::adapter::{
            PermissionModes, PromptReceipts, RuntimeCapabilities,
        };
        RuntimeCapabilities {
            permissions: PermissionModes::Fixed(|mode| {
                // Claude Code accepts its SDK permission modes, but not provider-level
                // collaboration modes such as Ask or OpenCode custom agents.
                !matches!(
                    mode,
                    RuntimePermissionMode::Ask | RuntimePermissionMode::OpenCodeAgent(_)
                )
            }),
            receipts: PromptReceipts::OnDelivery,
            // spawn_mode_fallback handles models without classifier support.
            default_mode: Cow::Borrowed("auto"),
            ..Default::default()
        }
    }

    /// Post-plan-approval target: prefer the classifier-backed `auto` mode
    /// when the active model can run it (Sonnet 4.6+ / Opus 4.6+), fall back
    /// to `acceptEdits` otherwise. We consult the live model catalog
    /// (`supports_auto_mode`) so the gate stays in sync with whatever the
    /// CLI advertises rather than baking model-id substrings here.
    fn post_plan_approval_mode_wire(
        &self,
        model: Option<&str>,
        _default: Cow<'static, str>,
    ) -> Cow<'static, str> {
        if model
            .map(|id| self.model_supports_auto(id))
            .unwrap_or(false)
        {
            Cow::Borrowed("auto")
        } else {
            Cow::Borrowed("acceptEdits")
        }
    }

    /// Catalog-based detection in `post_plan_approval_mode_wire` is best-
    /// effort: the CLI sometimes advertises auto on alias rows (`sonnet`,
    /// `opus`) even when the resolved model doesn't actually accept
    /// `set_permission_mode("auto")` — Sonnet 4.5 is the canonical
    /// offender. The CLI surfaces this as a `control_response` error
    /// ("auto mode unavailable for this model"); we observe it at runtime
    /// and quietly downgrade to `acceptEdits` so the user still leaves
    /// plan mode without a permission-prompt storm.
    fn post_plan_approval_fallback_mode_wire(
        &self,
        failed_mode_wire: &str,
    ) -> Option<Cow<'static, str>> {
        if failed_mode_wire == "auto" {
            Some(Cow::Borrowed("acceptEdits"))
        } else {
            None
        }
    }

    async fn spawn_mode_fallback(
        &self,
        config: &RuntimeSpawnConfig,
    ) -> Option<RuntimePermissionMode> {
        self.auto_spawn_fallback(config).await
    }

    async fn catalog_entry_live(&self) -> ProviderCatalogEntry {
        let models = self.load_models().await;
        if let Some(message) = self.model_probe_failure_message(None).await {
            return unavailable_catalog(message);
        }
        provider_catalog_entry_from_models(models)
    }

    async fn catalog_entry_live_for_settings(
        &self,
        _read_pool: &SqlitePool,
        _cwd: Option<&Path>,
        profile: Option<&str>,
    ) -> Result<ProviderCatalogEntry, RuntimeError> {
        // A missing CLI must not hide invalid settings and trigger provider fallback.
        // `profile` lets the prompt-area selector preview a non-active profile's
        // models (Bedrock/Vertex model ids differ from Anthropic).
        let (_, profile_env) =
            super::profiles::resolve_profile_env_by_name(profile).map_err(RuntimeError::Profile)?;
        if let Err(error @ claude_agent_sdk_rs::SdkError::CliNotFound { .. }) =
            claude_agent_sdk_rs::transport::find_cli(None).await
        {
            return Ok(unavailable_catalog(error.to_string()));
        }
        let models = self.load_models_with_env(profile_env.clone()).await;
        if let Some(message) = self.model_probe_failure_message(profile_env.as_ref()).await {
            return Ok(unavailable_catalog(message));
        }
        Ok(provider_catalog_entry_from_models(models))
    }

    async fn default_model_id(&self) -> Option<String> {
        ClaudeCodeAdapter::default_model_id(self).await
    }

    async fn default_model_id_for_settings(
        &self,
        _read_pool: &SqlitePool,
    ) -> Result<Option<String>, crate::error::AppError> {
        let (_, profile_env) = super::profiles::resolve_active_profile_env()?;
        Ok(ClaudeCodeAdapter::default_model_id_with_env(self, profile_env).await)
    }

    fn profile_name_for_new_session(&self) -> Option<String> {
        match super::profiles::get_active_profile_name() {
            Ok(name) => Some(name),
            Err(error) => {
                tracing::warn!(%error, "could not determine the active Claude Code profile");
                None
            }
        }
    }

    fn environment_for_new_session(&self) -> Option<std::collections::HashMap<String, String>> {
        match super::profiles::resolve_active_profile_env() {
            Ok((_, env)) => env,
            Err(error) => {
                tracing::warn!(%error, "could not determine the active Claude Code profile's environment");
                None
            }
        }
    }

    async fn extra_models(&self, read_pool: &sqlx::SqlitePool) -> Vec<ModelCatalogEntry> {
        match custom_models::list_custom_models(read_pool).await {
            Ok(models) => models,
            Err(error) => {
                tracing::warn!(
                    error = %error,
                    "failed to load claude_code custom models; returning empty"
                );
                Vec::new()
            }
        }
    }

    /// Context window the CLI knows for `model_id`, without spawning anything.
    /// Used by the model-switch path to reseed the session window instead of
    /// leaving the previous model's in place.
    async fn context_window_for_model(&self, model_id: &str) -> Option<u64> {
        self.learned_context_window(model_id)
    }

    fn context_window_for_event(
        &self,
        runtime_event: &RuntimeEvent,
        active_model: Option<&str>,
    ) -> Option<u64> {
        if runtime_event.is_result() {
            // The only authoritative source the CLI offers. Bank every window
            // it reports so the next turn on any of these models starts out
            // scaled correctly rather than borrowing another model's.
            self.record_context_windows(runtime_event.raw_json());

            if let Some(model) = active_model {
                if let Some(context_window) =
                    context_window_for_model_from_raw(runtime_event.raw_json(), model)
                {
                    return Some(context_window);
                }
            }
        }

        runtime_event.context_window().or_else(|| {
            // The init model id is fully qualified (it keeps the `[1m]` marker,
            // unlike `message_start`), so it matches the learned windows'
            // keys exactly. This is what scales the bar from the first event of
            // a turn on any model a previous `result` already reported; a model
            // never seen before stays unknown until this turn's `result`.
            runtime_event
                .init()
                .and_then(|init| init.model.as_deref())
                .and_then(|model| self.learned_context_window(model))
        })
    }

    async fn spawn(
        &self,
        content: Value,
        config: RuntimeSpawnConfig,
    ) -> Result<Box<dyn AgentRuntimeSession>, RuntimeError> {
        self.start_session(Some(content), config).await
    }

    async fn prewarm(
        &self,
        config: RuntimeSpawnConfig,
    ) -> Option<Result<Box<dyn AgentRuntimeSession>, RuntimeError>> {
        Some(self.start_session(None, config).await)
    }
}

fn provider_catalog_entry_from_models(models: Vec<ModelCatalogEntry>) -> ProviderCatalogEntry {
    let default_model = ClaudeCodeAdapter::default_model_from(&models);
    ProviderCatalogEntry {
        id: "claude_code".to_string(),
        label: "Claude".to_string(),
        icon_data: None,
        status: ProviderStatus::Available,
        status_message: None,
        refresh_error: None,
        models,
        modes: Vec::new(),
        access_modes: Vec::new(),
        default_model,
    }
}

fn unavailable_catalog(message: impl Into<String>) -> ProviderCatalogEntry {
    ProviderCatalogEntry::unavailable("claude_code", "Claude", message)
}

#[cfg(test)]
mod tests {
    use serde_json::{json, Value};

    use super::super::events::normalize_event;
    use super::super::test_support::new_test_adapter;
    use crate::domain::agents::adapter::{
        AgentRuntimeAdapter, RuntimePermissionResponseRoute, RuntimePromptCommandPlacement,
        RuntimeSkillReferenceTrigger, RuntimeSlashCommand, RuntimeSlashCommandKind,
        RuntimeUserShellStrategy,
    };

    #[test]
    fn fallback_catalog_matches_phase_zero_parity_fixture() {
        let actual = serde_json::to_value(new_test_adapter().catalog_entry())
            .expect("Claude fallback catalog should serialize");
        let expected: Value = serde_json::from_str(include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/tests/fixtures/provider_parity/v1/claude_code_catalog.json"
        )))
        .expect("Claude parity fixture should be valid JSON");

        assert_eq!(actual, expected);
    }

    fn init_event(model: &str) -> crate::domain::agents::adapter::RuntimeEvent {
        normalize_event(
            serde_json::from_value(json!({
                "type": "system",
                "subtype": "init",
                "uuid": "u-init",
                "session_id": "s-init",
                "claude_code_version": "2.0.75",
                "cwd": "/tmp",
                "tools": [],
                "mcp_servers": [],
                "model": model,
                "permissionMode": "default",
                "slash_commands": [],
                "output_style": "default"
            }))
            .expect("valid init message"),
        )
    }

    fn result_event(
        model: &str,
        context_window: u64,
    ) -> crate::domain::agents::adapter::RuntimeEvent {
        normalize_event(
            serde_json::from_value(json!({
                "type": "result",
                "subtype": "success",
                "uuid": "u-result",
                "session_id": "s-init",
                "duration_ms": 1,
                "duration_api_ms": 1,
                "is_error": false,
                "num_turns": 1,
                "result": "ok",
                "errors": null,
                "stop_reason": "end_turn",
                "total_cost_usd": 0.0,
                "usage": {
                    "input_tokens": 1,
                    "output_tokens": 1,
                    "cache_creation_input_tokens": 0,
                    "cache_read_input_tokens": 0
                },
                // The CLI bills a background Haiku call on essentially every
                // turn, so a real `modelUsage` is never a single entry.
                "modelUsage": {
                    "claude-haiku-4-5-20251001": { "contextWindow": 200_000 },
                    model: { "contextWindow": context_window }
                },
                "permission_denials": [],
                "structured_output": null
            }))
            .expect("valid result message"),
        )
    }

    #[test]
    fn never_infers_a_window_from_the_init_model_id() {
        // Neither the `[1m]` marker nor a "natively 1M" family name is a
        // window: both went stale (Opus 5.5 is 1M with no marker). Unknown
        // until the CLI reports it beats a confident guess.
        let adapter = new_test_adapter();
        for model in ["claude-fable-5", "claude-opus-5-5", "claude-sonnet-5[1m]"] {
            assert_eq!(
                adapter.context_window_for_event(&init_event(model), None),
                None,
                "{model}"
            );
        }
    }

    #[test]
    fn prefers_the_active_models_own_entry_over_a_background_models() {
        let adapter = new_test_adapter();
        let event = result_event("active[1m]", 1_000_000);

        assert_eq!(
            adapter.context_window_for_event(&event, Some("active[1m]")),
            Some(1_000_000)
        );
    }

    #[test]
    fn learns_a_window_from_a_result_and_reuses_it_at_the_next_init() {
        let adapter = new_test_adapter();
        // A model whose id advertises nothing: unknown on the first turn...
        assert_eq!(
            adapter.context_window_for_event(&init_event("unmarked"), None),
            None
        );

        // ...but the turn's result is authoritative, so every later session on
        // that model is scaled correctly from its very first event.
        adapter.context_window_for_event(&result_event("unmarked", 400_000), None);
        assert_eq!(
            adapter.context_window_for_event(&init_event("unmarked"), None),
            Some(400_000)
        );
    }

    #[test]
    fn non_result_events_never_touch_the_learned_windows() {
        // `context_window_for_event` runs on every streaming delta, so the
        // learning write must be gated on the one event that can carry it.
        let adapter = new_test_adapter();
        adapter.context_window_for_event(&init_event("unlearned"), Some("unlearned"));
        assert_eq!(adapter.learned_context_window("unlearned"), None);
    }

    #[tokio::test]
    async fn answers_context_window_for_model_from_learned_history_only() {
        let adapter = new_test_adapter();
        assert_eq!(
            adapter.context_window_for_model("claude-fable-5[1m]").await,
            None
        );
        assert_eq!(adapter.context_window_for_model("seed-unknown").await, None);

        adapter.context_window_for_event(&result_event("seed-unknown", 300_000), None);
        assert_eq!(
            adapter.context_window_for_model("seed-unknown").await,
            Some(300_000)
        );
    }

    #[test]
    fn adapter_advertises_prompt_receipts() {
        let adapter = new_test_adapter();
        assert!(adapter.provider_capabilities().receipts.supported());
    }

    #[test]
    fn adapter_routes_permission_answers_to_the_callback() {
        assert_eq!(
            new_test_adapter().permission_response_route(),
            RuntimePermissionResponseRoute::PermissionCallback
        );
    }

    #[test]
    fn delegates_user_shell_to_cadencr() {
        assert_eq!(
            new_test_adapter().user_shell_strategy(),
            RuntimeUserShellStrategy::CadencrManaged
        );
    }

    #[test]
    fn adapter_advertises_mid_prompt_slash_commands() {
        let policy = new_test_adapter().prompt_command_policy();
        assert_eq!(
            policy.slash_command_placement,
            RuntimePromptCommandPlacement::Anywhere
        );
        assert_eq!(
            policy.skill_reference_trigger,
            RuntimeSkillReferenceTrigger::Slash
        );
        assert!(policy.user_shell);
    }

    #[test]
    fn adapter_resume_id_validation_is_uuid_only() {
        let adapter = new_test_adapter();
        assert!(adapter.is_valid_resume_session_id("11111111-1111-4111-8111-111111111111"));
        assert!(!adapter.is_valid_resume_session_id("ses_27f586910ffeUNaKL2l5UARerl"));
    }

    /// Cache hit must skip the CLI spawn — otherwise every popover open
    /// pays the probe cost.
    #[tokio::test]
    async fn load_builtin_slash_commands_short_circuits_after_live_probe() {
        let adapter = new_test_adapter();
        let seeded = vec![RuntimeSlashCommand {
            name: "goal".to_string(),
            description: Some("set or view the goal".to_string()),
            kind: RuntimeSlashCommandKind::Command,
        }];
        {
            let cell = adapter.slash_commands_cell();
            let mut guard = cell.write().expect("cache lock");
            *guard = seeded.clone();
        }
        {
            let mut guard = adapter.slash_commands_probe_state.lock().await;
            guard.live = true;
        }

        let returned = adapter.load_builtin_slash_commands().await;
        assert_eq!(returned, seeded);
    }
}
