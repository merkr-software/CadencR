//! Where custom tabs live on disk, and what an id is allowed to be.

use std::path::{Path, PathBuf};

use axum::http::StatusCode;
use cadencr_plugin_core::tab::is_valid_tab_id;

use crate::domain::plugin_bundles::members::{self, LocalFolder};
use crate::error::AppError;
use crate::shared::secure_fs::create_dir_owner_only;

/// `~/.cadencr/plugins/tabs` in production: the sibling of `plugins/themes`,
/// never inside the app bundle. Per-test isolated in test builds (see
/// `settings_store::dir::sibling_dir`) — resolve it *before* `spawn_blocking`.
pub fn tabs_dir() -> PathBuf {
    crate::domain::settings_store::dir::data_sibling_dir("plugins").join("tabs")
}

/// Where the tabs built on this machine are: `<plugins>/tabs/<id>`, and the
/// tab and page parts of the plugins under `<plugins>/bundles`. Per-test
/// isolated like [`tabs_dir`]: take it *before* `spawn_blocking`.
#[derive(Debug, Clone)]
pub struct LocalTabs {
    tabs: PathBuf,
    bundles: PathBuf,
}

impl LocalTabs {
    pub fn current() -> Self {
        Self {
            tabs: tabs_dir(),
            bundles: members::bundles_dir(),
        }
    }

    /// `<plugins>/tabs`: a folder there comes before a plugin's part of the
    /// same id.
    pub fn own_root(&self) -> &Path {
        &self.tabs
    }

    /// Every tab and page part of the plugins being built.
    pub fn bundled(&self) -> Result<Vec<members::Member>, AppError> {
        let mut parts = members::all(&self.bundles)?;
        parts.retain(members::Member::is_tab);
        Ok(parts)
    }

    /// Where tab `id` is built here, or would be: `<plugins>/tabs/<id>`.
    pub fn folder(&self, id: &str) -> Result<PathBuf, AppError> {
        let found = self.find(id)?.map(|folder| folder.directory);
        Ok(found.unwrap_or_else(|| self.tabs.join(id)))
    }

    /// Tab `id`'s folder, if it is built here. `id` must be a valid tab id.
    pub fn find(&self, id: &str) -> Result<Option<LocalFolder>, AppError> {
        LocalFolder::own_or_part(&self.tabs.join(id), || members::find_tab(&self.bundles, id))
    }
}

/// The writable folder of tab `id`'s backend, or of a page's commands (`~/.cadencr/plugins/tab-state/<id>`
/// in production), outside the tab folder: a marketplace revision is
/// immutable, and storage retention must never find a backend's files in it.
/// `id` must already be a valid tab id.
pub fn state_dir(id: &str) -> PathBuf {
    crate::domain::settings_store::dir::data_sibling_dir("plugins")
        .join("tab-state")
        .join(id)
}

/// Create [`state_dir`] `dir` and its `tab-state` parent, private to the user
/// (0700), so other users cannot list which tabs are installed.
pub fn create_state_dir(dir: &Path) -> anyhow::Result<()> {
    dir.parent().map_or(Ok(()), create_dir_owner_only)?;
    create_dir_owner_only(dir)
}

/// The folder of tab `id`. Refuses anything that is not a tab id — the id is a
/// path segment here and a URL host label in the Electron host, so `.`, `/`
/// and uppercase can never reach either.
pub fn plugin_dir(id: &str) -> Result<PathBuf, AppError> {
    resolve_plugin_directory()
        .id(id)
        .local(&LocalTabs::current())
        .managed_root(&super::managed::storage::root())
        .call()
        .map(|selected| selected.directory().to_owned())
}

pub enum PluginDirectory {
    Local(LocalFolder),
    Managed(super::managed::storage::RevisionLease),
}

impl PluginDirectory {
    pub fn directory(&self) -> &Path {
        match self {
            Self::Local(folder) => &folder.directory,
            Self::Managed(lease) => lease.directory(),
        }
    }

    pub fn into_lease(self) -> Option<super::managed::storage::RevisionLease> {
        match self {
            Self::Local(_) => None,
            Self::Managed(lease) => Some(lease),
        }
    }
}

/// Managed selection and pinning are one operation; never preflight its pointer
/// without a lease. Explicit roots preserve test-thread settings isolation when
/// this filesystem work runs on a blocking worker.
#[bon::builder]
pub fn resolve_plugin_directory(
    id: &str,
    local: &LocalTabs,
    managed_root: &Path,
) -> Result<PluginDirectory, AppError> {
    if !is_valid_tab_id(id) {
        return Err(AppError::coded(
            StatusCode::BAD_REQUEST,
            "PLUGIN_TAB_ID_INVALID",
            format!("`{id}` is not a valid custom tab id"),
        ));
    }
    if let Some(folder) = local.find(id)? {
        return Ok(PluginDirectory::Local(folder));
    }
    Ok(match super::managed::storage::lease(managed_root, id)? {
        Some(lease) => PluginDirectory::Managed(lease),
        None => PluginDirectory::Local(LocalFolder::own(local.tabs.join(id))),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tabs_dir_is_the_themes_sibling_under_plugins() {
        let dir = tabs_dir();
        assert_eq!(dir.file_name().unwrap(), "tabs");
        assert_eq!(dir.parent().unwrap().file_name().unwrap(), "plugins");
        assert_eq!(
            dir.parent().unwrap(),
            crate::domain::themes::paths::themes_dir().parent().unwrap()
        );
    }

    #[test]
    fn plugin_dir_refuses_traversal_and_non_label_ids() {
        for id in ["", "..", "../x", "a/b", "A", "-a", "a.b", "a b"] {
            assert!(plugin_dir(id).is_err(), "{id}");
        }
        assert_eq!(plugin_dir("graph").unwrap(), tabs_dir().join("graph"));
    }

    #[test]
    fn managed_resolution_pins_before_inspection_and_preserves_local_precedence() {
        use super::super::managed::storage::{self, fixtures::fixture_revision};
        let temp = tempfile::tempdir().unwrap();
        let local = LocalTabs {
            tabs: temp.path().join("local"),
            bundles: temp.path().join("bundles"),
        };
        let root = temp.path().join("managed");
        let install = |revision| {
            let (receipt, archive, files, _) =
                fixture_revision(&temp.path().join(format!("fixture-{revision}")), revision);
            storage::commit(&root, &receipt, &archive, &files).unwrap();
        };
        let resolve = || {
            resolve_plugin_directory()
                .id("graph")
                .local(&local)
                .managed_root(&root)
                .call()
                .unwrap()
        };
        install(0);
        let selected = resolve();
        assert!(matches!(selected, PluginDirectory::Managed(_)));
        let original = selected.directory().to_owned();
        install(1);
        install(2);
        assert!(original.exists());
        assert_eq!(
            cadencr_plugin_core::tab::inspect_tab_folder(selected.directory())
                .valid_manifest()
                .unwrap()
                .version,
            "1.0.0"
        );
        drop(selected);
        install(3);
        assert!(!original.exists());
        // A part of a plugin being built comes before the installed one, and a
        // folder of its own before both.
        let part = local.bundles.join("charts/graph");
        std::fs::create_dir_all(&part).unwrap();
        std::fs::write(
            local.bundles.join("charts/plugin.json"),
            r#"{"schema_version":1,"kind":"plugin","id":"charts","name":"Charts",
                "version":"1.0.0","contributes":[{"kind":"tab","path":"graph"}]}"#,
        )
        .unwrap();
        let PluginDirectory::Local(folder) = resolve() else {
            panic!("the part being built");
        };
        assert_eq!(folder.directory, part.canonicalize().unwrap());
        assert_eq!(folder.bundle.as_deref(), Some("charts"));
        std::fs::create_dir_all(local.tabs.join("graph")).unwrap();
        let PluginDirectory::Local(folder) = resolve() else {
            panic!("the tab's own folder");
        };
        assert_eq!(folder.directory, local.tabs.join("graph"));
        assert_eq!(folder.bundle, None);
    }
}
