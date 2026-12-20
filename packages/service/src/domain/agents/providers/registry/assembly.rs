//! The service composition root for runtime providers. Every entry point,
//! including library consumers, uses the same injected factories.

use std::sync::LazyLock;

use super::builtin_metadata::{claude_metadata, codex_metadata, opencode_metadata};
use super::{BuiltinProvider, ProviderAdapterHandle, ProviderRegistry};
pub(crate) use crate::domain::agents::codex::PROVIDER_ID as CODEX_PROVIDER_ID;
use crate::domain::agents::codex_profiles::CodexProfiles;
use crate::domain::agents::providers::installed;
use crate::domain::settings_store;

/// The picker and catalog use this order. The first entry is the default.
static BUILTIN_PROVIDERS: &[BuiltinProvider] = &[
    // Claude Code caches its model catalog and slash commands *inside* the
    // adapter value, so every caller must see the same instance.
    BuiltinProvider {
        id: crate::domain::agents::claude_code::PROVIDER_ID,
        adapter: || {
            ProviderAdapterHandle::borrowed(
                &crate::domain::agents::claude_code::CLAUDE_CODE_ADAPTER,
            )
        },
        metadata: claude_metadata,
    },
    BuiltinProvider {
        id: crate::domain::agents::codex::PROVIDER_ID,
        adapter: || {
            ProviderAdapterHandle::owned(crate::domain::agents::codex::CodexAdapter::new(
                &CodexProfiles,
            ))
        },
        metadata: codex_metadata,
    },
    BuiltinProvider {
        id: crate::domain::agents::opencode::PROVIDER_ID,
        adapter: || ProviderAdapterHandle::owned(crate::domain::agents::opencode::OpenCodeAdapter),
        metadata: opencode_metadata,
    },
];

// Built-ins and their metadata are settings-independent. In particular, the
// descriptor loader must be able to reserve their names without re-entering
// its own initialization.
static REGISTRY: LazyLock<ProviderRegistry> =
    LazyLock::new(|| ProviderRegistry::from_factories(BUILTIN_PROVIDERS));

pub(crate) fn builtin_provider_identifiers() -> &'static [String] {
    &REGISTRY.builtin_identifiers
}

/// A settings-free first lookup (e.g. OpenAPI or a library caller) must not
/// consume the one startup scan against the uninitialized fallback directory.
pub fn provider_registry() -> &'static ProviderRegistry {
    let registry = LazyLock::force(&REGISTRY);
    if settings_store::dir::is_initialized() {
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
