use std::borrow::Cow;
use std::path::PathBuf;
use std::sync::Arc;

use cli_discovery::DiscoverySpec;

use super::{ProviderDiscoveryMetadata, ProviderRegistrationMetadata};
use crate::auth_probe::ProviderAuthProbe;
#[cfg(any(test, feature = "test-support"))]
pub use crate::claude_code::PROVIDER_ID as DEFAULT_PROVIDER;
pub use crate::codex::PROVIDER_ID as CODEX_PROVIDER_ID;
use crate::extensions::ExtensionCli;
use crate::relocation::ProviderRelocator;
use crate::updates::native_cli::{LatestVersionSource, NativeCliUpdater};

pub fn claude_metadata_with_discovery(
    spec: DiscoverySpec,
    apply_override: fn(Option<PathBuf>),
) -> ProviderRegistrationMetadata {
    ProviderRegistrationMetadata {
        aliases: aliases(&["claude", "claude-code", "Claude Code", "anthropic"]),
        model_guidance: Some(Cow::Borrowed(
            "Use catalog aliases such as opus, opus[1m], sonnet, haiku, or default.",
        )),
        // Checked at each release, like every light naming model.
        light_model: Some(Cow::Borrowed("haiku")),
        extra_models: Some(|pool| {
            Box::pin(crate::claude_code::custom_models::list_custom_models(pool))
        }),
        ..with_native_updates(
            discovery("claude", "claude_cli_path", spec, apply_override),
            crate::claude_code::updates::latest_version,
            &["update"],
        )
    }
    .with_extensions(Arc::new(crate::claude_code::extensions::ClaudeExtensions))
    .with_relocator(Arc::new(crate::claude_code::relocation::ClaudeRelocator))
    .with_auth_probe(Arc::new(crate::claude_code::auth_status::ClaudeAuthProbe))
}

pub fn codex_metadata(
    spec: DiscoverySpec,
    apply_override: fn(Option<PathBuf>),
) -> ProviderRegistrationMetadata {
    ProviderRegistrationMetadata {
        aliases: aliases(&["codex", "codex-cli", "Codex CLI", "openai"]),
        model_guidance: Some(Cow::Borrowed(
            "Use bare Codex/OpenAI-style model ids advertised by the Codex app-server, for example gpt-5.5.",
        )),
        // The cheapest model of the Codex catalog, for auto-naming. Checked at
        // each release (`release` skill); naming falls back to the default
        // model whenever the live catalog stops listing it.
        light_model: Some(Cow::Borrowed("gpt-6-luna")),
        ..with_native_updates(
            discovery("codex", "codex_cli_path", spec, apply_override),
            crate::codex::updates::latest_version,
            &["update"],
        )
    }
    .with_extensions(Arc::new(crate::codex::extensions::CodexExtensions))
    .with_relocator(Arc::new(
        crate::codex::relocation::CodexRelocator,
    ))
    .with_auth_probe(Arc::new(
        crate::codex::auth_status::CodexAuthProbe,
    ))
}

pub fn opencode_metadata() -> ProviderRegistrationMetadata {
    let bindings = crate::opencode::bindings();
    ProviderRegistrationMetadata {
        aliases: aliases(&["open-code", "OpenCode", "open"]),
        model_guidance: Some(Cow::Borrowed(
            "Use OpenCode provider/model ids such as default/default or other ids shown by OpenCode's model catalog.",
        )),
        ..with_native_updates(
            discovery(
                "opencode",
                "opencode_cli_path",
                (bindings.discovery)(),
                bindings.set_binary_override,
            ),
            crate::opencode::updates::latest_version,
            &["upgrade"],
        )
    }
    .with_auth_probe(Arc::new(
        crate::opencode::auth_status::OpenCodeAuthProbe,
    ))
}

impl ProviderRegistrationMetadata {
    fn with_extensions(mut self, extensions: Arc<dyn ExtensionCli>) -> Self {
        self.extensions = Some(extensions);
        self
    }

    fn with_relocator(mut self, relocator: Arc<dyn ProviderRelocator>) -> Self {
        self.relocator = Some(relocator);
        self
    }

    fn with_auth_probe(mut self, probe: Arc<dyn ProviderAuthProbe>) -> Self {
        self.auth_probe = Some(probe);
        self
    }
}

/// Discovery plus the provider's native CLI updater, which upgrades the same
/// binary discovery selects using the CLI's own `update_args` subcommand.
fn with_native_updates(
    discovery: ProviderDiscoveryMetadata,
    latest_version: LatestVersionSource,
    update_args: &'static [&'static str],
) -> ProviderRegistrationMetadata {
    let updater = NativeCliUpdater::builder()
        .discovery(discovery.clone())
        .latest_version(latest_version)
        .update_args(update_args)
        .build();
    ProviderRegistrationMetadata {
        updater: Some(Arc::new(updater)),
        discovery: Some(discovery),
        ..ProviderRegistrationMetadata::default()
    }
}

fn aliases(values: &'static [&'static str]) -> Vec<Cow<'static, str>> {
    values.iter().copied().map(Cow::Borrowed).collect()
}

fn discovery(
    discovery_id: &'static str,
    setting_key: &'static str,
    spec: DiscoverySpec,
    apply_override: fn(Option<PathBuf>),
) -> ProviderDiscoveryMetadata {
    ProviderDiscoveryMetadata {
        discovery_id: Cow::Borrowed(discovery_id),
        setting_key: Cow::Borrowed(setting_key),
        spec,
        apply_override,
    }
}
