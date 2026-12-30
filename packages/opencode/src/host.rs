//! Operations that require the host's process, storage or MCP authority.
//! The service links one implementation, including for library callers.

use std::{path::Path, sync::Arc};

use cadencr_agent_api::adapter::{ConversationHistorySource, RuntimeSpawnConfig};

/// Read-only view of a 2.x session. No connection is needed for an ordinary turn.
#[async_trait::async_trait]
pub trait SessionDatabase: Send + Sync {
    fn path(&self) -> &Path;
    async fn recorded_directory(&self, session: &str) -> Result<Option<String>, String>;
    async fn activity(&self, session: &str) -> Result<Option<Activity>, String>;
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Activity {
    pub busy: i64,
    pub idle: i64,
}

pub struct OpenCodeHost {
    /// The sessions OpenCode saves, for the host to import.
    pub conversation_history: Option<&'static dyn ConversationHistorySource>,
    pub child_session: fn(&RuntimeSpawnConfig) -> Option<cli_discovery::ChildSession>,
    pub database: fn() -> Option<Arc<dyn SessionDatabase>>,
    pub same_folder: fn(&Path, &Path) -> bool,
    pub is_mcp_server: fn(&str) -> bool,
    pub foreign_servers: fn(Vec<String>) -> Option<Vec<String>>,
}

#[linkme::distributed_slice]
pub static OPENCODE_HOSTS: [OpenCodeHost];

pub(crate) fn host() -> &'static OpenCodeHost {
    let [host] = &*OPENCODE_HOSTS else {
        panic!("the service must link exactly one OpenCode host");
    };
    host
}

pub(crate) fn same_folder(left: &Path, right: &Path) -> bool {
    (host().same_folder)(left, right)
}

#[cfg(test)]
#[linkme::distributed_slice(OPENCODE_HOSTS)]
static TEST_HOST: OpenCodeHost = OpenCodeHost {
    conversation_history: None,
    child_session: |_| None,
    database: || None,
    same_folder: |left, right| left == right,
    is_mcp_server: |name| matches!(name, "browser" | "project" | "workspace"),
    foreign_servers: Some,
};
