//! What machines exchange with each other and hand to devices.

use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use super::models::NodeCapabilities;

/// Answer to an introduction from a CadencR that predates machine keys (or
/// of a machine without one): nothing is minted on the introducer's word.
pub const INTRODUCTION_KEY_REQUIRED: &str = "MESH_INTRODUCTION_KEY_REQUIRED";

/// Answer to an introduction this machine does not need: it calls the
/// machine itself and will hand it a token on its next sync, so no third
/// machine ever holds a token in that machine's name.
pub const INTRODUCTION_NOT_NEEDED: &str = "MESH_INTRODUCTION_NOT_NEEDED";

/// A machine as it describes itself to the mesh.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct NodeAdvert {
    pub id: String,
    pub name: String,
    pub os: String,
    pub arch: String,
    pub cadencr_version: String,
    pub headless: bool,
    pub capabilities: Option<NodeCapabilities>,
    /// `https://host[:port]` the machine answers on; empty while its remote
    /// access is off (it then only calls others).
    pub urls: Vec<String>,
    /// SHA-256 of its TLS certificate (`AB:CD:…`), pinned by every caller.
    pub fingerprint: Option<String>,
    /// The machine's own `updated_at` for this description: a relayed
    /// description only replaces an older one.
    pub version: String,
    /// Its machine key (X25519, base64url): credentials introduced to it are
    /// sealed to it. Absent from a CadencR that predates machine keys.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub key: Option<String>,
}

/// A peer as the sending machine knows it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PeerReport {
    pub node: NodeAdvert,
    pub last_seen_at: Option<String>,
    /// The sender holds a node token to call this peer.
    pub linked: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema, sqlx::Type)]
#[serde(rename_all = "lowercase")]
#[sqlx(type_name = "TEXT", rename_all = "lowercase")]
pub enum RevocationKind {
    /// A device (`remote_devices.uuid`): permanent.
    Device,
    /// An unpaired machine: lifted only by pairing with it again.
    Node,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct RevocationRecord {
    pub kind: RevocationKind,
    pub subject: String,
    /// RFC 3339 UTC, milliseconds.
    pub revoked_at: String,
    pub lifted_at: Option<String>,
    pub origin_node_id: String,
}

/// A node token for the receiver to call `node`, minted by `node` itself.
/// `token` comes in clear only from `node` itself (the sender); a token a
/// third machine relays is `sealed_token`, sealed to the receiver's machine
/// key, so the relay can neither read nor use it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Introduction {
    pub node: NodeAdvert,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub token: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sealed_token: Option<String>,
}

/// The load a machine advertises about itself in its sync payload.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct LoadAdvert {
    /// Conversations with a turn running now.
    pub running_agents: u32,
    /// How many agents it runs at once; `null` when it set no limit.
    pub max_parallel: Option<u32>,
    /// `null` when the machine cannot tell (no battery information).
    pub on_battery: Option<bool>,
}

/// Body and answer of `POST /api/mesh/sync`: each side sends the same.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SyncPayload {
    pub node: NodeAdvert,
    pub peers: Vec<PeerReport>,
    pub revocations: Vec<RevocationRecord>,
    #[serde(default)]
    pub introductions: Vec<Introduction>,
    /// The sender's own load; absent from a CadencR that predates it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub load: Option<LoadAdvert>,
    /// Every repository's latest preferred-machine change the sender holds;
    /// absent from a CadencR that predates it (and ignored by one).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub project_pins: Vec<ProjectPinRecord>,
}

/// The latest change of a repository's preferred machine
/// (`preferred_machine`), as every machine holds and exchanges it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, sqlx::FromRow)]
pub struct ProjectPinRecord {
    /// The repository: its origin identity's lookup key
    /// (`RemoteIdentity::lookup_key`).
    pub origin: String,
    /// The preferred machine's node id; empty for no preference.
    pub node_id: String,
    /// RFC 3339 UTC, milliseconds: the latest change wins.
    pub changed_at: String,
    /// The machine the change was made on; breaks a tie.
    pub changed_by: String,
}

/// `POST /api/mesh/introduce`: "here is `node`, mint it a token to call you".
/// `node.key` is required: the token is sealed to it.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IntroduceRequest {
    pub node: NodeAdvert,
}

/// The token for `node`, sealed to its machine key. A CadencR that predates
/// machine keys answers a clear `token` instead, which is never relayed.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IntroduceResponse {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub token: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sealed_token: Option<String>,
}

/// `POST /api/mesh/devices/provision`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProvisionRequest {
    pub device_uuid: String,
    pub label: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProvisionResponse {
    pub device_token: String,
}

/// `POST /api/mesh/pair/accept`: the joining machine proves it holds the
/// code's secret and hands the code's machine a token to call it.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PairAcceptRequest {
    pub secret: String,
    pub node: NodeAdvert,
    pub token: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PairAcceptResponse {
    pub node: NodeAdvert,
    pub token: String,
}
