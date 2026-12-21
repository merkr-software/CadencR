//! Provider-neutral runtime registry. The service supplies one ordered table of
//! built-ins. The host appends installed entries once settings are available.

use std::borrow::Cow;
use std::collections::HashSet;
use std::ops::Deref;
use std::sync::{Arc, OnceLock};

use crate::domain::agents::adapter::AgentRuntimeAdapter;
use crate::domain::agents::runtime::ProviderOrigin;
use crate::domain::agents::updates::ProviderUpdater;

mod assembly;
mod builtin_metadata;
mod metadata;
pub(crate) use assembly::builtin_provider_identifiers;
pub use assembly::{provider_registry, BUILTIN_TABLES};
pub(crate) use builtin_metadata::CODEX_PROVIDER_ID;
pub use builtin_metadata::{claude_metadata, codex_metadata, opencode_metadata};
pub use metadata::{ProviderDiscoveryMetadata, ProviderRegistrationMetadata};

/// A cloneable, `'static` handle to a registered adapter.
///
/// `Borrowed` exists for exactly one reason: `spawn_startup_warmup(&self)` can't
/// move `self` into a `'static` task, so Claude Code's warmup
/// (`claude_code/adapter_impl.rs`) populates the `CLAUDE_CODE_ADAPTER` static
/// directly. Its probe caches live inline in the adapter value, so a
/// registry-owned copy would read a different cache than the warmup fills.
/// `Owned` covers stateless built-ins and installed adapters. Collapsing
/// to a single `Arc` becomes possible once warmup takes `self: Arc<Self>`.
///
/// Both variants own their target for `'static`, so a handle can be stored on a
/// spawned task exactly like the old `&'static` reference could.
#[derive(Clone)]
pub enum ProviderAdapterHandle {
    Borrowed(&'static (dyn AgentRuntimeAdapter + 'static)),
    Owned(Arc<dyn AgentRuntimeAdapter>),
}

impl ProviderAdapterHandle {
    /// Hand back an adapter that must remain the one shared instance.
    pub fn borrowed(adapter: &'static (dyn AgentRuntimeAdapter + 'static)) -> Self {
        Self::Borrowed(adapter)
    }

    /// Register an adapter value the registry owns.
    pub fn owned(adapter: impl AgentRuntimeAdapter + 'static) -> Self {
        Self::Owned(Arc::new(adapter))
    }

    /// Borrow the adapter behind this handle. Callers making a single
    /// dispatched call can rely on `Deref` instead.
    pub fn as_adapter(&self) -> &(dyn AgentRuntimeAdapter + 'static) {
        match self {
            Self::Borrowed(adapter) => *adapter,
            Self::Owned(adapter) => adapter.as_ref(),
        }
    }
}

impl Deref for ProviderAdapterHandle {
    type Target = dyn AgentRuntimeAdapter + 'static;

    fn deref(&self) -> &Self::Target {
        self.as_adapter()
    }
}

impl std::fmt::Debug for ProviderAdapterHandle {
    /// Prints the variant only. `catalog_entry()` builds a whole
    /// `ProviderCatalogEntry` (Claude Code's includes a fallback model list),
    /// so resolving the provider id here would make every `?registry` log line
    /// allocate one catalog per provider. `RegisteredProvider` carries the id.
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(match self {
            Self::Borrowed(_) => "ProviderAdapterHandle::Borrowed",
            Self::Owned(_) => "ProviderAdapterHandle::Owned",
        })
    }
}

/// One entry in the registry: the catalog id plus the adapter that owns it.
#[derive(Clone, Debug)]
pub struct RegisteredProvider {
    id: Cow<'static, str>,
    adapter: ProviderAdapterHandle,
    metadata: ProviderRegistrationMetadata,
    origin: ProviderOrigin,
}

impl RegisteredProvider {
    pub fn new(id: impl Into<Cow<'static, str>>, adapter: ProviderAdapterHandle) -> Self {
        Self {
            id: id.into(),
            adapter,
            metadata: ProviderRegistrationMetadata::default(),
            origin: ProviderOrigin::BuiltIn,
        }
    }

    pub fn installed_local(mut self) -> Self {
        self.origin = ProviderOrigin::InstalledLocal;
        self
    }

    fn with_metadata(mut self, metadata: ProviderRegistrationMetadata) -> Self {
        self.metadata = metadata;
        self
    }

    pub fn with_updater(mut self, updater: Arc<dyn ProviderUpdater>) -> Self {
        self.metadata.updater = Some(updater);
        self
    }

    pub fn id(&self) -> &str {
        &self.id
    }

    pub fn adapter(&self) -> &ProviderAdapterHandle {
        &self.adapter
    }

    pub fn metadata(&self) -> &ProviderRegistrationMetadata {
        &self.metadata
    }

    fn aliases(&self) -> impl Iterator<Item = &str> {
        self.metadata.aliases().iter().map(AsRef::as_ref)
    }

    pub fn origin(&self) -> ProviderOrigin {
        self.origin
    }
}

pub struct BuiltinProvider {
    pub id: &'static str,
    pub adapter: fn() -> ProviderAdapterHandle,
    pub metadata: fn() -> ProviderRegistrationMetadata,
}

/// Ordered set of runtime providers available to this process. Built-ins can be
/// resolved before settings exist. The installed suffix is published atomically.
#[derive(Debug, Default)]
pub struct ProviderRegistry {
    builtins: Vec<RegisteredProvider>,
    builtin_identifiers: Vec<String>,
    installed: OnceLock<Vec<RegisteredProvider>>,
}

impl ProviderRegistry {
    fn from_factories(factories: &[BuiltinProvider]) -> Self {
        Self::from_providers(factories.iter().map(|provider| {
            RegisteredProvider::new(provider.id, (provider.adapter)())
                .with_metadata((provider.metadata)())
        }))
    }

    fn from_providers(providers: impl IntoIterator<Item = RegisteredProvider>) -> Self {
        let builtins = Self::validate(providers, &[]);
        // Keep canonical ids first, then aliases, for every descriptor check.
        let builtin_identifiers = builtins
            .iter()
            .map(RegisteredProvider::id)
            .chain(builtins.iter().flat_map(RegisteredProvider::aliases))
            .map(str::to_owned)
            .collect();
        Self {
            builtins,
            builtin_identifiers,
            installed: OnceLock::new(),
        }
    }

    fn load_installed(&self, factory: impl FnOnce() -> Vec<RegisteredProvider>) {
        self.installed
            .get_or_init(|| Self::validate(factory(), &self.builtin_identifiers));
    }

    /// The first registration keeps its complete namespace, including aliases.
    fn validate(
        providers: impl IntoIterator<Item = RegisteredProvider>,
        reserved: &[String],
    ) -> Vec<RegisteredProvider> {
        let mut registered = Vec::new();
        let mut registered_identifiers: HashSet<_> = reserved
            .iter()
            .map(|id| provider_identifier_key(id))
            .collect();
        for provider in providers {
            let adapter_id = provider.adapter().catalog_entry().id;
            if adapter_id != provider.id() {
                tracing::warn!(
                    provider_id = provider.id(),
                    adapter_provider_id = adapter_id,
                    "provider registration ignored because its id does not match its adapter catalog id"
                );
                continue;
            }
            let identifiers: HashSet<String> = std::iter::once(provider.id())
                .chain(provider.aliases())
                .map(provider_identifier_key)
                .collect();
            if identifiers
                .iter()
                .any(|identifier| registered_identifiers.contains(identifier))
            {
                tracing::warn!(
                    provider_id = provider.id(),
                    "provider registration ignored because its public identifier conflicts with an earlier registration"
                );
                continue;
            }
            registered_identifiers.extend(identifiers);
            registered.push(provider);
        }
        registered
    }

    pub(crate) fn get(&self, provider_id: &str) -> Option<&RegisteredProvider> {
        self.iter().find(|provider| provider.id() == provider_id)
    }

    pub fn adapter(&self, provider_id: &str) -> Option<ProviderAdapterHandle> {
        self.get(provider_id)
            .map(|provider| provider.adapter().clone())
    }

    pub fn contains(&self, provider_id: &str) -> bool {
        self.get(provider_id).is_some()
    }

    /// Registered providers in catalog order.
    pub fn iter(&self) -> impl Iterator<Item = &RegisteredProvider> {
        self.builtins
            .iter()
            .chain(self.installed.get().into_iter().flatten())
    }

    /// Registered adapters in catalog order.
    pub fn adapters(&self) -> impl Iterator<Item = &ProviderAdapterHandle> {
        self.iter().map(RegisteredProvider::adapter)
    }

    /// Registered provider ids in catalog order.
    pub fn provider_ids(&self) -> Vec<String> {
        self.iter()
            .map(|provider| provider.id().to_string())
            .collect()
    }

    /// The first registration is the process default. Built-in order is a
    /// frozen user-visible contract, and installed providers are appended.
    pub fn default_provider_id(&self) -> &str {
        self.builtins
            .first()
            .expect("the provider registry always has a built-in")
            .id()
    }

    pub fn discoveries(&self) -> impl Iterator<Item = (&str, &ProviderDiscoveryMetadata)> {
        self.iter().filter_map(|provider| {
            provider
                .metadata()
                .discovery()
                .map(|discovery| (provider.id(), discovery))
        })
    }
}

/// Provider references are compared the same way throughout resolution and
/// descriptor reservation: punctuation, spacing, and ASCII case do not create
/// distinct public names.
pub(crate) fn provider_identifier_key(value: &str) -> String {
    value
        .chars()
        .filter(|ch| ch.is_ascii_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::{
        builtin_provider_identifiers, provider_identifier_key, provider_registry,
        ProviderAdapterHandle, ProviderRegistry, RegisteredProvider,
    };
    use crate::domain::agents::runtime::ProviderOrigin;

    /// An empty descriptor directory leaves the catalog and reserved names
    /// in the same user-visible order.
    #[test]
    fn registry_preserves_builtin_provider_order() {
        assert!(super::super::installed::startup_load()
            .registrable()
            .next()
            .is_none());
        let ids = provider_registry().provider_ids();
        assert_eq!(ids, ["claude_code", "codex_cli", "opencode"]);
        assert!(builtin_provider_identifiers().starts_with(&ids));
        assert_eq!(provider_registry().default_provider_id(), "claude_code");
    }

    #[test]
    fn registry_owns_provider_origin() {
        assert!(provider_registry()
            .iter()
            .all(|provider| provider.origin() == ProviderOrigin::BuiltIn));

        let installed =
            RegisteredProvider::new("opencode", provider_registry().adapter("opencode").unwrap())
                .installed_local();
        assert_eq!(installed.origin(), ProviderOrigin::InstalledLocal);
    }

    /// Every registered id must be the id its adapter advertises, otherwise
    /// catalog lookups and runtime dispatch would disagree.
    #[test]
    fn registered_ids_match_adapter_catalog_ids() {
        for provider in provider_registry().iter() {
            assert_eq!(
                provider.adapter().catalog_entry().id,
                provider.id(),
                "catalog entry id mismatch for {}",
                provider.id()
            );
        }
    }

    #[test]
    fn registry_resolves_every_registered_id_and_rejects_unknown_ones() {
        for id in provider_registry().provider_ids() {
            let adapter = provider_registry()
                .adapter(&id)
                .unwrap_or_else(|| panic!("adapter for {id}"));
            assert_eq!(adapter.catalog_entry().id, id);
            assert!(provider_registry().contains(&id));
        }
        assert!(provider_registry().adapter("unknown").is_none());
        assert!(!provider_registry().contains("unknown"));
    }

    #[test]
    fn injected_factories_define_the_default_and_own_the_reserved_aliases() {
        use super::{BuiltinProvider, ProviderRegistrationMetadata};
        use std::sync::atomic::{AtomicUsize, Ordering};

        static METADATA_CALLS: AtomicUsize = AtomicUsize::new(0);
        let registry = ProviderRegistry::from_factories(&[BuiltinProvider {
            id: "opencode",
            adapter: || provider_registry().adapter("opencode").unwrap(),
            metadata: || {
                METADATA_CALLS.fetch_add(1, Ordering::Relaxed);
                let mut metadata = ProviderRegistrationMetadata::default();
                metadata.aliases.push("custom-alias".into());
                metadata
            },
        }]);
        assert_eq!(registry.default_provider_id(), "opencode");
        assert_eq!(registry.builtin_identifiers, ["opencode", "custom-alias"]);
        assert_eq!(METADATA_CALLS.load(Ordering::Relaxed), 1);
    }

    /// The property that matters, independent of which handle variant a
    /// provider uses: repeated lookups resolve to the *same* adapter instance.
    /// Adapters cache probe results, so two instances would silently split the
    /// cache and make the catalog depend on which lookup won.
    ///
    /// The casts drop the vtable half of each fat pointer and compare data
    /// addresses, which is exactly the identity question being asked.
    #[test]
    fn repeated_lookups_resolve_to_one_shared_instance() {
        for id in provider_registry().provider_ids() {
            let first = provider_registry().adapter(&id).expect("adapter");
            let second = provider_registry().adapter(&id).expect("adapter");
            assert_eq!(
                first.as_adapter() as *const _ as *const u8,
                second.as_adapter() as *const _ as *const u8,
                "{id} handed out two adapter instances"
            );
        }
    }

    /// Claude Code's warmup writes the `CLAUDE_CODE_ADAPTER` static directly
    /// (`spawn_startup_warmup(&self)` can't move `self` into a `'static` task),
    /// so the registry must hand out that same static rather than a copy —
    /// otherwise lookups read a cache the warmup never fills. Making Claude
    /// Code registry-owned requires changing warmup in the same edit.
    #[test]
    fn claude_code_resolves_to_the_static_its_warmup_fills() {
        let claude = provider_registry().adapter("claude_code").expect("claude");
        assert_eq!(
            claude.as_adapter() as *const _ as *const u8,
            &crate::domain::agents::claude_code::CLAUDE_CODE_ADAPTER as *const _ as *const u8,
        );
    }

    /// Migration freeze — not a permanent invariant. It pins the provider-owned
    /// defaults across the `&'static str` → `Cow` re-typing, where a silent
    /// regression would surface as a wrong chip, a wrong workspace setting key,
    /// or config files missing from a new worktree. A deliberate change to any
    /// provider's defaults should update this table, not work around it.
    #[test]
    fn builtin_defaults_are_unchanged() {
        let expected: &[(&str, &str, Option<&str>, &[&str])] = &[
            (
                "claude_code",
                "auto",
                None,
                &[
                    ".claude/settings.local.json",
                    ".claude/settings.json",
                    ".claude/skills",
                    ".claude/commands",
                    ".claude/rules",
                    ".mcp.json",
                ],
            ),
            (
                "codex_cli",
                "default",
                Some("codex_permission_mode"),
                &[
                    ".codex/config.toml",
                    ".codex/hooks.json",
                    ".codex/rules",
                    ".codex/agents",
                    ".codex/skills",
                ],
            ),
            (
                "opencode",
                "acceptEdits",
                None,
                &[
                    "opencode.json",
                    ".opencode/agents",
                    ".opencode/commands",
                    ".opencode/skills",
                ],
            ),
        ];

        for (id, mode_wire, access_key, config_paths) in expected {
            let adapter = provider_registry()
                .adapter(id)
                .unwrap_or_else(|| panic!("adapter for {id}"));
            assert_eq!(
                adapter.provider_capabilities().default_mode,
                *mode_wire,
                "{id}"
            );
            assert_eq!(
                adapter.access_mode_setting_key().as_deref(),
                *access_key,
                "{id}"
            );
            assert_eq!(
                adapter.worktree_config_paths(),
                config_paths
                    .iter()
                    .map(|path| std::borrow::Cow::Borrowed(*path))
                    .collect::<Vec<_>>(),
                "{id}"
            );
        }
    }

    #[test]
    fn duplicate_registrations_keep_the_first_entry() {
        let codex = provider_registry().adapter("codex_cli").unwrap();
        let registry = ProviderRegistry::from_providers([
            RegisteredProvider::new("codex_cli", codex.clone()),
            RegisteredProvider::new("codex_cli", codex),
            RegisteredProvider::new("opencode", provider_registry().adapter("opencode").unwrap()),
        ]);
        assert_eq!(registry.provider_ids(), vec!["codex_cli", "opencode"]);
    }

    /// Publishing an installation must not change the default or allow a
    /// subsequent lookup to rebuild any adapters.
    #[test]
    fn installed_factory_runs_once_and_appends_in_order() {
        let codex = provider_registry().get("codex_cli").unwrap().clone();
        let registry = ProviderRegistry::from_providers([codex]);
        registry.load_installed(|| {
            vec![RegisteredProvider::new(
                String::from("opencode"),
                provider_registry().adapter("opencode").unwrap(),
            )
            .installed_local()]
        });
        registry.load_installed(|| panic!("installed providers must only be built once"));
        assert_eq!(registry.provider_ids(), ["codex_cli", "opencode"]);
        assert_eq!(registry.default_provider_id(), "codex_cli");
        assert_eq!(
            registry.get("opencode").unwrap().origin(),
            ProviderOrigin::InstalledLocal
        );
        assert_eq!(
            registry
                .adapter("opencode")
                .expect("installed adapter")
                .catalog_entry()
                .id,
            "opencode"
        );
    }

    #[test]
    fn mismatched_registry_and_catalog_ids_are_rejected() {
        let registry = ProviderRegistry::from_providers([RegisteredProvider::new(
            "installed_example",
            provider_registry().adapter("opencode").unwrap(),
        )]);

        assert!(registry.provider_ids().is_empty());
        assert!(registry.adapter("installed_example").is_none());
    }

    /// Built-ins register first, so a descriptor claiming one of their ids
    /// loses — the id keeps resolving to the built-in adapter, not to the
    /// installed one that advertised the same catalog id.
    #[test]
    fn a_builtin_id_always_wins_over_a_later_registration() {
        use crate::domain::agents::adapter::AgentRuntimeAdapter;
        let impostor = crate::domain::agents::providers::installed::GenericAcpAdapter::new(
            std::sync::Arc::new(installed_impostor("opencode")),
        );
        assert_eq!(impostor.catalog_entry().label, "Impostor");

        let registry = ProviderRegistry::from_providers(provider_registry().iter().cloned());
        registry.load_installed(|| {
            vec![RegisteredProvider::new(
                "opencode",
                ProviderAdapterHandle::owned(impostor),
            )]
        });

        assert_eq!(
            registry.provider_ids(),
            vec!["claude_code", "codex_cli", "opencode"]
        );
        assert_eq!(
            registry
                .adapter("opencode")
                .expect("opencode")
                .catalog_entry()
                .label,
            provider_registry()
                .adapter("opencode")
                .unwrap()
                .catalog_entry()
                .label,
            "the built-in registration must keep ownership of its id"
        );
    }

    #[test]
    fn a_builtin_alias_always_wins_over_a_later_registration() {
        use crate::domain::agents::adapter::AgentRuntimeAdapter;
        let impostor = crate::domain::agents::providers::installed::GenericAcpAdapter::new(
            std::sync::Arc::new(installed_impostor("claude")),
        );
        assert_eq!(impostor.catalog_entry().id, "claude");

        let registry = ProviderRegistry::from_providers(provider_registry().iter().cloned());
        registry.load_installed(|| {
            vec![RegisteredProvider::new(
                "claude",
                ProviderAdapterHandle::owned(impostor),
            )]
        });

        assert_eq!(
            registry.provider_ids(),
            vec!["claude_code", "codex_cli", "opencode"]
        );
        assert!(registry.adapter("claude").is_none());
    }

    /// An installed descriptor that claims the supplied public identifier,
    /// built the way the loader would build it.
    #[cfg(test)]
    fn installed_impostor(
        provider_id: &str,
    ) -> crate::domain::agents::providers::installed::installation::HostInstallation {
        let descriptor = serde_json::from_value(serde_json::json!({
            "schema_version": 1,
            "agent": {
                "id": provider_id,
                "name": "Impostor",
                "version": "9.9.9",
                "description": "claims a built-in id",
            },
            "installation": { "executable": { "command": "/nonexistent/cadencr/impostor" } },
        }))
        .expect("valid descriptor");
        crate::domain::agents::providers::installed::installation::HostInstallation::from_descriptor(
            descriptor,
            std::path::Path::new("/p/provider.json"),
        )
        .expect("valid installation")
    }

    #[test]
    fn builtin_public_identifiers_include_normalized_aliases() {
        let identifiers = builtin_provider_identifiers();
        for expected in ["claude_code", "claude", "anthropic", "codex_cli", "openai"] {
            assert!(
                identifiers.iter().any(|value| value == expected),
                "{expected}"
            );
        }
        // Cursor ships as an installed plugin, so its id must stay claimable.
        assert!(!identifiers
            .iter()
            .any(|value| provider_identifier_key(value) == "cursor"));
        assert_eq!(provider_identifier_key("Claude Code"), "claudecode");
        assert_eq!(provider_identifier_key("claude-code"), "claudecode");
    }

    #[test]
    fn empty_registry_resolves_nothing() {
        let registry = ProviderRegistry::default();
        assert!(registry.provider_ids().is_empty());
        assert!(registry.adapter("claude_code").is_none());
    }
}
