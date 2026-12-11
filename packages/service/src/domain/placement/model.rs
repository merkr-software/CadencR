//! What the placement engine reads and what it answers.

use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use crate::domain::mesh::models::NodeInfo;

/// The task to place: a new conversation, a handoff or a scheduled run.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema, bon::Builder)]
pub struct PlacementTask {
    /// The project's mesh-wide identity (`origin_identity`), `None` for a task
    /// without a project. The engine only needs to know whether there is one:
    /// each candidate's [`ProjectAvailability`] was resolved against it.
    #[builder(into)]
    pub project: Option<String>,
    /// Provider id, as the agent catalog and `ProviderCapability::id` name it.
    #[builder(into)]
    pub provider_id: String,
    /// Model the task asked for. Carried for the caller; not checked, since
    /// machine capabilities do not list models.
    #[builder(into)]
    pub model_id: Option<String>,
}

/// Whether a machine holds the task's project.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ProjectAvailability {
    /// The machine has a checkout of the project.
    Present,
    /// The machine lacks it but can clone it from the project's origin.
    Cloneable,
    /// The machine lacks it and the project has no origin to clone from.
    Missing,
}

/// One known machine, with the live facts the caller gathered about it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, bon::Builder)]
pub struct PlacementCandidate {
    pub node: NodeInfo,
    /// Reachable now. The mesh layer decides this; the engine never derives
    /// it from `last_seen_at`.
    pub online: bool,
    /// Ignored when the task has no project.
    pub project: ProjectAvailability,
    #[builder(default)]
    pub running_agents: u32,
    /// How many agents the machine runs at once; `None` when it set no limit.
    pub max_parallel: Option<u32>,
    /// `running_agents` and `max_parallel` were reported (an older or silent
    /// peer reports nothing): an unknown load never ranks as less busy.
    #[builder(default = true)]
    #[serde(default = "known_by_default")]
    pub load_known: bool,
    /// Its CadencR speaks a protocol this machine can drive.
    pub protocol_compatible: bool,
    /// Runs on battery; `None` when unknown (counts as AC power).
    #[serde(default)]
    pub on_battery: Option<bool>,
    /// The client asking can reach it. A phone or browser names the machines
    /// it cannot reach itself; a machine reaches every peer it is linked to.
    #[builder(default = true)]
    #[serde(default = "reachable_by_default")]
    pub reachable_from_device: bool,
}

fn reachable_by_default() -> bool {
    true
}

fn known_by_default() -> bool {
    true
}

/// Everything one placement decision depends on.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, bon::Builder)]
pub struct PlacementRequest {
    pub task: PlacementTask,
    /// The machine the user is on; `None` from a phone or another client that
    /// is not a machine.
    #[builder(into)]
    pub requesting_node_id: Option<String>,
    /// The project's `preferred_machine` setting, when set; empty counts as
    /// none.
    #[builder(into)]
    pub pinned_node_id: Option<String>,
    /// One per known machine; node ids are unique.
    pub candidates: Vec<PlacementCandidate>,
}

/// Why a machine cannot take the task. Codes, never prose: the UI translates
/// them.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, ToSchema,
)]
#[serde(rename_all = "snake_case")]
pub enum ExclusionCode {
    Offline,
    /// The client asking (a phone, a browser) cannot reach it itself.
    UnreachableFromDevice,
    /// The machine was never probed: nothing is known about its providers.
    CapabilitiesUnknown,
    /// Its probe says it cannot take a conversation at all.
    CannotExecute,
    ProviderNotInstalled,
    /// The provider reports being signed out.
    ProviderSignedOut,
    GitMissing,
    VersionIncompatible,
    /// It already runs `max_parallel` agents.
    AtCapacity,
    /// It lacks the project and there is no origin to clone it from.
    ProjectUnavailable,
}

/// Why a machine ranks where it does. Codes, never prose.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, ToSchema,
)]
#[serde(rename_all = "snake_case")]
pub enum ReasonCode {
    /// The project's preferred machine.
    Pinned,
    /// The project has a preferred machine that cannot take the task (or is
    /// not known): this machine ranks without it.
    PinUnavailable,
    /// The machine already has the project.
    HasProject,
    /// The machine will clone the project before it starts.
    WillClone,
    /// The machine the user is on.
    RequestingMachine,
    /// A caveat, not a rank factor: the provider's sign-in cannot be known
    /// before a turn, so the first turn may ask the user to sign in.
    ProviderAuthUnknown,
    /// Outranks the next eligible machine because it is less loaded.
    LessLoaded,
    /// Outranks the next eligible machine because it runs on AC power and
    /// that one on battery.
    OnAcPower,
    /// Ties the next eligible machine on every other rule; ahead by name
    /// (then node id, for equal names).
    NameOrder,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct RankedCandidate {
    pub node_id: String,
    /// No exclusion: the machine can take the task.
    pub eligible: bool,
    /// The facts and the deciding rule behind this rank, in rule order, plus
    /// the `provider_auth_unknown` caveat, which does not move the rank.
    pub score_reasons: Vec<ReasonCode>,
    /// Every reason the machine cannot take the task, in [`ExclusionCode`]
    /// order; empty when eligible.
    pub exclusions: Vec<ExclusionCode>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct PlacementDecision {
    /// The best eligible machine; `None` when every machine is excluded.
    pub chosen: Option<String>,
    /// Every candidate: eligible ones first, best first, then excluded ones
    /// in the same order.
    pub ranked: Vec<RankedCandidate>,
}
