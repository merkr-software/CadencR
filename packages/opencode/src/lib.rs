//! OpenCode runtime adapter for 1.x ACP with side channel and 2.x stdio ACP.

#![cfg_attr(
    not(test),
    deny(clippy::let_underscore_must_use, clippy::unused_result_ok)
)]

mod acp;
mod agents;
mod branching;
mod catalog;
mod commands;
pub mod history;
pub mod host;
mod mcp_tool_names;
pub mod model_refs;
mod permissions;
mod prompt_attachments;
mod questions;
mod runtime_error;
mod stream_synthesizer;
mod tool_names;
mod worktree_config;
use async_trait::async_trait;
use opencode_sdk_rs::OpenCodeGeneration;
use serde_json::Value;
use std::borrow::Cow;

use cadencr_agent_api::adapter::{
    static_config_paths, AgentRuntimeAdapter, AgentRuntimeSession, RuntimeCompactionStrategy,
    RuntimeError, RuntimePermissionRequest, RuntimePromptCommandPlacement,
    RuntimePromptCommandPolicy, RuntimeSkillReferenceTrigger, RuntimeSlashCommand,
    RuntimeSpawnConfig, RuntimeUserShellStrategy,
};

pub use agents::{agent_name_from_mode_id, mode_id_for_agent};
pub use opencode_sdk_rs::{opencode_discovery_spec, set_binary_override};

pub struct OpenCodeAdapter;

pub const PROVIDER_ID: &str = "opencode";

fn normalize_resume_session_id(session_id: &str) -> Option<&str> {
    let trimmed = session_id.trim();
    (!trimmed.is_empty()).then_some(trimmed)
}

#[async_trait]
impl AgentRuntimeAdapter for OpenCodeAdapter {
    fn prompt_attachment_block(
        &self,
        attachment: &cadencr_agent_api::adapter::RuntimePromptAttachment<'_>,
    ) -> Value {
        prompt_attachments::attachment_block(attachment)
    }

    fn user_shell_strategy(&self) -> RuntimeUserShellStrategy {
        // 2.x keeps its server private: the native shell route is out of reach,
        // so Cadencr runs the command and hands the record to the next prompt.
        if opencode_sdk_rs::cached_generation().is_some_and(OpenCodeGeneration::is_v2) {
            return RuntimeUserShellStrategy::CadencrManaged;
        }
        RuntimeUserShellStrategy::ProviderNative
    }

    fn prompt_command_policy(&self) -> RuntimePromptCommandPolicy {
        RuntimePromptCommandPolicy {
            slash_command_placement: RuntimePromptCommandPlacement::PromptStart,
            skill_reference_trigger: RuntimeSkillReferenceTrigger::Slash,
            user_shell: true,
        }
    }

    fn session_branching(&self) -> Option<&dyn cadencr_agent_api::adapter::SessionBranching> {
        Some(&branching::OPENCODE_SESSION_BRANCHING)
    }

    fn conversation_history(
        &self,
    ) -> Option<&dyn cadencr_agent_api::adapter::ConversationHistorySource> {
        host::host().conversation_history
    }

    fn is_valid_resume_session_id(&self, session_id: &str) -> bool {
        normalize_resume_session_id(session_id).is_some()
    }

    fn resolve_resume_session_id(&self, runtime_session_id: Option<&str>) -> Option<String> {
        runtime_session_id
            .and_then(normalize_resume_session_id)
            .map(str::to_owned)
    }

    fn parse_permission_request(&self, raw: &Value) -> Option<RuntimePermissionRequest> {
        permissions::parse_permission_request(raw)
    }

    fn catalog_entry(&self) -> cadencr_agent_api::adapter::catalog::ProviderCatalogEntry {
        catalog::catalog_entry()
    }

    async fn catalog_entry_live(
        &self,
    ) -> cadencr_agent_api::adapter::catalog::ProviderCatalogEntry {
        catalog::catalog_entry_live().await
    }

    async fn catalog_entry_live_for_cwd(
        &self,
        cwd: Option<&std::path::Path>,
    ) -> cadencr_agent_api::adapter::catalog::ProviderCatalogEntry {
        let mut entry = catalog::catalog_entry_live().await;
        if entry.status == cadencr_agent_api::adapter::catalog::ProviderStatus::Available {
            if let Some(cwd) = cwd {
                entry.modes = agents::primary_agent_modes(cwd).await;
            }
        }
        entry
    }

    /// Status and models need no project agent list (`opencode agent list`).
    async fn model_snapshot(
        &self,
        _cwd: Option<&std::path::Path>,
        _profile: Option<&str>,
    ) -> Result<cadencr_agent_api::adapter::CatalogSnapshot, RuntimeError> {
        Ok(cadencr_agent_api::adapter::CatalogSnapshot {
            entry: self.catalog_entry_live().await,
            capabilities: Some(self.provider_capabilities()),
            prompt_capabilities: None,
        })
    }

    async fn context_window_for_model(&self, model_id: &str) -> Option<u64> {
        catalog::context_window_for_model(model_id).await
    }

    fn supports_thinking_effort_level(&self, model_id: &str, effort: &str) -> Option<bool> {
        // 2.x negotiates effort per model over ACP (its `effort` option lists
        // the model's variants); only the 1.x name table is known up front.
        if opencode_sdk_rs::cached_generation().is_some_and(OpenCodeGeneration::is_v2) {
            return None;
        }
        Some(catalog::supports_effort_level_for_model_ref(
            model_id, effort,
        ))
    }

    async fn default_model_id(&self) -> Result<Option<String>, RuntimeError> {
        Ok(catalog::default_model_id().await)
    }

    fn spawn_startup_warmup(&self) {
        // Warm the live catalog cache off the request path. The probe
        // runs a short-lived `opencode models --verbose`; running it at
        // startup means the first FE provider-picker render hits a
        // populated cache instead of waiting on a fresh probe.
        tokio::spawn(async {
            let _ = catalog::catalog_entry_live().await;
        });
    }

    fn worktree_config_paths(&self) -> Vec<Cow<'static, str>> {
        static_config_paths(worktree_config::CONFIG_PATHS)
    }

    async fn runtime_slash_commands(
        &self,
        cwd: &str,
    ) -> Result<Vec<RuntimeSlashCommand>, RuntimeError> {
        // ACP-first: `opencode acp` pushes its slash-command catalog
        // (built-ins + project-local) over `available_commands_update`.
        // The runtime mirrors each push into `commands::snapshots::record_snapshot`
        // via `OpenCodeAcpAdapter::record_available_commands`. Here we
        // read the latest snapshot for `cwd` — the synchronous fast
        // path. A fresh probe is triggered separately by the WS
        // handler via `refresh_runtime_slash_commands` so the FE gets
        // instant cached feedback plus a live update when the probe
        // finishes.
        commands::runtime_slash_commands(cwd).await
    }

    fn supports_runtime_slash_command_refresh(&self) -> bool {
        true
    }

    async fn refresh_runtime_slash_commands(
        &self,
        cwd: &str,
    ) -> Result<Vec<RuntimeSlashCommand>, RuntimeError> {
        // Spawn an ephemeral `opencode acp` probe, run the handshake,
        // wait for the first `available_commands_update` push, snapshot
        // it, and reap. Single-flighted per cwd so concurrent `/`
        // triggers share one probe.
        commands::refresh_via_acp(cwd).await
    }

    fn resume_command(&self) -> Option<cadencr_agent_api::adapter::catalog::ProviderResumeCommand> {
        Some(
            cadencr_agent_api::adapter::catalog::ProviderResumeCommand::new(
                "opencode",
                &["--session", "{session_id}"],
            ),
        )
    }

    fn compaction_strategy(&self) -> Option<RuntimeCompactionStrategy> {
        // ACP subprocess is session-scoped and there's no spec'd way to
        // replay a summary back into it, so SummaryReplay would silently
        // lose context. Use LiveRuntime, which relies on the agent's own
        // context-window tracking (surfaced via the `usage_update`
        // notification → `RuntimeEventMetadata.context_window`).
        Some(RuntimeCompactionStrategy::LiveRuntime)
    }

    fn provider_capabilities(&self) -> cadencr_agent_api::adapter::RuntimeCapabilities {
        use cadencr_agent_api::adapter::{PermissionModes, PromptReceipts, RuntimeCapabilities};
        RuntimeCapabilities {
            permissions: PermissionModes::Fixed(|mode| {
                // OpenCode primary agents are `build` (default/acceptEdits) and `plan`.
                // Auto / Bypass / DontAsk have no equivalent.
                use cadencr_agent_api::adapter::RuntimePermissionMode;
                matches!(
                    mode,
                    RuntimePermissionMode::Default
                        | RuntimePermissionMode::AcceptEdits
                        | RuntimePermissionMode::Plan
                        | RuntimePermissionMode::OpenCodeAgent(_)
                )
            }),
            receipts: PromptReceipts::OnDelivery,
            ..Default::default()
        }
    }

    async fn spawn(
        &self,
        content: Value,
        config: RuntimeSpawnConfig,
    ) -> Result<Box<dyn AgentRuntimeSession>, RuntimeError> {
        acp::spawn_acp_session(content, config).await
    }

    async fn prewarm(
        &self,
        config: RuntimeSpawnConfig,
    ) -> Option<Result<Box<dyn AgentRuntimeSession>, RuntimeError>> {
        acp::prewarm_acp_session(config).await
    }
}

/// The CLI generation determines which release the host checks.
pub async fn update_package() -> &'static str {
    // The installed version check reports a CLI that cannot be resolved;
    // the release line then defaults to 1.x.
    let generation = opencode_sdk_rs::resolve_installation()
        .await
        .map_or(OpenCodeGeneration::V1, |installation| {
            installation.generation
        });
    match generation {
        OpenCodeGeneration::V2 => "@opencode/cli",
        OpenCodeGeneration::V1 => "opencode-ai",
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::OpenCodeAdapter;
    use cadencr_agent_api::adapter::{AgentRuntimeAdapter, RuntimeUserShellStrategy};

    #[test]
    fn delegates_user_shell_to_opencode() {
        assert_eq!(
            OpenCodeAdapter.user_shell_strategy(),
            RuntimeUserShellStrategy::ProviderNative
        );
    }

    #[test]
    fn acp_reuses_non_empty_resume_session_ids() {
        let adapter = OpenCodeAdapter;
        assert!(adapter.is_valid_resume_session_id("ses_stale"));
        assert!(adapter.provider_capabilities().receipts.supported());
        assert_eq!(
            adapter.resolve_resume_session_id(Some("  ses_stale  ")),
            Some("ses_stale".to_string())
        );
        assert_eq!(adapter.resolve_resume_session_id(Some("   ")), None);
    }

    #[test]
    fn adapter_parses_acp_permission_request() {
        let adapter = OpenCodeAdapter;
        let parsed = adapter
            .parse_permission_request(&json!({
                "type": "acp_permission_request",
                "request_id": "req-1",
                "tool_name": "Read",
                "tool_input": { "filePath": "README.md" },
                "description": "Read file"
            }))
            .expect("expected permission request");

        assert_eq!(parsed.request_id, "req-1");
        assert_eq!(parsed.tool_name, "Read");
        assert_eq!(parsed.tool_input, json!({ "filePath": "README.md" }));
        assert_eq!(parsed.description.as_deref(), Some("Read file"));
        assert_eq!(parsed.pattern, None);
        assert_eq!(parsed.preview.as_deref(), Some("README.md"));
        assert_eq!(parsed.options.len(), 3);
    }

    #[test]
    fn adapter_ignores_non_permission_events() {
        let adapter = OpenCodeAdapter;
        assert!(adapter
            .parse_permission_request(&json!({ "type": "other_event" }))
            .is_none());
    }

    #[test]
    fn advertises_session_branching_capability() {
        let adapter = OpenCodeAdapter;
        assert!(adapter.session_branching().is_some());
    }
}
