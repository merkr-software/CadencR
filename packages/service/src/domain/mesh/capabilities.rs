//! Probe what this machine can run: each registered agent provider (found,
//! version, signed in) and Git. Cheap and bounded: discovery's `--version`
//! runs and each provider's own status check, never an agent turn.
//!
//! Provider-specific probing lives in the provider adapters
//! (`ProviderAuthProbe`); this module only walks the registry.

use std::time::Duration;

use sqlx::SqlitePool;

use super::models::{GitCapability, NodeCapabilities, ProviderCapability};
use crate::domain::agents::discovery::{best_cli, read_overrides, BinaryOverrides};
use crate::domain::agents::providers::{provider_registry, RegisteredProvider};

/// Upper bound for finding one provider's CLI and reading its version.
const DISCOVERY_TIMEOUT: Duration = Duration::from_secs(15);

pub async fn probe(read_pool: &SqlitePool) -> NodeCapabilities {
    let overrides = read_overrides(read_pool).await;
    let providers = futures::future::join_all(
        provider_registry()
            .iter()
            .map(|registered| probe_provider(registered, &overrides)),
    )
    .await;
    let git = probe_git().await;
    NodeCapabilities {
        can_execute: can_execute(&providers, &git),
        providers,
        git,
        probed_at: chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true),
    }
}

/// A conversation needs Git (worktrees, diffs) and one provider that is
/// installed and not known to be signed out.
pub fn can_execute(providers: &[ProviderCapability], git: &GitCapability) -> bool {
    git.available
        && providers
            .iter()
            .any(|provider| provider.installed && provider.authenticated != Some(false))
}

async fn probe_provider(
    registered: &RegisteredProvider,
    overrides: &BinaryOverrides,
) -> ProviderCapability {
    let adapter = registered.adapter();
    let entry = adapter.catalog_entry();
    let mut capability = ProviderCapability {
        id: entry.id,
        label: entry.label,
        installed: false,
        version: None,
        authenticated: None,
        detail: None,
    };
    let Some(discovery) = registered.metadata().discovery() else {
        // An installed connector: registered from a descriptor whose
        // executable startup already found. Its sign-in is part of its own
        // session handshake.
        capability.installed = true;
        capability.detail = Some("Connector; its sign-in is checked when a session starts".into());
        return capability;
    };
    let override_path = overrides
        .get(discovery.discovery_id())
        .map(|path| path.as_path());
    let candidate =
        match tokio::time::timeout(DISCOVERY_TIMEOUT, best_cli(discovery, override_path)).await {
            Ok(Ok(Some(candidate))) => candidate,
            Ok(Ok(None)) => {
                capability.detail = Some(format!("`{}` was not found", discovery.spec().bin_name));
                return capability;
            }
            Ok(Err(error)) => {
                capability.detail = Some(format!("could not look for the CLI: {error}"));
                return capability;
            }
            Err(_) => {
                capability.detail = Some("looking for the CLI took too long".into());
                return capability;
            }
        };
    capability.installed = true;
    capability.version = candidate.version_text.clone();
    if let Some(probe) = registered.metadata().auth_probe() {
        let env = adapter.environment_for_new_session();
        let result = probe.probe(&candidate.path, env.as_ref()).await;
        capability.authenticated = result.authenticated;
        capability.detail = result.detail;
    }
    capability
}

/// `git --version` run again, off the runtime: a refresh after installing
/// Git must see it.
async fn probe_git() -> GitCapability {
    match tokio::task::spawn_blocking(crate::shared::git_cli::version::detect_uncached).await {
        Ok(Ok(version)) => GitCapability {
            available: true,
            version: Some(version.to_string_dotted()),
            detail: None,
        },
        Ok(Err(error)) => GitCapability {
            available: false,
            version: None,
            detail: Some(error),
        },
        Err(error) => GitCapability {
            available: false,
            version: None,
            detail: Some(format!("the Git check stopped: {error}")),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn provider(installed: bool, authenticated: Option<bool>) -> ProviderCapability {
        ProviderCapability {
            id: "p".into(),
            label: "P".into(),
            installed,
            version: None,
            authenticated,
            detail: None,
        }
    }

    fn git(available: bool) -> GitCapability {
        GitCapability {
            available,
            version: None,
            detail: None,
        }
    }

    #[test]
    fn executing_needs_git_and_a_usable_provider() {
        assert!(can_execute(&[provider(true, Some(true))], &git(true)));
        // Unknown sign-in still counts: the first turn will tell.
        assert!(can_execute(&[provider(true, None)], &git(true)));
        assert!(!can_execute(&[provider(true, Some(false))], &git(true)));
        assert!(!can_execute(&[provider(false, None)], &git(true)));
        assert!(!can_execute(&[provider(true, Some(true))], &git(false)));
        assert!(!can_execute(&[], &git(true)));
    }
}
