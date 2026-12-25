//! The folder of a new plugin of several parts: its manifest and documents, and
//! each part written by its own kind's scaffold.

use std::path::Path;

use cadencr_plugin_core::plugin::{
    PluginManifest, PluginMember, PluginMemberKind, MANIFEST_FILE_NAME, SUPPORTED_SCHEMA_VERSION,
};

use crate::domain::agents::providers::development::part as provider;
use crate::domain::plugin_tabs::scaffold::{self as tab, ScaffoldInput};
use crate::domain::themes::models::ThemeDocument;
use crate::domain::themes::{scaffold as theme_scaffold, store as theme_store};
use crate::error::AppError;

/// The version every part's scaffold starts at.
const VERSION: &str = "0.1.0";

/// What a new plugin is made of.
pub struct NewBundle<'a> {
    pub name: &'a str,
    pub description: Option<&'a str>,
    /// In the order `plugin.json` lists them.
    pub kinds: &'a [PluginMemberKind],
    /// The theme part's document, when `kinds` has one.
    pub theme: Option<&'a NewTheme>,
}

pub struct NewTheme {
    pub document: ThemeDocument,
    /// The user theme it duplicates, whose images it needs.
    pub copy_assets_from: Option<String>,
}

/// The id, and folder name, of plugin `id`'s part of this kind.
pub fn part_id(id: &str, kind: PluginMemberKind) -> String {
    let suffix = match kind {
        PluginMemberKind::Provider => "agent",
        other => other.as_str(),
    };
    format!("{id}-{suffix}")
}

pub fn manifest(id: &str, input: &NewBundle<'_>) -> PluginManifest {
    PluginManifest {
        schema_version: SUPPORTED_SCHEMA_VERSION,
        kind: "plugin".into(),
        id: id.into(),
        name: input.name.into(),
        version: VERSION.into(),
        description: input.description.map(str::to_owned),
        contributes: input
            .kinds
            .iter()
            .map(|kind| {
                let path = part_id(id, *kind);
                PluginMember {
                    kind: kind.as_str().into(),
                    descriptor: (*kind == PluginMemberKind::Provider)
                        .then(|| format!("{path}/{path}.json")),
                    path,
                }
            })
            .collect(),
    }
}

/// What the tab scaffold needs for a tab or page part.
pub fn tab_input<'a>(id: &'a str, input: &NewBundle<'a>, page: bool) -> ScaffoldInput<'a> {
    ScaffoldInput {
        id,
        name: input.name,
        description: input.description,
        page,
    }
}

/// Write plugin `id` into the (empty, existing) folder `dir`. `plugin.json`
/// comes last: until then Cadencr sees no part.
pub async fn write(dir: &Path, id: &str, input: &NewBundle<'_>) -> Result<(), AppError> {
    for kind in input.kinds {
        let part = part_id(id, *kind);
        let folder = dir.join(&part);
        std::fs::create_dir(&folder).map_err(|error| cannot_write(&folder, &error))?;
        match kind {
            PluginMemberKind::Tab | PluginMemberKind::Page => {
                let page = *kind == PluginMemberKind::Page;
                tab::write(&folder, &tab_input(&part, input, page)).await?;
            }
            PluginMemberKind::Provider => provider::write(&folder, &part, input.name)?,
            PluginMemberKind::Theme => {
                let theme = input
                    .theme
                    .ok_or_else(|| AppError::internal("a theme part needs a document"))?;
                write_theme(&folder, theme).await?;
            }
            PluginMemberKind::Lsp => {
                return Err(AppError::internal("no language server scaffold"));
            }
        }
    }
    let parts = parts_list(id, input.kinds);
    for (name, template) in DOCUMENTS {
        let text = template
            .replace("{{NAME}}", input.name)
            .replace("{{PARTS}}", &parts);
        write_file(&dir.join(name), &text)?;
    }
    let mut json = serde_json::to_string_pretty(&manifest(id, input))
        .map_err(|error| AppError::internal(format!("serialize {MANIFEST_FILE_NAME}: {error}")))?;
    json.push('\n');
    write_file(&dir.join(MANIFEST_FILE_NAME), &json)
}

const DOCUMENTS: [(&str, &str); 5] = [
    (".gitignore", include_str!("scaffold/gitignore.tmpl")),
    ("README.md", include_str!("scaffold/README.md.tmpl")),
    (
        "INSTRUCTION.md",
        include_str!("scaffold/INSTRUCTION.md.tmpl"),
    ),
    ("AGENTS.md", include_str!("scaffold/AGENTS.md.tmpl")),
    ("CLAUDE.md", include_str!("scaffold/AGENTS.md.tmpl")),
];

async fn write_theme(folder: &Path, theme: &NewTheme) -> Result<(), AppError> {
    let source = theme.copy_assets_from.as_deref();
    theme_store::write_new(folder, &theme.document, source).await?;
    theme_scaffold::refresh(folder).await?;
    // The app's own documents and its check command: a standalone theme hides
    // them in `.git/info/exclude`, which belongs to the whole plugin here.
    let mut ignored = String::from(".*.tmp\n");
    for name in theme_scaffold::GENERATED {
        ignored.push_str(name);
        ignored.push('\n');
    }
    write_file(&folder.join(".gitignore"), &ignored)
}

fn parts_list(id: &str, kinds: &[PluginMemberKind]) -> String {
    let line = |kind: &PluginMemberKind| {
        let (what, start) = match kind {
            PluginMemberKind::Tab => ("a tab on conversation pages", "INSTRUCTION.md"),
            PluginMemberKind::Page => ("a page opened from the sidebar", "INSTRUCTION.md"),
            PluginMemberKind::Provider => ("an agent provider", "INSTRUCTION.md"),
            PluginMemberKind::Theme => ("a theme", "THEME.md"),
            PluginMemberKind::Lsp => ("a language server", "README.md"),
        };
        let part = part_id(id, *kind);
        format!("- `{part}/`: {what}. Read `{part}/{start}`.")
    };
    kinds.iter().map(line).collect::<Vec<_>>().join("\n")
}

fn write_file(path: &Path, text: &str) -> Result<(), AppError> {
    std::fs::write(path, text).map_err(|error| cannot_write(path, &error))
}

fn cannot_write(path: &Path, error: &std::io::Error) -> AppError {
    AppError::internal(format!("cannot write {}: {error}", path.display()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::themes::models::ThemeAppearance;
    use crate::domain::themes::test_support::{dracula_css_vars, dracula_xterm};
    use cadencr_plugin_core::plugin::inspect_plugin_folder;

    const KINDS: [PluginMemberKind; 4] = [
        PluginMemberKind::Tab,
        PluginMemberKind::Page,
        PluginMemberKind::Provider,
        PluginMemberKind::Theme,
    ];

    #[tokio::test]
    async fn every_part_is_valid_for_its_own_kind() {
        let root = tempfile::tempdir().unwrap();
        let theme = NewTheme {
            document: theme_store::new_document(ThemeDocument {
                schema: None,
                label: "Aurora".into(),
                appearance: ThemeAppearance::Dark,
                css_vars: dracula_css_vars(),
                xterm: dracula_xterm(),
                chrome: Default::default(),
            })
            .unwrap(),
            copy_assets_from: None,
        };
        let input = NewBundle {
            name: "Aurora",
            description: Some("Shows things."),
            kinds: &KINDS,
            theme: Some(&theme),
        };
        write(root.path(), "aurora", &input).await.unwrap();

        let report = inspect_plugin_folder(root.path());
        assert!(report.findings.is_valid(), "{:?}", report.findings);
        let paths: Vec<_> = report
            .members
            .iter()
            .map(|part| part.path.as_str())
            .collect();
        assert_eq!(
            paths,
            ["aurora-tab", "aurora-page", "aurora-agent", "aurora-theme"]
        );
        for part in &report.members[..2] {
            let tab = cadencr_plugin_core::tab::inspect_tab_folder(&part.directory);
            assert!(tab.findings.is_valid(), "{:?}", tab.findings);
            assert_eq!(tab.manifest.unwrap().version, VERSION);
        }
        let agent = report.members[2].descriptor.as_ref().unwrap();
        let agent: serde_json::Value =
            serde_json::from_slice(&std::fs::read(agent).unwrap()).unwrap();
        assert_eq!(agent["agent"]["version"], VERSION);
        assert_eq!(
            agent["installation"]["executable"]["command"],
            "bin/provider"
        );
        cadencr_plugin_core::theme::validate_theme_folder(&report.members[3].directory).unwrap();

        let readme = std::fs::read_to_string(root.path().join("README.md")).unwrap();
        assert!(readme.starts_with("# Aurora\n"), "{readme}");
        assert!(readme.contains("- `aurora-page/`: a page"), "{readme}");
        let ignored = std::fs::read_to_string(root.path().join("aurora-theme/.gitignore")).unwrap();
        assert!(ignored.contains("\nTHEME.md\n"), "{ignored}");
    }
}
