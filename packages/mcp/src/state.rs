//! What the service keeps in memory for the MCP servers of its agents, and
//! what its side of this domain works with.

use std::sync::Arc;

use axum::http::HeaderMap;
use sqlx::SqlitePool;

use super::control_grant::McpControlGrant;
use super::desktop_browser::DesktopBrowser;
use super::tools::browser_bridge_config::BrowserBridgeConfig;
use cadencr_conversations::state::ConversationsContext;
use cadencr_mesh::state::MeshContext;
use cadencr_projects::state::ProjectsContext;
use cadencr_schedules::state::SchedulesState;

/// What an agent's MCP servers are let in with; the service holds one.
/// Cheap to clone: `Arc`s.
#[derive(Clone)]
pub struct McpState {
    /// Per-launch secret that signs the control grants of Cadencr-owned MCP
    /// subprocesses (`control_grant`). Never handed to a child: each
    /// subprocess gets a token bound to its feature, session and server.
    control_secret: Arc<str>,
    /// The browser of the desktop app, which the Browser MCP servers drive.
    pub browser: DesktopBrowser,
}

impl McpState {
    pub fn new(control_secret: String, browser_bridge: Option<BrowserBridgeConfig>) -> Self {
        Self {
            control_secret: control_secret.into(),
            browser: DesktopBrowser::new(browser_bridge),
        }
    }

    /// The token handed to the MCP subprocess `grant` describes.
    pub fn mint(&self, grant: McpControlGrant) -> String {
        grant.mint(&self.control_secret)
    }

    /// The grant a request carries, when this service minted it.
    pub fn grant_of(&self, headers: &HeaderMap) -> Option<McpControlGrant> {
        McpControlGrant::from_headers(headers, &self.control_secret)
    }
}

/// What this domain works with in the service: the domains an agent acts on,
/// each with the service around it. The subprocess that calls the service has
/// [`McpContext`](crate::McpContext) instead.
///
/// It serves the control routes, the app's own routes on gates, side questions
/// and follows, the routes of a paired machine, what the conversations and
/// projects domains ask of the service (`ConversationsHost`, `ProjectsHost`),
/// and the recovery at startup. Made on demand: the service holds their states, so a
/// state holding the service would keep both alive for ever.
#[derive(Clone)]
pub struct McpControlContext {
    /// Read-only pool, shared with the whole service.
    pub read_pool: SqlitePool,
    /// Read-write pool: one connection, which serializes the service's writes.
    pub write_pool: SqlitePool,
    /// Where an agent creates, archives, merges and links conversations.
    pub projects: ProjectsContext,
    /// Where it prompts them, answers their gates and hears their replies.
    pub conversations: ConversationsContext,
    /// Where it reaches the conversations of another machine.
    pub mesh: MeshContext,
    /// Where it announces the schedules it changed.
    pub schedules: SchedulesState,
}

impl McpControlContext {
    /// The context around one database, in a service where nothing else runs.
    #[cfg(test)]
    pub(crate) fn quiet(pool: SqlitePool) -> Self {
        let below = cadencr_schedules::state::SchedulesContext::quiet(pool.clone());
        Self {
            read_pool: pool.clone(),
            write_pool: pool,
            projects: below.projects,
            conversations: below.conversations,
            mesh: below.mesh,
            schedules: below.state,
        }
    }
}
