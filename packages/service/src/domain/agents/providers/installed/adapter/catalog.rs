//! Workspace model discovery and catalog projections for installed ACP providers.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use crate::domain::agents::adapter::RuntimeError;
use crate::domain::agents::catalog_cache::CachedCatalog;
use crate::domain::agents::runtime::{ProviderCatalogEntry, ProviderStatus, DEFERRED_DEFAULT};

use super::super::installation::HostInstallation;
use super::super::model_discovery::{discover_models, DiscoveredModels};
use super::{GenericAcpAdapter, InstalledCatalogCache};

type Entry = CachedCatalog<Option<Arc<DiscoveredModels>>>;

impl GenericAcpAdapter {
    pub(super) async fn cached_catalog_for_cwd(&self, cwd: &Path) -> Entry {
        let local = discover_cached(&self.catalog_cache, &self.installation, cwd).await;
        if local.catalog.deferred() {
            // Even after expiry, draft reads may only peek. In particular
            // get_or_revalidate here would start a native CLI in the background.
            if let Some(known) = self.requested_catalog.cached(&cwd.to_owned()).await {
                if known.extra.is_some() && known.catalog.refresh_error.is_none() {
                    return known;
                }
            }
        }
        local
    }

    /// Only a picker request or an actual runtime launch may cross this boundary.
    pub(super) async fn request_models(
        &self,
        cwd: &Path,
    ) -> Result<Arc<DiscoveredModels>, RuntimeError> {
        let local = discover_cached(&self.catalog_cache, &self.installation, cwd).await;
        if !local.catalog.deferred() {
            return discovered(local);
        }
        let live = self
            .requested_catalog
            .get_with(&cwd.to_owned(), || probe(&self.installation, cwd, false))
            .await;
        if let Some(error) = &live.catalog.refresh_error {
            return Err(RuntimeError::new(error));
        }
        discovered(live)
    }

    pub(super) async fn discover_for_cwd(
        &self,
        cwd: &Path,
    ) -> Result<Arc<DiscoveredModels>, RuntimeError> {
        discovered(self.cached_catalog_for_cwd(cwd).await)
    }

    pub(super) fn unavailable_catalog(&self, message: impl AsRef<str>) -> ProviderCatalogEntry {
        with_installation_icon(
            &self.installation,
            ProviderCatalogEntry::unavailable(
                self.installation.provider_id(),
                self.installation.agent().name.clone(),
                message.as_ref(),
            ),
        )
    }
}

fn discovered(entry: Entry) -> Result<Arc<DiscoveredModels>, RuntimeError> {
    if let Some(discovered) = entry.extra.as_ref() {
        return Ok(Arc::clone(discovered));
    }
    Err(RuntimeError::new(
        entry
            .catalog
            .status_message
            .clone()
            .unwrap_or_else(|| "model discovery failed".to_string()),
    ))
}

pub(super) fn default_cwd() -> PathBuf {
    std::env::current_dir().unwrap_or_else(|_| PathBuf::from("/"))
}

pub(super) fn with_installation_icon(
    installation: &HostInstallation,
    mut entry: ProviderCatalogEntry,
) -> ProviderCatalogEntry {
    entry.icon_data = installation.icon_data().map(str::to_string);
    entry
}

fn discovered_catalog_entry(
    installation: &HostInstallation,
    discovered: &DiscoveredModels,
) -> ProviderCatalogEntry {
    let agent = installation.agent();
    ProviderCatalogEntry {
        id: agent.id.clone(),
        label: agent.name.clone(),
        icon_data: None,
        status: ProviderStatus::Available,
        status_message: None,
        refresh_error: None,
        modes: discovered.modes.mode_catalog(),
        access_modes: discovered.modes.access_mode_catalog(),
        models: discovered.models.clone(),
        default_model: Some(discovered.default_model.clone()),
    }
}

pub(super) async fn discover_cached(
    catalog_cache: &Arc<InstalledCatalogCache>,
    installation: &Arc<HostInstallation>,
    cwd: &Path,
) -> CachedCatalog<Option<Arc<DiscoveredModels>>> {
    let cwd_owned = cwd.to_path_buf();
    let installation = Arc::clone(installation);
    catalog_cache
        .get_or_revalidate(cwd_owned.clone(), move || {
            let installation = Arc::clone(&installation);
            let cwd = cwd_owned.clone();
            async move { probe(&installation, &cwd, true).await }
        })
        .await
}

async fn probe(
    installation: &HostInstallation,
    cwd: &Path,
    passive: bool,
) -> Result<(ProviderCatalogEntry, Option<Arc<DiscoveredModels>>), RuntimeError> {
    let executable = installation.launchable().map_err(RuntimeError::new)?;
    let discovered = discover_models(executable, cwd, passive)
        .await
        .map_err(|error| RuntimeError::new(format!("model discovery failed: {error}")))?;
    if discovered
        .models
        .iter()
        .any(|model| model.id == DEFERRED_DEFAULT)
        && (!passive || discovered.models.len() != 1)
    {
        return Err(RuntimeError::new(
            "provider returned a reserved model id instead of account models",
        ));
    }
    let entry = discovered_catalog_entry(installation, &discovered);
    Ok((entry, Some(Arc::new(discovered))))
}
