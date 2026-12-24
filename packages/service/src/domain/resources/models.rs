use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

/// What a process is to its conversation.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ResourceSource {
    /// The agent's own process.
    Agent,
    /// Started by the agent or for it: a command, a build, an MCP server.
    AgentChild,
    /// Runs in one of the conversation's terminals.
    Terminal,
    /// Still runs in the conversation's worktree after what started it exited.
    Detached,
}

/// One live process of a conversation.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct ProcessResources {
    pub pid: i32,
    /// The program, with the script an interpreter runs (`node vite.js`).
    pub name: String,
    pub source: ResourceSource,
    /// 100 is one core fully used.
    pub cpu_percent: f64,
    pub memory_bytes: u64,
}

/// What one conversation runs now. It names the conversation: an archived one
/// can still have a terminal running, and clients only hold the active ones.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct FeatureResources {
    pub feature_id: i64,
    pub title: String,
    pub project_id: i64,
    pub project_name: String,
    /// The provider of its latest agent session, or the one chosen for its first.
    pub runtime_provider: Option<String>,
    /// Ordered by pid.
    pub processes: Vec<ProcessResources>,
}
