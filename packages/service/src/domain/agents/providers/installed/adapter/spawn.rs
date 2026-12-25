//! Starting the provider executable's ACP runtime.

use std::ffi::OsString;
use std::sync::Arc;

use serde_json::Value;

use crate::domain::agents::acp::runtime::{spawn_acp_runtime_session, AcpRuntimeSpawnArgs};
use crate::domain::agents::acp::{AcpClientInfo, AcpStderrPolicy};
use crate::domain::agents::adapter::{AgentRuntimeSession, RuntimeError, RuntimeSpawnConfig};

use super::super::hooks::InstalledAcpHooks;
use super::super::provider_command::{prepare_provider_command, PreparedProviderCommand};
use super::GenericAcpAdapter;

impl GenericAcpAdapter {
    /// Exec the program directly with its argument vector.
    ///
    /// This is a deliberate divergence from the built-in ACP adapters, which
    /// launch through `cli_discovery::login_shell_exec_command` (`$SHELL -l -c
    /// "exec …"`). `BOUNDARIES.md` Phase 8 requires that marketplace data never
    /// be interpolated into a shell command, and a descriptor is marketplace
    /// data; the service already hydrates its own environment from the login
    /// shell at startup (`shared::login_env`), so the child still inherits a
    /// terminal-like `PATH` without a shell in between. Do not "fix" this to
    /// match the built-ins.
    pub(super) async fn start_runtime(
        &self,
        content: Value,
        mut config: RuntimeSpawnConfig,
    ) -> Result<Box<dyn AgentRuntimeSession>, RuntimeError> {
        let scope = self.session_scope.as_ref().map_err(RuntimeError::new)?;
        if let (Some(scope), Some(persisted)) = (scope, config.resume_session_id.as_deref()) {
            config.resume_session_id = Some(scope.native(persisted).map_err(RuntimeError::new)?);
        }
        let executable = self.installation.launchable().map_err(RuntimeError::new)?;
        if config.cwd.as_os_str().is_empty() {
            return Err(RuntimeError::new(
                "an ACP session needs a workspace directory",
            ));
        }
        let selected_model = config.model.as_mut().ok_or_else(|| {
            RuntimeError::new("installed providers require an explicit model before session start")
        })?;
        let discovered = self.request_models(&config.cwd).await?;
        if selected_model == crate::domain::agents::runtime::DEFERRED_DEFAULT {
            selected_model.clone_from(&discovered.default_model);
        }
        // An offline restore can carry a legacy seed for a provider that has
        // never mapped modes. All other restored selections must still exist
        // at spawn. A fresh spawn (validate_restored_permission_mode = false,
        // e.g. auto-naming) falls back to the provider default when the
        // requested mode is not mapped: apply_initial_permission_mode would
        // have no-opped on it anyway.
        if config.validate_restored_permission_mode {
            if discovered.modes.primary_mode().is_none() {
                config.permission_mode = None;
            } else if config
                .permission_mode
                .as_ref()
                .is_none_or(|mode| discovered.modes.mode_for(mode).is_none())
            {
                return Err(RuntimeError::new(
                    "saved permission mode is unavailable in this workspace; choose an available mode and resend",
                ));
            }
        } else if config
            .permission_mode
            .as_ref()
            .is_some_and(|mode| discovered.modes.mode_for(mode).is_none())
        {
            config.permission_mode = None;
        }
        if config
            .access_mode
            .as_ref()
            .is_some_and(|mode| discovered.modes.access_mode_for(mode).is_none())
        {
            return Err(RuntimeError::new(
                "selected access mode is unavailable in this workspace; choose an available mode and resend",
            ));
        }
        if !discovered
            .models
            .iter()
            .any(|model| model.id == *selected_model)
        {
            return Err(RuntimeError::new(format!(
                "selected model `{selected_model}` is not in the provider's current model catalog"
            )));
        }
        let integration = self
            .host_integration
            .ensure_loaded(&self.installation)
            .await;
        let hooks = InstalledAcpHooks::builder()
            .model_config_id(discovered.config_id.clone())
            .modes(Arc::new(discovered.modes.clone()))
            .maybe_compact_command(integration.compact_command.clone())
            .exclude_launcher_ports(integration.exclude_launcher_ports)
            .prompt_capabilities(discovered.prompt_capabilities.clone())
            .slash_commands(self.slash_commands())
            .subagent_tool_names(self.installation.agent().subagent_tool_names.clone())
            .build();
        let args = [
            OsString::from("run"),
            OsString::from("--protocol"),
            OsString::from("acp-v1"),
        ];
        let child_session = crate::domain::agents::process_sessions::for_runtime(&config);
        // A third-party agent's stderr is logged bounded, its profile's values
        // masked: the crash cause it gives is otherwise lost.
        let stderr_policy = AcpStderrPolicy::Redacted {
            provider: self.installation.provider_id().to_string(),
            secrets: crate::shared::cli_stderr::secret_values(
                config
                    .env
                    .iter()
                    .flat_map(|env| env.values().map(String::as_str)),
            ),
        };
        let PreparedProviderCommand {
            command,
            process_tree_policy,
        } = prepare_provider_command(
            executable,
            &args,
            &config.cwd,
            config.env.as_ref(),
            child_session.as_ref(),
        )
        .await
        .map_err(|error| {
            RuntimeError::new(format!(
                "could not prepare installed provider runtime: {error}"
            ))
        })?;
        spawn_acp_runtime_session(AcpRuntimeSpawnArgs {
            command,
            child_session,
            spawn_guard: None,
            client_info: AcpClientInfo::default(),
            stderr_policy,
            process_tree_policy,
            config,
            initial_content: content,
            // Context window is reported by the agent through `usage_update`;
            // there is nothing to pre-seed it from.
            context_window: None,
            hooks: Arc::new(hooks),
            wire_transform: None,
        })
        .await
    }
}
