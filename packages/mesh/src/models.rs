//! The machine descriptions CadencR nodes keep and exchange.

use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

/// A peer counts as online when this machine, or a machine it syncs with,
/// heard from it within three sync intervals, unless this machine's own last
/// exchange with it failed since.
pub const ONLINE_WINDOW_SECS: i64 = 90;

/// One CadencR machine: this one (`is_self`) or a peer it knows.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct NodeInfo {
    /// Stable random (v4) UUID, kept in the machine's `<data>/node.json`.
    pub id: String,
    pub name: String,
    /// `std::env::consts::OS`: `macos` or `linux`.
    pub os: String,
    /// `std::env::consts::ARCH`: `aarch64`, `x86_64`…
    pub arch: String,
    pub cadencr_version: String,
    /// Runs `cadencr serve` (no desktop app) rather than the desktop app.
    pub headless: bool,
    pub is_self: bool,
    /// Where a peer's API answers. Always `None` for this machine.
    pub base_url: Option<String>,
    /// What the machine last reported; `None` until it was probed.
    pub capabilities: Option<NodeCapabilities>,
    pub last_seen_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

/// What a machine can run, probed cheaply: no agent turn, no tokens.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct NodeCapabilities {
    /// Every agent provider registered on the machine, in registry order.
    pub providers: Vec<ProviderCapability>,
    pub git: GitCapability,
    /// Git works and at least one installed provider is not known to be
    /// signed out: the machine can take a conversation.
    pub can_execute: bool,
    /// When the probe ran (RFC 3339, UTC).
    pub probed_at: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct ProviderCapability {
    /// Provider id, as the agent catalog names it.
    pub id: String,
    pub label: String,
    pub installed: bool,
    pub version: Option<String>,
    /// `true` signed in, `false` signed out, `None` when it cannot be known
    /// without starting a turn.
    pub authenticated: Option<bool>,
    /// Why the answer is unknown or the CLI was not found, for the user.
    pub detail: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct GitCapability {
    pub available: bool,
    pub version: Option<String>,
    pub detail: Option<String>,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct UpdateSelfNodeRequest {
    /// The new name, required: `null` or blank gives the machine its own name
    /// back (macOS computer name, Linux pretty hostname, else the hostname),
    /// so a body without it must not reset the name by accident.
    #[serde(deserialize_with = "required_nullable")]
    #[schema(required = true, max_length = 64)]
    pub name: Option<String>,
}

/// A `deserialize_with` field has no implicit default: a missing `name` is
/// refused, while `null` stays allowed.
fn required_nullable<'de, D>(deserializer: D) -> Result<Option<String>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    Option::<String>::deserialize(deserializer)
}

#[cfg(test)]
mod tests {
    use super::UpdateSelfNodeRequest;

    #[test]
    fn a_rename_names_the_machine_or_asks_for_its_own_name_explicitly() {
        let named: UpdateSelfNodeRequest = serde_json::from_str(r#"{"name":"Studio"}"#).unwrap();
        assert_eq!(named.name.as_deref(), Some("Studio"));
        let own: UpdateSelfNodeRequest = serde_json::from_str(r#"{"name":null}"#).unwrap();
        assert_eq!(own.name, None);
        assert!(serde_json::from_str::<UpdateSelfNodeRequest>("{}").is_err());
    }
}
