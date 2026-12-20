use super::profile_read_error;

#[async_trait]
impl AgentRuntimeAdapter for CodexAdapter {
    fn prompt_attachment_block(&self, attachment: &super::adapter::RuntimePromptAttachment<'_>) -> Value {
        prompt_attachments::attachment_block(attachment)
    }
    fn legacy_access_mode_wire(&self, access_mode: Option<&str>) -> Option<String> { access_mode.map(ToOwned::to_owned) }

    async fn resolve_profile_for_selection(
        &self,
        selection: Option<&str>,
        _cwd: &std::path::Path,
    ) -> Result<Option<ResolvedRuntimeProfile>, RuntimeError> {
        profile_runtime::resolve_profile_for_selection(selection).map(Some)
    }
    fn supports_profile_config_inheritance(&self) -> bool {
        true
    }
    async fn resolve_profile_effective_config(
        &self,
        selection: Option<&str>,
        cwd: &std::path::Path,
        overrides: &RuntimeConfigOverrides,
    ) -> Result<RuntimeEffectiveConfig, RuntimeError> {
        profile_runtime::resolved_effective_config(selection, cwd, overrides).await
    }
    async fn profile_catalog(
        &self,
        _cwd: Option<&std::path::Path>,
    ) -> Result<Option<super::runtime::ProviderProfilesResponse>, RuntimeError> {
        profile_runtime::profile_catalog().map(Some)
    }

    fn default_profile_id(&self) -> Option<&'static str> {
        Some("default")
    }

    fn active_profile_id(&self) -> Result<Option<String>, RuntimeError> {
        profiles::active_id().map_err(profile_read_error)
    }

    async fn resolve_profile(
        &self,
        selection: Option<&str>,
        cwd: &std::path::Path,
    ) -> Result<Option<ResolvedRuntimeProfile>, RuntimeError> {
        profile_runtime::resolve_profile(selection, cwd)
            .await
            .map(Some)
    }

    async fn catalog_entry_live_for_profile(
        &self,
        cwd: Option<&std::path::Path>,
        profile: Option<&str>,
    ) -> Result<ProviderCatalogEntry, RuntimeError> {
        profile_runtime::catalog_for_profile(profile, cwd).await
    }

    fn user_shell_strategy(&self) -> RuntimeUserShellStrategy {
        RuntimeUserShellStrategy::ProviderNative
    }

    fn prompt_command_policy(&self) -> RuntimePromptCommandPolicy {
        RuntimePromptCommandPolicy {
            slash_command_placement: RuntimePromptCommandPlacement::PromptStart,
            skill_reference_trigger: RuntimeSkillReferenceTrigger::Dollar,
            user_shell: true,
        }
    }

    fn session_branching(&self) -> Option<&dyn super::adapter::SessionBranching> {
        Some(&branching::CODEX_SESSION_BRANCHING)
    }

    fn parse_permission_request(&self, raw: &Value) -> Option<RuntimePermissionRequest> {
        permissions::parse_permission_request(raw)
    }

    /// Codex never waits on its questions: an answer to one asked before
    /// this runtime existed is ordinary input, rebuilt from the echoed form.
    fn unheld_question_prompt(
        &self,
        response: &super::adapter::RuntimePermissionResponse,
    ) -> Option<Result<Option<String>, RuntimeError>> {
        Some(async_questions::unheld_answer_prompt(response))
    }

    fn catalog_entry(&self) -> ProviderCatalogEntry {
        unavailable_catalog("Codex availability has not been checked yet")
    }

    async fn catalog_entry_live(&self) -> ProviderCatalogEntry {
        live_catalog().await
    }

    async fn default_model_id(&self) -> Result<Option<String>, RuntimeError> {
        Ok(live_catalog().await.default_model)
    }

    fn spawn_startup_warmup(&self) {
        tokio::spawn(async {
            let _ = live_catalog().await;
        });
    }

    fn worktree_config_paths(&self) -> Vec<Cow<'static, str>> {
        static_config_paths(worktree_config::CONFIG_PATHS)
    }

    async fn runtime_slash_commands(
        &self,
        cwd: &str,
    ) -> Result<Vec<RuntimeSlashCommand>, RuntimeError> {
        commands::runtime_slash_commands(cwd, None).await
    }

    async fn runtime_slash_commands_for_profile(
        &self,
        cwd: &str,
        profile: Option<&str>,
    ) -> Result<Vec<RuntimeSlashCommand>, RuntimeError> {
        commands::runtime_slash_commands(cwd, profile).await
    }

    fn resume_command(&self) -> Option<crate::domain::agents::runtime::ProviderResumeCommand> {
        Some(crate::domain::agents::runtime::ProviderResumeCommand::new(
            "codex",
            &["resume", "{session_id}"],
        ))
    }

    fn compaction_strategy(&self) -> Option<RuntimeCompactionStrategy> {
        Some(RuntimeCompactionStrategy::LiveRuntime)
    }

    fn provider_capabilities(&self) -> crate::domain::agents::adapter::RuntimeCapabilities {
        use crate::domain::agents::adapter::{
            AccessModes, PermissionModes, PromptReceipts, RuntimeAccessModeChange,
            RuntimeCapabilities, RuntimePermissionMode,
        };
        RuntimeCapabilities {
            permissions: PermissionModes::Fixed(|mode| {
                matches!(
                    mode,
                    RuntimePermissionMode::Default
                        | RuntimePermissionMode::AcceptEdits
                        | RuntimePermissionMode::Plan
                        | RuntimePermissionMode::BypassPermissions
                )
            }),
            receipts: PromptReceipts::OnDelivery,
            default_mode: Cow::Borrowed("default"),
            // Adopt live, then relaunch with the matching sandbox.
            access: Some(AccessModes {
                supported: Cow::Borrowed(&[
                    RuntimeAccessMode::Default,
                    RuntimeAccessMode::FullAccess,
                    RuntimeAccessMode::AutoReview,
                ]),
                change: RuntimeAccessModeChange::LiveThenRespawn,
            }),
        }
    }

    fn access_mode_setting_key(&self) -> Option<Cow<'static, str>> {
        Some(Cow::Borrowed(self::model::ACCESS_MODE_SETTING_KEY))
    }

    async fn spawn(
        &self,
        content: Value,
        config: RuntimeSpawnConfig,
    ) -> Result<Box<dyn AgentRuntimeSession>, RuntimeError> {
        let session = runtime_start::start_session(config, ThreadStart::Now(content)).await?;
        Ok(Box::new(session))
    }

    /// The app-server only, initialized and configured: its thread opens at
    /// the first input, as opening it sends Codex's warmup request to the model.
    async fn prewarm(
        &self,
        config: RuntimeSpawnConfig,
    ) -> Option<Result<Box<dyn AgentRuntimeSession>, RuntimeError>> {
        let session = runtime_start::start_session(config, ThreadStart::AtFirstInput).await;
        Some(session.map(|session| Box::new(session) as Box<dyn AgentRuntimeSession>))
    }
}
