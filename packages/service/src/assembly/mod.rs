//! The composition root shared by the service and the host's unit tests: the providers.
//! Library consumers use the same injected factories. The host and the domain crates whose
//! unit tests need the providers compile this folder for those tests only.

pub(crate) mod claude_code;
pub(crate) mod codex;
pub(crate) mod opencode;

use cadencr_agents::acp::runtime::{AcpRuntime, RUNTIMES};
use cadencr_agents::providers::{
    claude_metadata_with_discovery, codex_metadata, opencode_metadata, BuiltinProvider,
    ProviderAdapterHandle, ProviderRegistrationMetadata, BUILTIN_TABLES,
};

#[linkme::distributed_slice(RUNTIMES)]
static ACP_RUNTIME: AcpRuntime = AcpRuntime {
    spawn: |args| {
        Box::pin(cadencr_acp_runtime::runtime::spawn_acp_runtime_session(
            args,
        ))
    },
    replay: |hooks| {
        Box::new(cadencr_acp_runtime::runtime::replay::ReplayProjection::new(
            hooks,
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
        adapter: || ProviderAdapterHandle::borrowed(&claude_code::CLAUDE_CODE_ADAPTER),
        metadata: claude_metadata,
    },
    BuiltinProvider {
        id: cadencr_codex::PROVIDER_ID,
        adapter: || ProviderAdapterHandle::owned(codex::adapter()),
        metadata: || {
            codex_metadata(
                cadencr_codex::codex_discovery_spec(),
                cadencr_codex::set_binary_override,
            )
        },
    },
    BuiltinProvider {
        id: cadencr_opencode::PROVIDER_ID,
        adapter: || ProviderAdapterHandle::owned(opencode::OpenCodeAdapter),
        metadata: opencode_metadata,
    },
];
