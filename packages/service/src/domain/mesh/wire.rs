//! What machines exchange with each other and hand to devices.

use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use super::load::LoadAdvert;
use super::models::NodeCapabilities;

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
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Introduction {
    pub node: NodeAdvert,
    pub token: String,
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
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IntroduceRequest {
    pub node: NodeAdvert,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IntroduceResponse {
    pub token: String,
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
