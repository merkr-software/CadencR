//! The signed mixed catalog every managed extension kind installs from:
//! providers, themes, custom tabs and LSP servers side by side.
use super::ManagedIndexSignature;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use utoipa::ToSchema;

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SignedMixedCatalog {
    pub signed: MixedCatalogPayload,
    pub signature: ManagedIndexSignature,
}
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct MixedCatalogPayload {
    pub schema_version: u32,
    pub generated_at: String,
    pub expires_at: String,
    pub packages: Vec<Value>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[schema(value_type = Vec<Value>)]
    pub provider_handoffs: Vec<cadencr_registry_core::ProviderHandoff>,
}
/// Why a catalog tab or provider version does not install on this host.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum TabVersionUnavailable {
    /// It ships no binary for the platform Cadencr runs on (a tab's native
    /// backend, or a provider's agent), or Cadencr has no name for that
    /// platform.
    Platform,
    /// It needs a newer Cadencr: its backend speaks a protocol, or ships for
    /// a platform, this build does not know.
    Protocol,
}
