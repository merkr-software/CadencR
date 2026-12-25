//! The process registry is lazy even for library callers that never run main.

use std::sync::LazyLock;

use super::{BuiltinProvider, ProviderRegistry};
use crate::domain::agents::providers::installed;
use crate::domain::settings_store;

// The service links one complete table. Linking individual entries would let
// linker order choose the default provider. No code runs before main.
#[linkme::distributed_slice]
pub static BUILTIN_TABLES: [&'static [BuiltinProvider]];

// Built-ins and their metadata are settings-independent. In particular, the
// descriptor loader must be able to reserve their names without re-entering
// its own initialization.
static REGISTRY: LazyLock<ProviderRegistry> = LazyLock::new(|| {
    let [factories] = &BUILTIN_TABLES[..] else {
        panic!("link exactly one built-in provider table through cadencr_service");
    };
    ProviderRegistry::from_factories(factories)
});

pub(crate) fn builtin_provider_identifiers() -> &'static [String] {
    &REGISTRY.builtin_identifiers
}

/// A settings-free first lookup (e.g. OpenAPI or a library caller) must not
/// consume the one startup scan against the uninitialized fallback directory.
pub fn provider_registry() -> &'static ProviderRegistry {
    let registry = LazyLock::force(&REGISTRY);
    if cfg!(test) || settings_store::dir::is_initialized() {
        registry.load_installed(installed::installed_registrations);
    }
    registry
}

#[cfg(test)]
mod tests {
    use super::provider_registry;

    #[test]
    fn builtin_metadata_stays_with_its_adapter() {
        let registry = provider_registry();
        let discovery: Vec<_> = registry
            .discoveries()
            .map(|(id, cli)| (id, cli.discovery_id(), cli.setting_key()))
            .collect();
        assert_eq!(
            discovery,
            [
                ("claude_code", "claude", "claude_cli_path"),
                ("codex_cli", "codex", "codex_cli_path"),
                ("opencode", "opencode", "opencode_cli_path"),
            ]
        );
        for (id, skill_update, relocator, light_model) in [
            ("claude_code", Some(true), true, Some("haiku")),
            ("codex_cli", Some(false), true, Some("gpt-6-luna")),
            ("opencode", None, false, None),
        ] {
            let metadata = registry.get(id).unwrap().metadata();
            assert!(metadata.updater().is_some(), "{id}");
            assert!(metadata.auth_probe().is_some(), "{id}");
            assert_eq!(metadata.light_model(), light_model, "{id}");
            assert_eq!(
                metadata.extensions().map(|cli| cli.support().skill_update),
                skill_update,
                "{id}"
            );
            assert_eq!(metadata.relocator().is_some(), relocator, "{id}");
        }
    }
}
