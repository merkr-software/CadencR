//! The catalog response the marketplace routes share.
use crate::domain::agents::providers::installed::managed::mixed_catalog::{
    SignedMixedCatalog, TabVersionUnavailable,
};
use serde::Serialize;
use utoipa::ToSchema;

#[derive(Debug, Serialize, ToSchema)]
pub struct ManagedThemeCatalogResponse {
    pub index: Option<SignedMixedCatalog>,
    pub recommended_versions: std::collections::BTreeMap<String, String>,
    pub verified: bool,
    pub error: Option<String>,
    /// The custom-tab catalog only: the platform a tab's native backend must
    /// ship for to install here (`darwin-aarch64`, …), `None` where Cadencr
    /// runs no tab backends. Versions without it are never recommended.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub host_platform: Option<cadencr_plugin_core::tab::TabPlatform>,
    /// The custom-tab catalog only: the versions Cadencr's revocation policy
    /// blocks here, by tab id then version, with the policy's reason. They
    /// are never recommended, and installing one is refused.
    #[serde(skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub blocked_versions:
        std::collections::BTreeMap<String, std::collections::BTreeMap<String, String>>,
    /// The custom-tab catalog: the versions that cannot install here, by
    /// tab id then version, and why. They are never recommended.
    #[serde(skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub unavailable_versions: std::collections::BTreeMap<
        String,
        std::collections::BTreeMap<String, TabVersionUnavailable>,
    >,
}
