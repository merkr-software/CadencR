//! Local checks of a plugin of several parts: `plugin.json`, every part with
//! the checks of its own kind, then what binds them. The same rules as
//! `cadencr plugin validate --kind plugin`.

use std::path::Path;

use cadencr_plugin_core::plugin::{
    bind_members, describe_all, inspect_plugin_folder, MemberIdentity, PluginMemberKind,
    ResolvedMember,
};
use cadencr_plugin_core::tab::inspect_tab_folder;
use cadencr_plugin_core::ProviderDescriptor;

use super::{fail, files, pass, tab_checks, theme_checks, warning};
use crate::domain::projects::models::PublicationReadinessCheck as Check;

const MANIFEST_ID: &str = "plugin-manifest";
const MANIFEST_LABEL: &str = "Plugin manifest";
const BINDING_ID: &str = "plugin-parts";
const BINDING_LABEL: &str = "Versions and ids";

pub(super) fn checks(root: &Path) -> Vec<Check> {
    let report = inspect_plugin_folder(root);
    let Some(manifest) = report.valid_manifest() else {
        let problems = report.findings.describe_errors();
        return vec![fail(MANIFEST_ID, MANIFEST_LABEL, &problems)];
    };
    let found = format!("{} parts found.", report.members.len());
    let mut checks = vec![pass(MANIFEST_ID, MANIFEST_LABEL, &found)];
    let declared: Vec<Declared> = report.members.iter().map(Declared::read).collect();
    for (part, declared) in report.members.iter().zip(&declared) {
        let own = part_checks(part, declared).into_iter();
        checks.extend(own.map(|check| Check {
            id: format!("{}/{}", part.path, check.id),
            label: format!("{} · {}", part.path, check.label),
            ..check
        }));
    }
    let identities: Vec<_> = report
        .members
        .iter()
        .zip(&declared)
        .map(|(part, declared)| MemberIdentity {
            index: part.index,
            kind: part.kind,
            id: declared.id.as_deref(),
            version: declared.version.as_deref(),
        })
        .collect();
    let issues = bind_members(manifest, &identities);
    checks.push(if issues.is_empty() {
        pass(
            BINDING_ID,
            BINDING_LABEL,
            "Every part has its own id and the plugin's version.",
        )
    } else {
        fail(BINDING_ID, BINDING_LABEL, &describe_all(&issues))
    });
    checks
}

/// What a part's own document says it is. A part whose document cannot be read
/// says nothing here: its own checks report it.
#[derive(Default)]
struct Declared {
    id: Option<String>,
    version: Option<String>,
    is_page: bool,
}

impl Declared {
    fn read(part: &ResolvedMember) -> Self {
        match part.kind {
            PluginMemberKind::Tab | PluginMemberKind::Page => inspect_tab_folder(&part.directory)
                .manifest
                .map(|manifest| Self {
                    is_page: manifest.page().is_some(),
                    id: Some(manifest.id),
                    version: Some(manifest.version),
                }),
            PluginMemberKind::Provider => part
                .descriptor
                .as_deref()
                .and_then(|path| std::fs::read(path).ok())
                .and_then(|bytes| serde_json::from_slice::<ProviderDescriptor>(&bytes).ok())
                .map(|descriptor| Self {
                    id: Some(descriptor.agent.id),
                    version: Some(descriptor.agent.version),
                    is_page: false,
                }),
            PluginMemberKind::Theme | PluginMemberKind::Lsp => None,
        }
        .unwrap_or_default()
    }
}

fn part_checks(part: &ResolvedMember, declared: &Declared) -> Vec<Check> {
    let directory = &part.directory;
    match part.kind {
        PluginMemberKind::Tab | PluginMemberKind::Page => {
            let mut checks = tab_checks(directory);
            let wants_page = part.kind == PluginMemberKind::Page;
            if declared.id.is_some() && declared.is_page != wants_page {
                checks.push(fail(
                    "tab-kind",
                    "Kind",
                    "`plugin.json` and `tab.json` disagree on whether this is a tab or a page.",
                ));
            }
            checks
        }
        PluginMemberKind::Theme => theme_checks(directory),
        PluginMemberKind::Provider => {
            let folder = part.descriptor.as_deref().and_then(Path::parent);
            let id = declared.id.as_deref().unwrap_or_default();
            files::checks(directory, id, folder.unwrap_or(directory))
        }
        PluginMemberKind::Lsp => vec![warning(
            "lsp",
            "Language server",
            "Not checked here: run `cadencr plugin validate . --kind plugin`.",
        )],
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::projects::models::PublicationCheckStatus as Status;
    use serde_json::json;

    fn write(root: &Path, name: &str, text: &str) {
        let path = root.join(name);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    fn write_tab(root: &Path, id: &str, version: &str) {
        let manifest = json!({
            "schema_version": 1, "kind": "tab", "id": id, "name": "Aurora",
            "version": version, "api_version": 1, "entry": "dist/index.html",
        });
        write(root, &format!("{id}/tab.json"), &manifest.to_string());
        write(root, &format!("{id}/dist/index.html"), "<html></html>");
    }

    fn failed(root: &Path) -> Vec<String> {
        let failed = |check: &Check| check.status == Status::Fail;
        let checks = checks(root).into_iter().filter(failed);
        checks.map(|check| check.id).collect()
    }

    #[test]
    fn each_part_is_checked_as_its_own_kind_then_against_the_plugin() {
        let root = tempfile::tempdir().unwrap();
        let root = root.path().canonicalize().unwrap();
        assert_eq!(failed(&root), ["plugin-manifest"]);
        write_tab(&root, "aurora-tab", "1.0.0");
        let agent = json!({
            "schema_version": 1,
            "agent": {
                "id": "aurora-agent", "name": "Aurora", "version": "1.0.0", "description": "ACP",
            },
            "installation": { "executable": { "command": "bin/provider" } },
        });
        write(&root, "aurora-agent/aurora-agent.json", &agent.to_string());
        let manifest = |tab_kind: &str| {
            json!({
                "schema_version": 1, "kind": "plugin", "id": "aurora", "name": "Aurora",
                "version": "1.0.0",
                "contributes": [
                    { "kind": tab_kind, "path": "aurora-tab" },
                    {
                        "kind": "provider", "path": "aurora-agent",
                        "descriptor": "aurora-agent/aurora-agent.json",
                    },
                ],
            })
            .to_string()
        };
        write(&root, "plugin.json", &manifest("tab"));
        assert_eq!(failed(&root), ["aurora-agent/executable"], "not built yet");

        write(&root, "aurora-agent/bin/provider", "");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::Permissions::from_mode(0o755);
            std::fs::set_permissions(root.join("aurora-agent/bin/provider"), mode).unwrap();
        }
        assert!(failed(&root).is_empty());

        write_tab(&root, "aurora-tab", "1.1.0");
        assert_eq!(failed(&root), ["plugin-parts"]);
        write(&root, "plugin.json", &manifest("page"));
        assert_eq!(failed(&root), ["aurora-tab/tab-kind", "plugin-parts"]);
    }
}
