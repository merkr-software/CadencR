use std::borrow::Cow;
use std::path::Path;

use async_trait::async_trait;
use serde_json::Value;

use super::branching::SessionBranching;
use super::config::{
    ResolvedRuntimeProfile, RuntimeAccessMode, RuntimeAccessModeChange, RuntimeConfigOverrides,
    RuntimeEffectiveConfig, RuntimePermissionMode, RuntimeSpawnConfig,
};
use super::error::RuntimeError;
use super::event_types::RuntimeEvent;
use super::permission::{
    RuntimeCompactionStrategy, RuntimePermissionRequest, RuntimePermissionResponseRoute,
    RuntimePromptCommandPolicy, RuntimeSlashCommand,
};
use super::session::AgentRuntimeSession;
use super::user_shell::RuntimeUserShellStrategy;

#[async_trait]
pub trait AgentRuntimeAdapter: Send + Sync {
    /// Resolve local profile settings for selection, even before the CLI is
    /// installed. The revision may cover only stored settings; runtime launch
    /// refreshes it through `resolve_profile` before using native configuration.
    async fn resolve_profile_for_selection(
        &self,
        selection: Option<&str>,
        cwd: &Path,
    ) -> Result<Option<ResolvedRuntimeProfile>, RuntimeError> {
        self.resolve_profile(selection, cwd).await
    }
    fn supports_profile_config_inheritance(&self) -> bool {
        false
    }
    async fn resolve_profile_effective_config(
        &self,
        _selection: Option<&str>,
        _cwd: &Path,
        overrides: &RuntimeConfigOverrides,
    ) -> Result<RuntimeEffectiveConfig, RuntimeError> {
        Ok(super::adapter_defaults::effective_config(overrides))
    }
    /// Public, secret-free profile metadata for generic selection surfaces.
    async fn profile_catalog(
        &self,
        _cwd: Option<&Path>,
    ) -> Result<Option<super::super::runtime::ProviderProfilesResponse>, RuntimeError> {
        Ok(None)
    }
    /// The built-in profile identity, independent of the workspace's selection.
    fn default_profile_id(&self) -> Option<&'static str> {
        None
    }
    /// The user-selected profile ID, when one has been set.
    fn active_profile_id(&self) -> Result<Option<String>, RuntimeError> {
        Ok(None)
    }
    /// Resolve a persisted profile selection in provider-owned configuration.
    /// `None` requests the provider's current default. Providers without a
    /// profile concept return `Ok(None)`.
    async fn resolve_profile(
        &self,
        _selection: Option<&str>,
        _cwd: &Path,
    ) -> Result<Option<ResolvedRuntimeProfile>, RuntimeError> {
        Ok(None)
    }
    /// Encode an attachment at the provider transport boundary.
    fn prompt_attachment_block(&self, attachment: &super::RuntimePromptAttachment<'_>) -> Value {
        super::prompt_attachments::default_prompt_attachment_block(attachment)
    }
    /// Optional scoped opt-in for permission bypass; None leaves provider policy unchanged.
    async fn bypass_permission_opt_in(
        &self,
        _pool: &sqlx::SqlitePool,
        _feature_id: Option<i64>,
        _project_id: Option<i64>,
    ) -> Result<Option<bool>, crate::error::AppError> {
        Ok(None)
    }
    /// Compatibility mirror for the original access-mode field.
    fn legacy_access_mode_wire(&self, _access_mode: Option<&str>) -> Option<String> {
        None
    }

    fn is_valid_resume_session_id(&self, _session_id: &str) -> bool {
        true
    }

    /// Point-in-time rewind/fork support; None reports unsupported.
    fn session_branching(&self) -> Option<&dyn SessionBranching> {
        None
    }

    fn parse_permission_request(&self, _raw: &Value) -> Option<RuntimePermissionRequest> {
        None
    }

    /// Where user permission answers for this runtime are delivered.
    fn permission_response_route(&self) -> RuntimePermissionResponseRoute {
        RuntimePermissionResponseRoute::Session
    }

    /// The next prompt answering a question a runtime since gone asked
    /// (`Ok(None)`: nothing to tell); `None` when only that runtime can take it.
    fn unheld_question_prompt(
        &self,
        _response: &super::permission::RuntimePermissionResponse,
    ) -> Option<Result<Option<String>, RuntimeError>> {
        None
    }

    /// A saved conversation cannot be handed silently to another provider owner.
    fn resume_session_rejection(&self, _session_id: &str) -> Option<String> {
        None
    }

    /// Resolve a resume session ID from the DB-stored runtime_session_id.
    /// The default accepts any string. Override to apply validation (e.g. UUID-only).
    fn resolve_resume_session_id(&self, runtime_session_id: Option<&str>) -> Option<String> {
        runtime_session_id.map(ToOwned::to_owned)
    }

    /// Resolve a newly observed runtime ID that is safe to persist for a later
    /// process. Providers whose resume support is negotiated at runtime can
    /// reject persistence without discarding an already-stored ID that must
    /// fail visibly during the next handshake.
    fn persistable_resume_session_id(&self, runtime_session_id: Option<&str>) -> Option<String> {
        self.resolve_resume_session_id(runtime_session_id)
    }

    /// A turn that failed on provider error `code` may succeed later (lost
    /// connection, server failure), unlike a refused request.
    fn provider_error_is_transient(&self, _code: &str) -> bool {
        false
    }

    /// Startup catalog; shared resolution uses exact model membership.
    fn catalog_entry(&self) -> super::super::runtime::ProviderCatalogEntry;

    /// Canonicalize model aliases against this provider's catalog; default preserves input.
    fn canonicalize_model_id(
        &self,
        model_id: &str,
        _catalog: &[super::super::runtime::ModelCatalogEntry],
    ) -> String {
        model_id.to_string()
    }

    /// Live catalog entry (may fetch from external service). Defaults to static.
    async fn catalog_entry_live(&self) -> super::super::runtime::ProviderCatalogEntry {
        self.catalog_entry()
    }

    /// Live catalog entry scoped to a workspace path. Providers whose catalog
    /// includes project-local data (OpenCode agents, commands, etc.) can
    /// override this without forcing global settings pages to pick a cwd.
    async fn catalog_entry_live_for_cwd(
        &self,
        _cwd: Option<&Path>,
    ) -> super::super::runtime::ProviderCatalogEntry {
        self.catalog_entry_live().await
    }

    /// Live catalog entry with persisted settings and an optional provider profile.
    async fn catalog_entry_live_for_settings(
        &self,
        _read_pool: &sqlx::SqlitePool,
        cwd: Option<&Path>,
        _profile: Option<&str>,
    ) -> Result<super::super::runtime::ProviderCatalogEntry, RuntimeError> {
        Ok(self.catalog_entry_live_for_cwd(cwd).await)
    }

    /// Entry for callers that read only its status and models (availability,
    /// model validation); a provider whose cwd-scoped extras cost a probe
    /// skips them here.
    async fn catalog_entry_live_for_models(
        &self,
        read_pool: &sqlx::SqlitePool,
        cwd: Option<&Path>,
        profile: Option<&str>,
    ) -> Result<super::super::runtime::ProviderCatalogEntry, RuntimeError> {
        self.catalog_entry_live_for_settings(read_pool, cwd, profile)
            .await
    }

    /// Extra models contributed by user configuration (e.g. custom Claude Code
    /// model aliases stored in SQLite). Returned entries are merged into the
    /// adapter's catalog; on id collision the user entry wins.
    async fn extra_models(
        &self,
        _read_pool: &sqlx::SqlitePool,
    ) -> Vec<super::super::runtime::ModelCatalogEntry> {
        Vec::new()
    }

    /// Preferred default model id for this provider.
    ///
    /// Defaults to the static catalog entry so shared callers can stay
    /// provider-neutral. Providers with live catalogs (like Claude Code)
    /// should override this.
    async fn default_model_id(&self) -> Option<String> {
        self.catalog_entry().default_model
    }

    /// Preferred default model id with access to persisted settings.
    async fn default_model_id_for_settings(
        &self,
        _read_pool: &sqlx::SqlitePool,
    ) -> Result<Option<String>, crate::error::AppError> {
        Ok(self.default_model_id().await)
    }

    /// Profile persisted before dispatch so headless launch and UI use the same configuration.
    /// None means this provider has no profile concept.
    fn profile_name_for_new_session(&self) -> Option<String> {
        None
    }

    /// Provider-owned environment for a new host-initiated session.
    fn environment_for_new_session(&self) -> Option<std::collections::HashMap<String, String>> {
        None
    }

    /// Provider-known context window for a given model id, if the provider
    /// can answer synchronously (e.g. opencode exposes this via its server).
    /// Defaults to `None` — callers must fall back to another source
    /// (usually history persisted from prior `result` events).
    async fn context_window_for_model(&self, _model_id: &str) -> Option<u64> {
        None
    }

    /// Whether this adapter knows that `model_id` accepts the supplied
    /// thinking-effort level. `None` means the adapter cannot answer
    /// authoritatively, so callers should preserve existing effort state.
    fn supports_thinking_effort_level(&self, _model_id: &str, _effort: &str) -> Option<bool> {
        None
    }

    /// Whether prompts can be acknowledged when delivered to a live runtime.
    fn supports_prompt_receipts(&self) -> bool {
        false
    }

    /// Keep a pending prompt at its submission position in the transcript.
    /// Its receipt still depends on the provider accepting the prompt.
    fn prompt_receipts_at_submission(&self) -> bool {
        false
    }

    /// Extract an authoritative context window for the current event.
    ///
    /// The default implementation stays provider-neutral by relying only on
    /// normalized metadata/init values. Providers with richer wire formats can
    /// override this and inspect their raw payloads in the adapter layer.
    fn context_window_for_event(
        &self,
        runtime_event: &RuntimeEvent,
        _active_model: Option<&str>,
    ) -> Option<u64> {
        super::adapter_defaults::context_window_for_event(runtime_event)
    }

    /// Called once at startup for background warmup (e.g. starting sidecar processes).
    fn spawn_startup_warmup(&self) {}

    /// Provider config paths copied into a new worktree, relative to the project root.
    fn worktree_config_paths(&self) -> Vec<Cow<'static, str>> {
        Vec::new()
    }

    async fn on_worktree_created(
        &self,
        source_project_path: &Path,
        worktree_path: &Path,
    ) -> Result<(), RuntimeError> {
        super::adapter_defaults::copy_worktree_config(
            &self.catalog_entry().label,
            source_project_path,
            worktree_path,
            &self.worktree_config_paths(),
        )
        .await
    }

    /// The provider's own `/` catalog for `cwd`. The default has none, which
    /// is not an error: the menu still lists host and Cadencr commands. An
    /// `Err` is a failed discovery and is shown to the user.
    async fn runtime_slash_commands(
        &self,
        _cwd: &str,
    ) -> Result<Vec<RuntimeSlashCommand>, RuntimeError> {
        Ok(Vec::new())
    }

    async fn runtime_slash_commands_for_profile(
        &self,
        cwd: &str,
        _profile: Option<&str>,
    ) -> Result<Vec<RuntimeSlashCommand>, RuntimeError> {
        self.runtime_slash_commands(cwd).await
    }

    /// Provider-owned syntax for invoking the normalized command catalog.
    /// Shared UI consumes this policy without branching on provider identity.
    fn prompt_command_policy(&self) -> RuntimePromptCommandPolicy {
        RuntimePromptCommandPolicy::default()
    }

    /// Programmatic handling for a leading-`!` user shell command.
    ///
    /// Defaults to unsupported so future providers cannot accidentally execute
    /// commands without making an explicit adapter-level policy choice.
    fn user_shell_strategy(&self) -> RuntimeUserShellStrategy {
        RuntimeUserShellStrategy::Unsupported
    }

    /// Whether slash-command refresh performs a real re-resolve.
    fn supports_runtime_slash_command_refresh(&self) -> bool {
        false
    }

    /// Force a fresh re-resolve of the slash-command catalog.
    async fn refresh_runtime_slash_commands(
        &self,
        _cwd: &str,
    ) -> Result<Vec<RuntimeSlashCommand>, RuntimeError> {
        Err(super::adapter_defaults::slash_command_refresh_unsupported())
    }

    fn compaction_strategy(&self) -> Option<RuntimeCompactionStrategy> {
        None
    }

    fn supports_builtin_compact_command(&self) -> bool {
        self.compaction_strategy().is_some()
    }

    /// Terminal command resuming a session outside Cadencr (`{session_id}` placeholder).
    fn resume_command(&self) -> Option<super::super::runtime::ProviderResumeCommand> {
        None
    }

    /// Last-negotiated prompt content capabilities; `None` until observed.
    fn prompt_capabilities(&self) -> Option<super::super::runtime::ProviderPromptCapabilities> {
        None
    }

    /// Whether this provider's CLI can run a permission mode; `mode.set` rejects
    /// the rest (frontend mirror: `lib/provider-modes.ts`). Defaults to none, so
    /// a new provider never silently accepts modes its CLI can't execute.
    fn supports_permission_mode(&self, _mode: &RuntimePermissionMode) -> bool {
        false
    }
    /// Resolve the initial mode before starting the runtime. Connectors with
    /// workspace-specific modes resolve against that workspace's catalog.
    async fn resolve_initial_permission_mode(
        &self,
        _cwd: &Path,
        requested: Option<&str>,
    ) -> Result<Option<RuntimePermissionMode>, RuntimeError> {
        Ok(super::super::permission_modes::supported_or_default_permission_mode(self, requested))
    }

    /// Whether this provider supports the provider-neutral access/autonomy
    /// axis (Default, Full Access, Auto Review). Providers own the concrete
    /// CLI mapping; shared orchestration only persists and transports it.
    fn supports_access_mode(&self, _mode: &RuntimeAccessMode) -> bool {
        false
    }

    /// Workspace setting used as the default for new conversations. Keeping
    /// this on the adapter avoids provider ids and setting keys in shared
    /// session orchestration.
    fn access_mode_setting_key(&self) -> Option<Cow<'static, str>> {
        None
    }

    /// How a live runtime takes an access-mode change.
    fn access_mode_change(&self) -> RuntimeAccessModeChange {
        RuntimeAccessModeChange::Respawn
    }

    async fn configured_access_mode(
        &self,
        read_pool: &sqlx::SqlitePool,
    ) -> Result<Option<RuntimeAccessMode>, crate::error::AppError> {
        let Some(setting_key) = self.access_mode_setting_key() else {
            return Ok(None);
        };
        super::adapter_defaults::configured_access_mode(read_pool, setting_key.as_ref())
            .await
            .map(Some)
    }

    /// Initial mode after `provider.set`; matches the frontend catalog fallback.
    fn default_permission_mode_wire(&self) -> Cow<'static, str> {
        Cow::Borrowed("acceptEdits")
    }

    /// Wire string selected after plan approval; `model` may refine the choice.
    fn post_plan_approval_mode_wire(&self, _model: Option<&str>) -> Cow<'static, str> {
        self.default_permission_mode_wire()
    }

    /// Fallback after the CLI rejects the post-plan mode. `None` propagates
    /// the error. Claude uses this when an advertised auto-capable alias
    /// proves unsupported at runtime.
    fn post_plan_approval_fallback_mode_wire(
        &self,
        _failed_mode_wire: &str,
    ) -> Option<Cow<'static, str>> {
        None
    }

    /// Mode to spawn with instead of the spawn config's when the runtime would
    /// silently ignore it for that model. `None` keeps the requested mode.
    async fn spawn_mode_fallback(&self, _: &RuntimeSpawnConfig) -> Option<RuntimePermissionMode> {
        None
    }

    async fn session_finished(&self, _runtime_session_id: &str) -> bool {
        false
    }

    /// The latest assistant text (possibly empty) once the runtime session
    /// ended, `None` while it runs. Adapters whose drain loop can outrun
    /// streamed text override it so callers recover from that race.
    async fn session_finished_text(&self, runtime_session_id: &str) -> Option<String> {
        self.session_finished(runtime_session_id)
            .await
            .then(String::new)
    }

    async fn spawn(
        &self,
        content: Value,
        config: RuntimeSpawnConfig,
    ) -> Result<Box<dyn AgentRuntimeSession>, RuntimeError>;

    /// Start `config` idle until its first prompt (`start_first_prompt`),
    /// sending nothing to the model before it. The host may close it unused:
    /// `None` when the provider cannot start promptless, or when a session
    /// closed unused would stay in the agent's history. A first prompt also
    /// uses it to start the runtime while its checkpoint is taken.
    async fn prewarm(
        &self,
        _config: RuntimeSpawnConfig,
    ) -> Option<Result<Box<dyn AgentRuntimeSession>, RuntimeError>> {
        None
    }
}

#[cfg(test)]
mod tests {
    use async_trait::async_trait;
    use serde_json::json;
    use tokio::sync::RwLock;

    use super::super::config::{RuntimeConfigOverrides, RuntimeSpawnConfig};
    use super::super::error::RuntimeError;
    use super::super::permission::RuntimePermissionResponseRoute;
    use super::super::session::test_support::DummySession;
    use super::super::session::AgentRuntimeSession;
    use super::super::user_shell::RuntimeUserShellStrategy;
    use super::AgentRuntimeAdapter;

    struct DummyAdapter;

    #[async_trait]
    impl AgentRuntimeAdapter for DummyAdapter {
        fn catalog_entry(&self) -> crate::domain::agents::runtime::ProviderCatalogEntry {
            crate::domain::agents::runtime::ProviderCatalogEntry {
                id: "dummy".to_string(),
                label: "Dummy".to_string(),
                icon_data: None,
                status: crate::domain::agents::runtime::ProviderStatus::Available,
                status_message: None,
                refresh_error: None,
                models: vec![],
                modes: vec![],
                access_modes: vec![],
                default_model: None,
            }
        }

        async fn spawn(
            &self,
            _content: serde_json::Value,
            _config: RuntimeSpawnConfig,
        ) -> Result<Box<dyn AgentRuntimeSession>, RuntimeError> {
            Ok(Box::new(DummySession))
        }
    }

    #[tokio::test]
    async fn adapter_defaults_are_provider_neutral() {
        let adapter = DummyAdapter;
        assert!(adapter.is_valid_resume_session_id("anything"));
        assert_eq!(
            adapter.persistable_resume_session_id(Some("anything")),
            Some("anything".to_string())
        );
        assert!(adapter
            .parse_permission_request(&json!({"type": "none"}))
            .is_none());
        assert!(!adapter.supports_prompt_receipts());
        assert!(!adapter.prompt_receipts_at_submission());
        assert_eq!(
            adapter.permission_response_route(),
            RuntimePermissionResponseRoute::Session
        );
        assert_eq!(adapter.legacy_access_mode_wire(Some("fullAccess")), None);
        let pool = sqlx::SqlitePool::connect("sqlite::memory:").await.unwrap();
        assert_eq!(
            adapter
                .bypass_permission_opt_in(&pool, Some(1), None)
                .await
                .unwrap(),
            None
        );
        assert_eq!(adapter.profile_name_for_new_session(), None);
        assert_eq!(adapter.environment_for_new_session(), None);
        assert_eq!(
            adapter.user_shell_strategy(),
            RuntimeUserShellStrategy::Unsupported
        );
        let overrides = RuntimeConfigOverrides {
            model: Some("m".into()),
            thinking_effort: Some("high".into()),
            ..Default::default()
        };
        let effective = adapter
            .resolve_profile_effective_config(None, std::path::Path::new("/"), &overrides)
            .await
            .unwrap();
        assert_eq!(effective.model.as_deref(), Some("m"));
        assert_eq!(effective.thinking_effort.as_deref(), Some("high"));
        assert!(!effective.fast_mode, "fast mode is off unless overridden");
        let refresh = adapter.refresh_runtime_slash_commands("/").await;
        assert!(refresh.unwrap_err().to_string().contains("not supported"));

        let spawned = adapter
            .spawn(serde_json::Value::Null, RuntimeSpawnConfig::default())
            .await
            .expect("spawn should succeed");
        let query = RwLock::new(spawned);
        assert_eq!(
            query.read().await.session_id().await.as_deref(),
            Some("dummy")
        );
    }

    struct FinishedAdapter;

    #[async_trait]
    impl AgentRuntimeAdapter for FinishedAdapter {
        fn catalog_entry(&self) -> crate::domain::agents::runtime::ProviderCatalogEntry {
            DummyAdapter.catalog_entry()
        }

        async fn spawn(
            &self,
            _content: serde_json::Value,
            _config: RuntimeSpawnConfig,
        ) -> Result<Box<dyn AgentRuntimeSession>, RuntimeError> {
            Ok(Box::new(DummySession))
        }

        async fn session_finished(&self, _runtime_session_id: &str) -> bool {
            true
        }
    }

    #[tokio::test]
    async fn session_finished_text_default_returns_empty_when_finished() {
        // Default delegate: `Some("")` when finished (drain still exits via
        // the reconciler), `None` otherwise (drain keeps polling).
        assert_eq!(
            FinishedAdapter.session_finished_text("sid").await,
            Some(String::new())
        );
        assert_eq!(DummyAdapter.session_finished_text("sid").await, None);
    }
}
