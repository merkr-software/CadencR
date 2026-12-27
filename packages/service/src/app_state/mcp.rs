//! What the MCP servers' routes work with, with the service around it.

use crate::app_state::AppState;
use crate::domain::mcp::state::McpControlContext;

impl AppState {
    /// The domains an agent acts on through its MCP servers.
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
