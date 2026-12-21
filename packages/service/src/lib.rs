//! Composition root and stable library paths for the service and its clients.

// Every intentional discard of a fallible result is named (`shared::discard`)
// or carries an `#[expect]` with its reason; see `.claude/rules/error-handling.md`.
#![cfg_attr(
    not(test),
    deny(clippy::let_underscore_must_use, clippy::unused_result_ok)
)]

mod assembly;

pub use cadencr_host::*;

// The concrete adapter remains available at its original service path. Its
// host integrations and every other domain are re-exports of the same host.
pub mod domain {
    pub use cadencr_host::domain::*;

    pub mod agents {
        pub use cadencr_host::domain::agents::*;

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
