#[async_trait]
impl AgentRuntimeAdapter for CodexAdapter {
    fn prompt_attachment_block(&self, attachment: &adapter::RuntimePromptAttachment<'_>) -> Value {
        prompt_attachments::attachment_block(attachment)
    }

    async fn resolve_profile_for_selection(
        &self,
        selection: Option<&str>,
        _cwd: &std::path::Path,
    ) -> Result<Option<ResolvedRuntimeProfile>, RuntimeError> {
        self.profiles.resolve(selection).map(Some)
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
        profile_runtime::resolved_effective_config(self.profiles, selection, cwd, overrides).await
    }
    async fn profile_catalog(
        &self,
        _cwd: Option<&std::path::Path>,
    ) -> Result<Option<catalog::ProviderProfilesResponse>, RuntimeError> {
        self.profiles.catalog().map(Some)
    }

    fn default_profile_id(&self) -> Option<&'static str> {
        Some("default")
    }

    fn active_profile_id(&self) -> Result<Option<String>, RuntimeError> {
        self.profiles.active_id()
    }

    async fn resolve_profile(
        &self,
        selection: Option<&str>,
        cwd: &std::path::Path,
    ) -> Result<Option<ResolvedRuntimeProfile>, RuntimeError> {
        profile_runtime::resolve_profile(self.profiles, selection, cwd)
            .await
            .map(Some)
    }

    async fn catalog_entry_live_for_profile(
        &self,
        cwd: Option<&std::path::Path>,
        profile: Option<&str>,
    ) -> Result<ProviderCatalogEntry, RuntimeError> {
        profile_runtime::catalog_for_profile(self.profiles, profile, cwd).await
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

    fn session_branching(&self) -> Option<&dyn adapter::SessionBranching> {
        Some(self)
    }

    fn conversation_history(&self) -> Option<&dyn adapter::ConversationHistorySource> {
        self.host.conversation_history
    }

    fn quota(&self) -> Option<&dyn adapter::QuotaSource> {
        Some(self)
    }

    fn goals(&self) -> Option<&dyn adapter::GoalSource> {
        Some(self)
    }

    fn parse_permission_request(&self, raw: &Value) -> Option<RuntimePermissionRequest> {
        permissions::parse_permission_request(raw)
    }

    /// Codex never waits on its questions: an answer to one asked before
    /// this runtime existed is ordinary input, rebuilt from the echoed form.
    fn unheld_question_prompt(
        &self,
        response: &adapter::RuntimePermissionResponse,
    ) -> Option<Result<Option<String>, RuntimeError>> {
        Some(async_questions::unheld_answer_prompt(response))
    }

    fn catalog_entry(&self) -> ProviderCatalogEntry {
        unavailable_catalog("Codex availability has not been checked yet")
    }

    async fn catalog_entry_live(&self) -> ProviderCatalogEntry {
        live_catalog(self.profiles).await
    }

    async fn default_model_id(&self) -> Result<Option<String>, RuntimeError> {
        Ok(live_catalog(self.profiles).await.default_model)
    }

    fn spawn_startup_warmup(&self) {
        let profiles = self.profiles;
        tokio::spawn(async move {
            let _ = live_catalog(profiles).await;
        });
    }

    fn worktree_config_paths(&self) -> Vec<Cow<'static, str>> {
        static_config_paths(worktree_config::CONFIG_PATHS)
    }

    fn imported_tool_name(&self, name: &str, namespace: Option<&str>) -> String {
        raw_tool_names::normalized_function_name(name, namespace)
    }

    fn builtin_slash_commands(&self) -> Vec<RuntimeSlashCommand> {
        commands::builtin_commands()
    }

    async fn runtime_slash_commands(
        &self,
        cwd: &str,
    ) -> Result<Vec<RuntimeSlashCommand>, RuntimeError> {
        commands::runtime_slash_commands(self, cwd, None).await
    }

    async fn runtime_slash_commands_for_profile(
        &self,
        cwd: &str,
        profile: Option<&str>,
    ) -> Result<Vec<RuntimeSlashCommand>, RuntimeError> {
        commands::runtime_slash_commands(self, cwd, profile).await
    }

    fn resume_command(&self) -> Option<catalog::ProviderResumeCommand> {
        Some(catalog::ProviderResumeCommand::new(
            "codex",
            &["resume", "{session_id}"],
        ))
    }

    fn compaction_strategy(&self) -> Option<RuntimeCompactionStrategy> {
        Some(RuntimeCompactionStrategy::LiveRuntime)
    }

    fn provider_capabilities(&self) -> adapter::RuntimeCapabilities {
        use adapter::{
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
                        // Read-only sandbox, no approval to wait for.
                        | RuntimePermissionMode::Ask
                        | RuntimePermissionMode::BypassPermissions
                )
            }),
            receipts: PromptReceipts::OnDelivery,
            default_mode: Cow::Borrowed("default"),
            sandboxed_ask: true,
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

    fn legacy_access_mode(&self) -> Option<adapter::LegacyAccessMode> {
        Some(adapter::LegacyAccessMode {
            setting_key: "codex_permission_mode",
            resolve: model::spawn_access_mode,
        })
    }

    async fn spawn(
        &self,
        content: Value,
        config: RuntimeSpawnConfig,
    ) -> Result<Box<dyn AgentRuntimeSession>, RuntimeError> {
        let session =
            runtime_start::start_session(self, config, ThreadStart::Now(content)).await?;
        Ok(Box::new(session))
    }

    /// The app-server only, initialized and configured: its thread opens at
    /// the first input, as opening it sends Codex's warmup request to the model.
    async fn prewarm(
        &self,
        config: RuntimeSpawnConfig,
    ) -> Option<Result<Box<dyn AgentRuntimeSession>, RuntimeError>> {
        let session =
            runtime_start::start_session(self, config, ThreadStart::AtFirstInput).await;
        Some(session.map(|session| Box::new(session) as Box<dyn AgentRuntimeSession>))
    }
}
