//! The parts of every bundle on disk, as their `plugin.json` names them.
//!
//! Stateless like the tab registry: every call reads the folders again, so an
//! agent adding a part to `plugin.json` is reflected by the next request.

use std::path::{Path, PathBuf};

use cadencr_plugin_core::plugin::{
    inspect_plugin_folder, is_valid_plugin_id, PluginFolderReport, PluginMemberKind, ResolvedMember,
};

use crate::error::AppError;

/// `~/.cadencr/plugins/bundles` in production, beside `plugins/tabs` and
/// `plugins/themes`. Per-test isolated in test builds: resolve it *before*
/// `spawn_blocking`.
pub fn bundles_dir() -> PathBuf {
    crate::domain::settings_store::dir::data_sibling_dir("plugins").join("bundles")
}

/// The folder of a tab, a page or a theme built on this machine.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LocalFolder {
    pub directory: PathBuf,
    /// The plugin of several parts it belongs to; `None` for a folder of its
    /// own.
    pub bundle: Option<String>,
}

impl LocalFolder {
    pub fn own(directory: PathBuf) -> Self {
        Self {
            directory,
            bundle: None,
        }
    }

    /// `own` when it exists, else the plugin's part `part` finds: a folder of
    /// its own comes before a part of the same id.
    pub fn own_or_part(
        own: &Path,
        part: impl FnOnce() -> Result<Option<Member>, AppError>,
    ) -> Result<Option<Self>, AppError> {
        match own.symlink_metadata() {
            Ok(_) => Ok(Some(Self::own(own.to_owned()))),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                Ok(part()?.map(|part| Self {
                    directory: part.directory,
                    bundle: Some(part.bundle_id),
                }))
            }
            Err(error) => Err(AppError::internal(format!(
                "cannot inspect {}: {error}",
                own.display()
            ))),
        }
    }
}

/// One bundle folder as it is now.
#[derive(Debug, Clone)]
pub struct Bundle {
    /// The folder name: what this machine knows the plugin as.
    pub id: String,
    pub report: PluginFolderReport,
}

/// One part of a bundle.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Member {
    pub bundle_id: String,
    pub kind: PluginMemberKind,
    /// What Cadencr knows it as: a tab's, a page's or a theme's folder name,
    /// a provider's descriptor file name.
    pub id: String,
    /// Relative to the bundle folder, as `plugin.json` writes it.
    pub path: String,
    pub directory: PathBuf,
    /// A provider's descriptor file.
    pub descriptor: Option<PathBuf>,
}

impl Member {
    /// Shown by the tab registry: a page is a tab folder too.
    pub fn is_tab(&self) -> bool {
        matches!(self.kind, PluginMemberKind::Tab | PluginMemberKind::Page)
    }

    fn of(bundle_id: &str, member: ResolvedMember) -> Option<Self> {
        let named = member.descriptor.as_ref().unwrap_or(&member.directory);
        let id = match member.kind {
            PluginMemberKind::Provider => named.file_stem(),
            _ => named.file_name(),
        }?;
        Some(Self {
            bundle_id: bundle_id.to_owned(),
            kind: member.kind,
            id: id.to_str()?.to_owned(),
            path: member.path,
            directory: member.directory,
            descriptor: member.descriptor,
        })
    }
}

impl Bundle {
    fn read(root: &Path, id: String) -> Self {
        let report = inspect_plugin_folder(&root.join(&id));
        Self { id, report }
    }

    /// The parts whose folder could be opened; none while `plugin.json` breaks
    /// a rule.
    pub fn members(&self) -> Vec<Member> {
        self.report
            .members
            .iter()
            .filter_map(|member| Member::of(&self.id, member.clone()))
            .collect()
    }

    /// The first part shown as a conversation tab.
    pub fn first_tab(&self) -> Option<String> {
        self.members()
            .into_iter()
            .find(|member| member.kind == PluginMemberKind::Tab)
            .map(|member| member.id)
    }
}

/// Every bundle folder under `root`, sorted by id. A folder whose name is no
/// plugin id (a dot-folder) is not one.
pub fn list(root: &Path) -> Result<Vec<Bundle>, AppError> {
    let cannot = |error: std::io::Error| {
        AppError::internal(format!(
            "cannot read the plugins folder {}: {error}",
            root.display()
        ))
    };
    let entries = match std::fs::read_dir(root) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(cannot(error)),
    };
    let mut ids = Vec::new();
    for entry in entries {
        let entry = entry.map_err(cannot)?;
        match entry.file_name().into_string() {
            Ok(id) if is_valid_plugin_id(&id) && entry.path().is_dir() => ids.push(id),
            _ => {}
        }
    }
    ids.sort();
    Ok(ids.into_iter().map(|id| Bundle::read(root, id)).collect())
}

/// Bundle `id`; 404 `PLUGIN_BUNDLE_NOT_FOUND` without its folder.
pub fn get(root: &Path, id: &str) -> Result<Bundle, AppError> {
    if !is_valid_plugin_id(id) || !root.join(id).is_dir() {
        return Err(AppError::coded(
            axum::http::StatusCode::NOT_FOUND,
            "PLUGIN_BUNDLE_NOT_FOUND",
            format!("no plugin `{id}` is being built here"),
        ));
    }
    Ok(Bundle::read(root, id.to_owned()))
}

/// Every part of every bundle under `root`, in bundle order.
pub fn all(root: &Path) -> Result<Vec<Member>, AppError> {
    Ok(list(root)?.iter().flat_map(Bundle::members).collect())
}

/// The tab or page folder that is tab `id`.
pub fn find_tab(root: &Path, id: &str) -> Result<Option<Member>, AppError> {
    find(root, |member| member.is_tab() && member.id == id)
}

/// The folder that is theme `id`.
pub fn find_theme(root: &Path, id: &str) -> Result<Option<Member>, AppError> {
    find(root, |member| {
        member.kind == PluginMemberKind::Theme && member.id == id
    })
}

fn find(root: &Path, wanted: impl Fn(&Member) -> bool) -> Result<Option<Member>, AppError> {
    Ok(all(root)?.into_iter().find(wanted))
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use serde_json::json;

    /// `<root>/<id>/plugin.json` with `parts` (`kind`, folder), each folder
    /// created empty; a provider's descriptor is `<folder>/<folder>.json`.
    pub(in crate::domain::plugin_bundles) fn write_bundle(
        root: &Path,
        id: &str,
        parts: &[(&str, &str)],
    ) -> PathBuf {
        let dir = root.join(id);
        let contributes: Vec<_> = parts
            .iter()
            .map(|(kind, folder)| {
                std::fs::create_dir_all(dir.join(folder)).unwrap();
                let mut part = json!({ "kind": kind, "path": folder });
                if *kind == "provider" {
                    let descriptor = format!("{folder}/{folder}.json");
                    std::fs::write(dir.join(&descriptor), "{}").unwrap();
                    part["descriptor"] = json!(descriptor);
                }
                part
            })
            .collect();
        let manifest = json!({
            "schema_version": 1, "kind": "plugin", "id": id, "name": id,
            "version": "0.1.0", "contributes": contributes,
        });
        std::fs::write(dir.join("plugin.json"), manifest.to_string()).unwrap();
        dir
    }

    #[test]
    fn parts_are_named_after_their_folder_or_descriptor() {
        let root = tempfile::tempdir().unwrap();
        assert!(all(&root.path().join("absent")).unwrap().is_empty());
        write_bundle(
            root.path(),
            "aurora",
            &[
                ("tab", "aurora-tab"),
                ("page", "aurora-page"),
                ("provider", "aurora-agent"),
                ("theme", "aurora-theme"),
            ],
        );
        std::fs::create_dir(root.path().join(".trash")).unwrap();
        std::fs::write(root.path().join("notes"), "").unwrap();

        let ids: Vec<_> = all(root.path())
            .unwrap()
            .into_iter()
            .map(|member| (member.kind.as_str(), member.id))
            .collect();
        let expected = [
            ("tab", "aurora-tab"),
            ("page", "aurora-page"),
            ("provider", "aurora-agent"),
            ("theme", "aurora-theme"),
        ];
        assert_eq!(ids, expected.map(|(kind, id)| (kind, id.to_string())));
        let tab = find_tab(root.path(), "aurora-tab").unwrap().unwrap();
        assert_eq!(tab.bundle_id, "aurora");
        assert!(find_tab(root.path(), "aurora-page").unwrap().is_some());
        // Ids are looked up within their kind.
        assert!(find_tab(root.path(), "aurora-theme").unwrap().is_none());
        assert!(find_theme(root.path(), "aurora-theme").unwrap().is_some());
        assert!(find_theme(root.path(), "aurora-tab").unwrap().is_none());
    }

    #[test]
    fn a_broken_manifest_is_listed_without_parts() {
        let root = tempfile::tempdir().unwrap();
        let dir = write_bundle(root.path(), "aurora", &[("tab", "aurora-tab")]);
        std::fs::write(dir.join("plugin.json"), "{").unwrap();
        let bundles = list(root.path()).unwrap();
        assert_eq!(bundles.len(), 1);
        assert!(!bundles[0].report.findings.is_valid());
        assert!(bundles[0].members().is_empty());
        assert!(get(root.path(), "aurora").is_ok());
        for missing in ["borealis", "../aurora", ""] {
            assert!(matches!(
                get(root.path(), missing),
                Err(AppError::Coded {
                    code: "PLUGIN_BUNDLE_NOT_FOUND",
                    ..
                })
            ));
        }
    }
}
