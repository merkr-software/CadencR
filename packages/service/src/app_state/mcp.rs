//! What the MCP domain works with in the service: its routes for agents, the app
//! and paired machines, the calls of the other domains' hosts, and the recovery
//! at startup.

use crate::app_state::AppState;
use crate::domain::mcp::state::McpControlContext;

impl AppState {
    /// The domains an agent acts on, with this service around them.
    pub fn mcp_control_context(&self) -> McpControlContext {
        McpControlContext {
            read_pool: self.read_pool.clone(),
            write_pool: self.write_pool.clone(),
            projects: self.projects_context(),
            conversations: self.conversations_context(),
            mesh: self.mesh_context(),
            schedules: self.schedules.clone(),
        }
    }
}
