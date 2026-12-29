//! Compiled with the provider table, never by the agents crate itself.

use cadencr_agents::builtin_mcp::AgentType;
use cadencr_agents::imports::OpenCodeHistory;
use cadencr_agents::opencode::{
    child_session, foreign_servers, storage, OpenCodeBindings, OPENCODE_BINDINGS,
};
use cadencr_opencode::history;
use cadencr_opencode::host::{Activity, OpenCodeHost, SessionDatabase, OPENCODE_HOSTS};
use std::{path::Path, sync::Arc};

pub use cadencr_opencode::OpenCodeAdapter;

#[linkme::distributed_slice(OPENCODE_BINDINGS)]
static ADAPTER: OpenCodeBindings = OpenCodeBindings {
    discovery: cadencr_opencode::opencode_discovery_spec,
    set_binary_override: cadencr_opencode::set_binary_override,
    update_package: || Box::pin(cadencr_opencode::update_package()),
    mode_id_for_agent: cadencr_opencode::mode_id_for_agent,
    agent_name_from_mode_id: cadencr_opencode::agent_name_from_mode_id,
    session_model: history::session_model,
    append_message: history::append_message,
    canonical_tool_name: history::canonical_tool_name,
};

#[linkme::distributed_slice(OPENCODE_HOSTS)]
static HOST: OpenCodeHost = OpenCodeHost {
    conversation_history: Some(&OpenCodeHistory),
    child_session,
    database: || Some(Arc::new(Database(storage::SessionDatabase::resolve()?))),
    same_folder: cadencr_base::shared::path_rebase::same_folder,
    is_mcp_server: |name| {
        AgentType::ALL
            .iter()
            .any(|agent| agent.short_name() == name)
    },
    foreign_servers,
};

struct Database(storage::SessionDatabase);

#[async_trait::async_trait]
impl SessionDatabase for Database {
    fn path(&self) -> &Path {
        self.0.path()
    }

    async fn recorded_directory(&self, session: &str) -> Result<Option<String>, String> {
        self.0
            .recorded_directory(session)
            .await
            .map_err(|error| error.to_string())
    }

    async fn activity(&self, session: &str) -> Result<Option<Activity>, String> {
        self.0
            .activity(session)
            .await
            .map(|times| times.map(|(busy, idle)| Activity { busy, idle }))
            .map_err(|error| error.to_string())
    }
}
