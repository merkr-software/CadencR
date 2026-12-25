use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use super::adapter::ReadOnlyGuarantee;

pub(crate) use super::adapter::catalog::DEFERRED_DEFAULT;
pub use super::adapter::catalog::{
    ModelCatalogEntry, ProviderCatalogEntry, ProviderModeAccent, ProviderModeCatalogEntry,
    ProviderProfileEntry, ProviderProfilesResponse, ProviderPromptCapabilities,
    ProviderResumeCommand, ProviderStatus,
};

pub const AGENT_TYPES: &[&str] = &["session", "auto_name"];

/// Opening of every naming request. Importers match it to recognise (and skip)
/// Cadencr's own naming sessions — the system prompt is user-editable, so it
/// cannot serve as that marker.
pub const AUTO_NAME_USER_PROMPT_PREFIX: &str = "Now name this session. User's first message:";

#[cfg(test)]
pub const DEFAULT_PROVIDER: &str = crate::domain::agents::claude_code::PROVIDER_ID;

/// How a provider became available to this Cadencr process.
///
/// This is host-owned metadata rather than an ACP capability: installed agents
/// cannot claim to be built-ins in their descriptor or handshake.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ProviderOrigin {
    BuiltIn,
    InstalledLocal,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct AgentCatalogResponse {
    pub default_provider: String,
    pub providers: Vec<ProviderCatalogResponseEntry>,
}

/// A runtime catalog entry plus the host-owned source of its registration.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct ProviderCatalogResponseEntry {
    #[serde(flatten)]
    pub provider: ProviderCatalogEntry,
    pub origin: ProviderOrigin,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub profile_capability: Option<ProviderProfileCapability>,
    /// A prompt sent while the agent works is delivered into the running turn
    /// and acknowledged (steering). When false the composer queues it for
    /// after the turn instead of promising a steer it can't confirm.
    #[serde(default)]
    pub steering_acknowledged: bool,
    /// `/compact` is a session action Cadencr performs (manual compaction
    /// through the live runtime) rather than text the runtime understands.
    #[serde(default)]
    pub compact_action: bool,
    /// Terminal command that resumes a session outside Cadencr.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resume_command: Option<ProviderResumeCommand>,
    /// Prompt content the provider accepts, as last negotiated over ACP
    /// `initialize`. Absent until a runtime has been observed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prompt_capabilities: Option<ProviderPromptCapabilities>,
    /// What holds a session started with `read_only` to reading. Absent when
    /// the provider could not be probed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub read_only: Option<ReadOnlyGuarantee>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct ProviderProfileCapability {
    pub active_profile: String,
    pub default_profile: String,
    pub supports_config_inheritance: bool,
}

impl std::ops::Deref for ProviderCatalogResponseEntry {
    type Target = ProviderCatalogEntry;

    fn deref(&self) -> &Self::Target {
        &self.provider
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct ProviderSettings {
    pub session: String,
    pub auto_name: String,
}

pub fn validate_agent_type(agent_type: &str) -> bool {
    AGENT_TYPES.contains(&agent_type)
}

/// Agent types that are configurable only at the workspace (global) level.
/// These have no per-project or per-feature override columns — their
/// behavior is inherently application-wide.
pub const WORKSPACE_ONLY_AGENT_TYPES: &[&str] = &["auto_name"];

pub fn is_workspace_only_agent_type(agent_type: &str) -> bool {
    WORKSPACE_ONLY_AGENT_TYPES.contains(&agent_type)
}

/// Reject agent types that aren't allowed to be overridden at the given scope.
/// Used by project/feature setters to block workspace-only types.
pub fn reject_workspace_only(agent_type: &str, scope: &str) -> Result<(), crate::error::AppError> {
    if is_workspace_only_agent_type(agent_type) {
        return Err(crate::error::AppError::BadRequest(format!(
            "Agent type '{agent_type}' is workspace-only and cannot be overridden per {scope}"
        )));
    }
    Ok(())
}

pub fn runtime_setting_key(agent_type: &str) -> String {
    format!("agent_runtime_{agent_type}")
}

pub fn model_setting_key(agent_type: &str) -> String {
    format!("model_{agent_type}")
}

pub fn default_provider_settings() -> ProviderSettings {
    let default = crate::domain::agents::providers::default_provider_id().to_string();
    ProviderSettings {
        session: default.clone(),
        auto_name: default,
    }
}

#[cfg(test)]
mod tests {
    use super::{
        default_provider_settings, is_workspace_only_agent_type, reject_workspace_only,
        validate_agent_type,
    };
    use crate::error::AppError;

    #[test]
    fn deferred_selection_keeps_saved_ids_and_resolves_the_default_after_discovery() {
        use super::{ModelCatalogEntry, ProviderCatalogEntry, ProviderStatus, DEFERRED_DEFAULT};
        let mut catalog = ProviderCatalogEntry::unavailable("fixture", "Fixture", "");
        catalog.status = ProviderStatus::Available;
        catalog.default_model = Some(DEFERRED_DEFAULT.into());
        catalog.models = vec![ModelCatalogEntry::alias(
            DEFERRED_DEFAULT,
            "Provider default",
        )];
        assert_eq!(catalog.selected_model(Some("saved")).unwrap().id, "saved");
        assert!(catalog.selected_model(Some("")).is_none());
        catalog.default_model = Some("actual".into());
        catalog.models = vec![ModelCatalogEntry::alias("actual", "Actual")];
        assert_eq!(
            catalog.selected_model(Some(DEFERRED_DEFAULT)).unwrap().id,
            "actual"
        );
        assert!(catalog.selected_model(Some("saved")).is_none());
    }

    #[test]
    fn validates_supported_agent_types() {
        assert!(validate_agent_type("session"));
        assert!(validate_agent_type("auto_name"));
        assert!(!validate_agent_type("plan"));
        assert!(!validate_agent_type("unknown"));
    }

    #[test]
    fn auto_name_is_workspace_only() {
        assert!(is_workspace_only_agent_type("auto_name"));
        assert!(!is_workspace_only_agent_type("session"));
    }

    #[test]
    fn reject_workspace_only_blocks_auto_name_with_scoped_message() {
        let err = reject_workspace_only("auto_name", "feature").unwrap_err();
        match err {
            AppError::BadRequest(msg) => {
                assert!(msg.contains("auto_name"));
                assert!(msg.contains("feature"));
            }
            other => panic!("expected BadRequest, got {other:?}"),
        }
        assert!(reject_workspace_only("session", "feature").is_ok());
    }

    #[test]
    fn default_provider_settings_use_default_for_all_agent_types() {
        let settings = default_provider_settings();
        let default = crate::domain::agents::providers::default_provider_id();

        assert_eq!(settings.session, default);
        assert_eq!(settings.auto_name, default);
    }
}
