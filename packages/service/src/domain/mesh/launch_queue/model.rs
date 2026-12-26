//! What the launch queue holds, as clients and the delivery see it.

use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use crate::domain::features::placement::PlacementSummary;
use crate::domain::mesh::session_wire::PeerBranch;
use crate::domain::ws_session::protocol::PromptAttachmentPayload;

/// Where a queued launch is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema, sqlx::Type)]
#[serde(rename_all = "snake_case")]
#[sqlx(rename_all = "snake_case")]
pub enum LaunchState {
    /// Waiting for its machine to be reachable (or for its retry).
    Waiting,
    /// Being handed over now.
    Delivering,
    /// Its conversation exists there.
    Delivered,
    /// Refused for good (a typed error); Retry puts it back to waiting.
    Failed,
    Cancelled,
    /// A newer run of its schedule replaced it before delivery.
    Skipped,
}

/// Why a launch failed, or why its last attempt did.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct LaunchError {
    /// Stable code (`MESH_PEER_CLONE_FAILED`, `MESH_PEER_REFUSED`, …).
    pub code: String,
    pub message: String,
    /// The error's public details: the peer's `status`/`code`, a
    /// `clone_error`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub details: Option<serde_json::Value>,
}

/// How a delivery ended.
#[derive(Debug, Clone, PartialEq)]
pub enum Delivery {
    /// Not waiting (another delivery took it, or it settled), or this
    /// delivery's lease ran out: what it learnt is left to the next one.
    NotClaimed,
    Delivered {
        conversation_uuid: Option<String>,
        /// The conversation exists there but its first prompt did not start.
        warning: Option<LaunchError>,
    },
    /// It waits again: the machine could not take it now.
    Retrying(LaunchError),
    Failed(LaunchError),
    /// Cancelled while it was being prepared: nothing was sent.
    Cancelled,
}

/// A launch held here for another machine.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct QueuedLaunch {
    pub uuid: String,
    pub target_node_id: String,
    /// The target's name as this machine knows it.
    pub target_name: Option<String>,
    /// This machine's project it came from (`null` once deleted).
    pub project_id: Option<i64>,
    pub origin_identity: String,
    pub title: Option<String>,
    pub prompt: String,
    pub attachment_count: i64,
    pub provider: Option<String>,
    pub model: Option<String>,
    pub state: LaunchState,
    /// Deliveries tried. A refusal from a machine still syncing after its
    /// restart (`MESH_GATE_CLOSED`) is retried within seconds and does not
    /// count.
    pub attempts: i64,
    /// When a waiting launch is tried again at the latest (RFC 3339);
    /// `null`: as soon as its machine is reachable.
    pub next_attempt_at: Option<String>,
    /// The request left for the machine: it can no longer be cancelled.
    pub sent: bool,
    pub last_error: Option<LaunchError>,
    pub delivered_session_uuid: Option<String>,
    /// Open it as `/machines/<target>/conversations/<uuid>`.
    pub delivered_conversation_uuid: Option<String>,
    /// `device` (a device uuid) or `node` (a machine id).
    pub requested_by_kind: String,
    pub requested_by: String,
    pub schedule_id: Option<i64>,
    pub created_at: String,
    pub updated_at: String,
}

/// Body of `POST /api/mesh/queue`: what the composer would have started.
#[derive(Debug, Clone, Deserialize, ToSchema)]
pub struct EnqueueLaunchRequest {
    /// The launch's uuid, chosen by the client: a repeat with the same one
    /// (its answer was lost) answers the launch already queued.
    #[serde(default)]
    pub uuid: Option<String>,
    pub target_node_id: String,
    /// A project of this machine with a git remote.
    pub project_id: i64,
    #[serde(default)]
    pub title: Option<String>,
    pub prompt: String,
    #[serde(default)]
    pub attachments: Vec<PromptAttachmentPayload>,
    pub branch: PeerBranch,
    #[serde(default)]
    pub provider: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub thinking_level: Option<String>,
    #[serde(default)]
    pub permission_mode: Option<String>,
    /// The provider's access mode (Codex sandboxing).
    #[serde(default)]
    pub access_mode: Option<String>,
    #[serde(default)]
    pub placement: Option<PlacementSummary>,
}

/// Who queued a launch.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Requester {
    /// A paired device, by its uuid.
    Device(String),
    /// A machine: this one (its desktop app, a schedule) by its id.
    Node(String),
}

impl Requester {
    pub fn kind(&self) -> &'static str {
        match self {
            Self::Device(_) => "device",
            Self::Node(_) => "node",
        }
    }

    pub fn id(&self) -> &str {
        match self {
            Self::Device(id) | Self::Node(id) => id,
        }
    }
}

/// A launch about to be written: the request, resolved here.
#[derive(Debug, Clone)]
pub struct NewLaunch {
    pub uuid: String,
    pub target_node_id: String,
    pub project_id: Option<i64>,
    pub origin_identity: String,
    pub remote_url: String,
    pub title: Option<String>,
    pub prompt: String,
    /// JSON of [`super::attachments::StoredAttachment`]s.
    pub attachments: Option<String>,
    pub branch: PeerBranch,
    pub provider: Option<String>,
    pub model: Option<String>,
    pub thinking_level: Option<String>,
    pub permission_mode: Option<String>,
    pub access_mode: Option<String>,
    pub placement: Option<PlacementSummary>,
    pub requester: Requester,
    pub schedule_id: Option<i64>,
}

/// Sent to clients as `app/mesh_queue_changed`: refetch `GET /api/mesh/queue`.
#[derive(Debug, Clone, Serialize)]
pub struct MeshQueueChanged {
    pub uuid: String,
    pub state: LaunchState,
}
