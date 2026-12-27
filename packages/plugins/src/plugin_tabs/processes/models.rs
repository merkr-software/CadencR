//! A page's long-running commands as the API shows them.

use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

/// `POST /api/plugin-tabs/self/processes`.
#[derive(Debug, Clone, Deserialize, ToSchema)]
pub struct PluginPageProcessRequest {
    /// A `commands[].program` of the manifest that declares `long_running`.
    pub program: String,
    #[serde(default)]
    pub args: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum PluginPageProcessState {
    Running,
    /// Asked to stop, not gone yet.
    Stopping,
    Exited,
}

/// Why a process is no longer running.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum PluginPageProcessEnd {
    /// On its own; see `exit_code`.
    Exited,
    StoppedByPage,
    /// From Cadencr's own list of the page's processes.
    StoppedByUser,
    /// The page was turned off, blocked or removed, or its permissions changed.
    Revoked,
    /// Cadencr quit.
    Quit,
    /// Part of what it started survived being killed and may still run.
    StopFailed,
}

/// A process a page started with `exec.start`, running or recently ended.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct PluginPageProcess {
    pub id: String,
    pub program: String,
    pub args: Vec<String>,
    pub pid: u32,
    pub state: PluginPageProcessState,
    /// RFC 3339.
    pub started_at: String,
    pub ended_at: Option<String>,
    pub end_reason: Option<PluginPageProcessEnd>,
    /// `None` while it runs, and when a signal ended it.
    pub exit_code: Option<i32>,
    /// The last lines it wrote, stdout and stderr together, oldest first: at
    /// most 200, and 32 KiB.
    pub output: Vec<String>,
}

/// The processes of `plugin_id` changed: read them again.
#[derive(Debug, Clone, Serialize)]
pub struct PluginPageProcessesChanged {
    pub plugin_id: String,
}
