//! Composition root and stable library paths for the service and its clients.

// Every intentional discard of a fallible result is named (`shared::discard`)
// or carries an `#[expect]` with its reason; see `.claude/rules/error-handling.md`.
#![cfg_attr(
    not(test),
    deny(clippy::let_underscore_must_use, clippy::unused_result_ok)
)]

mod assembly;

use crate::domain::editor::file_search::{FileSearch, FILE_SEARCH_ENGINES};

pub use cadencr_host::*;

// Not in `assembly`: the host's unit tests compile that module too, so each
// edit of the engine would rebuild them.
#[linkme::distributed_slice(FILE_SEARCH_ENGINES)]
static FILE_SEARCH: FileSearch = FileSearch {
    fuzzy: cadencr_file_search::fuzzy,
    recent: cadencr_file_search::recent,
};

// The concrete adapters remain available at their original service paths. Their
// host integrations and every other domain are re-exports of the same host.
pub mod domain {
    pub use cadencr_host::domain::*;

    pub mod agents {
        pub use cadencr_host::domain::agents::*;

        pub mod acp {
            pub use cadencr_host::domain::agents::acp::*;
            pub mod runtime {
                pub use cadencr_acp_runtime::runtime::*;
                pub use cadencr_host::domain::agents::acp::runtime::{AcpRuntime, RUNTIMES};
            }
        }

        pub mod providers {
            pub use crate::assembly::claude_metadata;
            pub use cadencr_host::domain::agents::providers::*;
        }

        pub mod claude_code {
            mod adapter;
            pub use adapter::{ClaudeCodeAdapter, CLAUDE_CODE_ADAPTER};
            pub use cadencr_host::domain::agents::claude_code::*;
        }

        pub mod opencode {
            mod adapter;
            pub use adapter::{model_refs, OpenCodeAdapter};
            pub use cadencr_host::domain::agents::opencode::*;
        }
        pub use opencode::model_refs;

        pub mod codex {
            mod adapter;
            pub(crate) use adapter::adapter;
            pub use adapter::CodexAdapter;
            pub use cadencr_host::domain::agents::codex::*;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::domain::agents::{codex, providers::provider_registry, runtime_adapter};

    #[test]
    fn claude_is_the_public_static_before_settings() {
        use super::domain::agents::{claude_code, providers::claude_metadata};
        let metadata = claude_metadata();
        assert_eq!(
            metadata.discovery().unwrap().setting_key(),
            "claude_cli_path"
        );
        assert_eq!(claude_code::PROVIDER_ID, cadencr_claude_code::PROVIDER_ID);
        let adapter = runtime_adapter(claude_code::PROVIDER_ID).unwrap();
        let shared: &cadencr_claude_code::ClaudeCodeAdapter = &claude_code::CLAUDE_CODE_ADAPTER;
        assert!(std::ptr::addr_eq(adapter.as_adapter(), shared));
        assert_eq!(adapter.default_profile_id(), Some("default"));
    }

    #[test]
    fn library_and_host_resolve_the_same_codex_before_settings() {
        let host = cadencr_host::domain::agents::providers::provider_registry();
        assert_eq!(codex::PROVIDER_ID, cadencr_codex::PROVIDER_ID);
        let adapter = runtime_adapter(codex::PROVIDER_ID).unwrap();
        assert!(std::ptr::eq(host, provider_registry()));
        assert!(std::ptr::addr_eq(
            adapter.as_adapter(),
            host.adapter(cadencr_codex::PROVIDER_ID)
                .unwrap()
                .as_adapter(),
        ));
        assert_eq!(adapter.default_profile_id(), Some("default"));
        assert_eq!(
            std::any::TypeId::of::<codex::CodexAdapter>(),
            std::any::TypeId::of::<cadencr_codex::CodexAdapter>(),
        );
    }
}
