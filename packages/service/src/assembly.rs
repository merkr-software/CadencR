//! The service composition root for file search, Git status, MCP, mesh delivery, session sockets, turns and providers.
//! Library consumers use the same injected factories.

use cadencr_session_transport_api::SessionTransport;

use crate::domain::agents::acp::runtime::{AcpRuntime, RUNTIMES};
use crate::domain::agents::providers::{
    claude_metadata_with_discovery, codex_metadata, opencode_metadata, BuiltinProvider,
    ProviderAdapterHandle, ProviderRegistrationMetadata, BUILTIN_TABLES,
};
use crate::domain::editor::file_search::{FileSearch, FILE_SEARCH_ENGINES};
use crate::domain::git::porcelain::{StatusReader, STATUS_READERS};
use crate::domain::mcp::servers::{ProjectCommands, PROJECT_COMMANDS};
use crate::domain::mesh::launch_queue::deliver::{DeliveryEngine, DELIVERY_ENGINES};
use crate::domain::ws_session::handler::{SessionSocket, TRANSPORTS};

#[linkme::distributed_slice(FILE_SEARCH_ENGINES)]
static FILE_SEARCH: FileSearch = FileSearch {
    fuzzy: cadencr_file_search::fuzzy,
    recent: cadencr_file_search::recent,
};

#[linkme::distributed_slice(STATUS_READERS)]
static GIT_STATUS: StatusReader = StatusReader {
    summary: cadencr_git_status::parse_porcelain_v2,
    entries: cadencr_git_status::parse_porcelain_v2_entries,
};

#[linkme::distributed_slice(PROJECT_COMMANDS)]
static PROJECT_MCP: ProjectCommands = ProjectCommands {
    schema: |name| cadencr_project_mcp::schema(name, project_providers),
    send_message_schema: cadencr_project_mcp::send_message_schema,
    spawn_arguments: cadencr_project_mcp::spawn_arguments,
    local_branch_mode: cadencr_project_mcp::local_branch_mode,
};

fn project_providers() -> Vec<cadencr_project_mcp::Provider> {
    crate::domain::agents::providers::provider_registry()
        .iter()
        .map(|provider| cadencr_project_mcp::Provider {
            provider_id: provider.id(),
            model_guidance: provider.metadata().model_guidance(),
        })
        .collect()
}

#[linkme::distributed_slice(DELIVERY_ENGINES)]
static MESH_DELIVERY: DeliveryEngine = DeliveryEngine {
    deliver_claimed: |claim| Box::pin(cadencr_mesh_delivery::deliver_claimed(claim)),
    is_transient: cadencr_mesh_delivery::is_transient,
    retry_at: cadencr_mesh_delivery::retry_at,
};

#[linkme::distributed_slice(TRANSPORTS)]
static SESSION_TRANSPORT: &'static dyn SessionTransport<SessionSocket> =
    &cadencr_session_transport::Transport;

#[linkme::distributed_slice(cadencr_turn_api::ENGINES)]
static TURN_ENGINE: &'static dyn cadencr_turn_api::TurnEngine = &cadencr_turn_engine::Engine;

#[linkme::distributed_slice(RUNTIMES)]
static ACP_RUNTIME: AcpRuntime = AcpRuntime {
    spawn: |args| {
        Box::pin(cadencr_acp_runtime::runtime::spawn_acp_runtime_session(
            args,
        ))
    },
    stop_all_terminals: || Box::pin(cadencr_acp_runtime::runtime::stop_all_terminals()),
};

/// Keep the service's metadata factory callable before registry initialization.
pub fn claude_metadata() -> ProviderRegistrationMetadata {
    claude_metadata_with_discovery(
        cadencr_claude_code::claude_discovery_spec(),
        cadencr_claude_code::set_binary_override,
    )
}

/// The picker and catalog use this order. The first entry is the default.
#[linkme::distributed_slice(BUILTIN_TABLES)]
static BUILTIN_PROVIDERS: &'static [BuiltinProvider] = &[
    // Claude Code caches its model catalog and slash commands *inside* the
    // adapter value, so every caller must see the same instance.
    BuiltinProvider {
        id: cadencr_claude_code::PROVIDER_ID,
        adapter: || {
            ProviderAdapterHandle::borrowed(
                &crate::domain::agents::claude_code::CLAUDE_CODE_ADAPTER,
            )
        },
        metadata: claude_metadata,
    },
    BuiltinProvider {
        id: cadencr_codex::PROVIDER_ID,
        adapter: || ProviderAdapterHandle::owned(crate::domain::agents::codex::adapter()),
        metadata: || {
            codex_metadata(
                cadencr_codex::codex_discovery_spec(),
                cadencr_codex::set_binary_override,
            )
        },
    },
    BuiltinProvider {
        id: cadencr_opencode::PROVIDER_ID,
        adapter: || ProviderAdapterHandle::owned(cadencr_opencode::OpenCodeAdapter),
        metadata: opencode_metadata,
    },
];
