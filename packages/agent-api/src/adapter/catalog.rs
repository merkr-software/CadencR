use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ProviderStatus {
    Available,
    Unavailable,
    ComingSoon,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct ModelCatalogEntry {
    pub id: String,
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub supports_effort: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub supported_effort_levels: Option<Vec<String>>,
    /// Provider/CLI-advertised default for this model. `None` means callers
    /// should leave effort unset and let the CLI apply its native default.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_effort_level: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub supports_adaptive_thinking: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub supports_fast_mode: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub supports_auto_mode: Option<bool>,
}

/// Local placeholder from a connector that defers account discovery until
/// the user requests models or sends a prompt. Never sent to ACP.
pub const DEFERRED_DEFAULT: &str = "__cadencr_provider_default__";

impl ModelCatalogEntry {
    /// Bare alias constructor for catalog entries that don't carry capability
    /// flags or descriptions (e.g. fallback lists and third-party providers
    /// that only expose id/label).
    pub fn alias(id: impl Into<String>, label: impl Into<String>) -> Self {
        Self {
            id: id.into(),
            label: label.into(),
            description: None,
            supports_effort: None,
            supported_effort_levels: None,
            default_effort_level: None,
            supports_adaptive_thinking: None,
            supports_fast_mode: None,
            supports_auto_mode: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct ProviderCatalogEntry {
    pub id: String,
    pub label: String,
    /// Connector-owned icon bytes, inlined as a bounded `data:image/...` URL.
    /// Built-ins omit this and keep using their bundled renderer assets.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon_data: Option<String>,
    pub status: ProviderStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status_message: Option<String>,
    /// Set when `models` is the last catalog known because refreshing it
    /// failed; carries why. `None` for a fresh catalog.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub refresh_error: Option<String>,
    pub models: Vec<ModelCatalogEntry>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub modes: Vec<ProviderModeCatalogEntry>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub access_modes: Vec<ProviderModeCatalogEntry>,
    pub default_model: Option<String>,
}

impl ProviderCatalogEntry {
    pub fn deferred(&self) -> bool {
        self.default_model.as_deref() == Some(DEFERRED_DEFAULT)
    }

    /// Keep a saved id until launch can validate it. Once the account catalog
    /// is available, the local default refers to its actual default model.
    pub fn selected_model(&self, requested: Option<&str>) -> Option<ModelCatalogEntry> {
        let id = requested
            .filter(|id| *id != DEFERRED_DEFAULT)
            .or(self.default_model.as_deref())?;
        if self.deferred() && !id.is_empty() && id != DEFERRED_DEFAULT {
            return Some(ModelCatalogEntry::alias(id, id));
        }
        self.models.iter().find(|model| model.id == id).cloned()
    }

    pub fn unavailable(
        id: impl Into<String>,
        label: impl Into<String>,
        message: impl Into<String>,
    ) -> Self {
        Self {
            id: id.into(),
            label: label.into(),
            icon_data: None,
            status: ProviderStatus::Unavailable,
            status_message: Some(message.into()),
            refresh_error: None,
            models: Vec::new(),
            modes: Vec::new(),
            access_modes: Vec::new(),
            default_model: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct ProviderModeCatalogEntry {
    pub id: String,
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub accent: Option<ProviderModeAccent>,
}

/// A theme accent for a provider-declared permission mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum ProviderModeAccent {
    Blue,
    Green,
    Yellow,
    Violet,
}

/// A program and argument vector; `{session_id}` is the only placeholder.
/// Never a shell string: the desktop quotes every element itself.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct ProviderResumeCommand {
    /// Host-managed owner binding; never supplied by a contributor command template.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_owner: Option<String>,
    pub program: String,
    pub args: Vec<String>,
}

impl ProviderResumeCommand {
    pub fn new(program: &str, args: &[&str]) -> Self {
        Self {
            session_owner: None,
            program: program.to_string(),
            args: args.iter().map(|arg| (*arg).to_string()).collect(),
        }
    }
}

/// ACP `promptCapabilities`: which non-text content blocks a prompt may carry.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, ToSchema)]
pub struct ProviderPromptCapabilities {
    pub image: bool,
    pub audio: bool,
    pub embedded_context: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct ProviderProfileEntry {
    pub id: String,
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    pub is_default: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct ProviderProfilesResponse {
    pub provider: String,
    pub active_profile: String,
    pub default_profile: String,
    pub profiles: Vec<ProviderProfileEntry>,
}
