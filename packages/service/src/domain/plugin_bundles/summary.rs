//! What the settings show of each plugin being built: its problems, and for
//! every part whether Cadencr runs it, or what is missing.

use cadencr_plugin_core::plugin::PluginMemberKind;
use cadencr_plugin_core::tab::is_valid_tab_id;
use sqlx::SqlitePool;

use super::members::{self, Bundle, Member};
use super::models::{PluginBundleMember, PluginBundleMemberState as State, PluginBundleSummary};
use crate::domain::agents::providers::development::part::{self as provider, PartState};
use crate::domain::plugin_tabs::models::PluginTabStatus;
use crate::domain::plugin_tabs::{registry, summary as tab_summary};
use crate::domain::projects::authoring_workspace::owned_project;
use crate::domain::projects::models::ProjectAuthoringTarget;
use crate::domain::themes::store as theme_store;
use crate::error::AppError;

pub async fn list(pool: &SqlitePool) -> Result<Vec<PluginBundleSummary>, AppError> {
    let mut summaries = Vec::new();
    for bundle in members::list(&members::bundles_dir())? {
        summaries.push(of(pool, bundle).await?);
    }
    Ok(summaries)
}

/// One plugin the caller already read.
pub async fn of(pool: &SqlitePool, bundle: Bundle) -> Result<PluginBundleSummary, AppError> {
    let authoring_project_id =
        owned_project(pool, ProjectAuthoringTarget::Plugin, &bundle.id).await?;
    let mut members = Vec::new();
    for part in bundle.members() {
        let (state, detail) = match part.kind {
            PluginMemberKind::Tab | PluginMemberKind::Page => {
                tab_state(pool, &part, authoring_project_id).await?
            }
            PluginMemberKind::Theme => theme_state(&part).await?,
            PluginMemberKind::Provider => provider_state(&part),
            PluginMemberKind::Lsp => (State::NotSupportedLocally, None),
        };
        members.push(PluginBundleMember {
            kind: part.kind,
            id: part.id,
            path: part.path,
            state,
            detail,
        });
    }
    let manifest = bundle.report.manifest;
    Ok(PluginBundleSummary {
        name: manifest
            .as_ref()
            .map_or_else(|| bundle.id.clone(), |manifest| manifest.name.clone()),
        version: manifest.as_ref().map(|manifest| manifest.version.clone()),
        description: manifest.and_then(|manifest| manifest.description),
        dir: bundle.report.directory.to_string_lossy().into_owned(),
        authoring_project_id,
        errors: bundle.report.findings.errors,
        members,
        id: bundle.id,
    })
}

type StateAndDetail = (State, Option<String>);

/// A part whose id something else uses, in plugin `owner` or a folder of its
/// own: what runs is not the part.
fn taken_over(part: &Member, owner: Option<&str>) -> StateAndDetail {
    let place = match owner {
        Some(owner) => format!("in the plugin `{owner}`"),
        None => "with a folder of its own".to_owned(),
    };
    let detail = format!(
        "another {} {place} is called `{}` and is used instead",
        part.kind, part.id
    );
    (State::Invalid, Some(detail))
}

async fn tab_state(
    pool: &SqlitePool,
    part: &Member,
    project_id: Option<i64>,
) -> Result<StateAndDetail, AppError> {
    // Such a folder is no tab for the registry, which refuses to look it up.
    if !is_valid_tab_id(&part.id) {
        let detail = format!("`{}` is not a valid custom tab id", part.id);
        return Ok((State::Invalid, Some(detail)));
    }
    let tab = registry::get(&part.id).await?;
    if tab.bundle.as_deref() != Some(part.bundle_id.as_str()) {
        return Ok(taken_over(part, tab.bundle.as_deref()));
    }
    let is_page = tab.is_page();
    // A tab is judged where it is built; a page belongs to no project.
    let place = project_id.filter(|_| !is_page);
    let tab = tab_summary::from_tab(pool, tab, place).await?;
    if tab.status != PluginTabStatus::Valid {
        let problem = tab.errors.first().map(|issue| issue.describe());
        return Ok((State::Invalid, tab.blocked_reason.or(problem)));
    }
    if is_page != (part.kind == PluginMemberKind::Page) {
        let detail = format!(
            "`plugin.json` says {}, `tab.json` says {}",
            part.kind,
            if is_page { "page" } else { "tab" }
        );
        return Ok((State::Invalid, Some(detail)));
    }
    let state = if tab.enablement.consent_required {
        State::NeedsApproval
    } else if !tab.enablement.effective {
        State::Off
    } else if !tab.entry_present {
        State::NotBuilt
    } else {
        State::Ready
    };
    Ok((state, None))
}

async fn theme_state(part: &Member) -> Result<StateAndDetail, AppError> {
    let theme = match theme_store::get(&part.id).await {
        Ok(theme) => theme,
        Err(AppError::NotFound(reason)) => return Ok((State::Invalid, Some(reason))),
        // A folder name no theme may have.
        Err(AppError::BadRequest(reason)) => return Ok((State::Invalid, Some(reason))),
        Err(error) => return Err(error),
    };
    if theme.bundle_id.as_deref() != Some(part.bundle_id.as_str()) {
        return Ok(taken_over(part, theme.bundle_id.as_deref()));
    }
    Ok(match theme.issues.first() {
        None => (State::Ready, None),
        Some(issue) => (State::Invalid, Some(issue.describe())),
    })
}

fn provider_state(part: &Member) -> StateAndDetail {
    let Some(descriptor) = part.descriptor.as_deref() else {
        return (State::Invalid, None);
    };
    match provider::state(&part.directory, descriptor) {
        PartState::Invalid(reason) => (State::Invalid, Some(reason)),
        PartState::NotBuilt => (State::NotBuilt, None),
        PartState::NotRegistered => (State::NotRegistered, None),
        PartState::Off => (State::Off, None),
        PartState::RestartRequired => (State::RestartRequired, None),
        PartState::Ready => (State::Ready, None),
    }
}

#[cfg(test)]
mod tests {
    use std::os::unix::fs::PermissionsExt;

    use super::*;
    use crate::domain::plugin_bundles::authoring;
    use crate::domain::plugin_bundles::members::tests::write_bundle;
    use crate::domain::plugin_bundles::models::CreatePluginBundleRequest;
    use crate::domain::plugin_tabs::test_support::{pool, write_tab};

    fn states(summary: &PluginBundleSummary) -> Vec<(&str, State)> {
        let parts = summary.members.iter();
        parts.map(|part| (part.id.as_str(), part.state)).collect()
    }

    async fn only(pool: &SqlitePool) -> PluginBundleSummary {
        let mut all = list(pool).await.unwrap();
        assert_eq!(all.len(), 1);
        all.remove(0)
    }

    #[tokio::test]
    async fn parts_go_from_not_built_to_ready() {
        let pool = pool().await;
        let created = authoring::create(
            &pool,
            CreatePluginBundleRequest {
                name: "Aurora".into(),
                description: None,
                tab: true,
                page: true,
                provider: true,
                theme: None,
            },
        )
        .await
        .unwrap();
        let aurora = only(&pool).await;
        assert_eq!(aurora.name, "Aurora");
        assert_eq!(aurora.version.as_deref(), Some("0.1.0"));
        assert_eq!(aurora.authoring_project_id, Some(created.project_id));
        assert!(aurora.errors.is_empty());
        assert_eq!(
            states(&aurora),
            [
                ("aurora-tab", State::NotBuilt),
                ("aurora-page", State::NotBuilt),
                ("aurora-agent", State::NotBuilt),
            ]
        );

        let dir = std::path::Path::new(&created.dir);
        for part in ["aurora-tab", "aurora-page"] {
            std::fs::create_dir(dir.join(part).join("dist")).unwrap();
            std::fs::write(dir.join(part).join("dist/index.html"), "<html>").unwrap();
        }
        let binary = dir.join("aurora-agent/bin/provider");
        std::fs::write(&binary, "").unwrap();
        std::fs::set_permissions(&binary, PermissionsExt::from_mode(0o755)).unwrap();
        // A page asking for more waits for the user.
        let manifest = dir.join("aurora-page/tab.json");
        let text = std::fs::read_to_string(&manifest).unwrap();
        let text = text.replace("\"projects:read\"", "\"projects:read\", \"issues:read\"");
        std::fs::write(&manifest, text).unwrap();
        assert_eq!(
            states(&only(&pool).await),
            [
                ("aurora-tab", State::Ready),
                ("aurora-page", State::NeedsApproval),
                ("aurora-agent", State::Ready),
            ]
        );

        // Built again since it was loaded.
        let later = std::time::SystemTime::now() + std::time::Duration::from_secs(60);
        let rebuilt = std::fs::File::options().write(true).open(&binary).unwrap();
        rebuilt.set_modified(later).unwrap();
        let aurora = only(&pool).await;
        assert_eq!(states(&aurora)[2], ("aurora-agent", State::RestartRequired));
    }

    #[tokio::test]
    async fn problems_are_said_part_by_part() {
        let pool = pool().await;
        let root = members::bundles_dir();
        let dir = write_bundle(
            &root,
            "aurora",
            &[
                ("tab", "aurora-tab"),
                ("page", "own-page"),
                ("theme", "aurora-theme"),
                ("provider", "aurora-agent"),
                ("lsp", "aurora-lsp"),
                ("tab", "Aurora_Tab"),
            ],
        );
        write_tab("own-page", serde_json::json!({}));
        let aurora = only(&pool).await;
        assert_eq!(aurora.authoring_project_id, None);
        let expected = [
            ("aurora-tab", State::Invalid),
            ("own-page", State::Invalid),
            ("aurora-theme", State::Invalid),
            ("aurora-agent", State::Invalid),
            ("aurora-lsp", State::NotSupportedLocally),
            ("Aurora_Tab", State::Invalid),
        ];
        assert_eq!(states(&aurora), expected);
        for part in &aurora.members[..4] {
            assert!(part.detail.is_some(), "{part:?}");
        }
        let says = |part: usize, text: &str| {
            let detail = aurora.members[part].detail.as_deref().unwrap();
            assert!(detail.contains(text), "{detail}");
        };
        says(1, "with a folder of its own");
        says(5, "is not a valid custom tab id");

        // Two plugins with a tab of the same name: the first one has it.
        write_bundle(&root, "borealis", &[("tab", "aurora-tab")]);
        let both = list(&pool).await.unwrap();
        let detail = both[1].members[0].detail.as_deref().unwrap();
        assert!(detail.contains("in the plugin `aurora`"), "{detail}");
        std::fs::remove_dir_all(root.join("borealis")).unwrap();

        std::fs::write(dir.join("plugin.json"), "{").unwrap();
        let broken = only(&pool).await;
        assert_eq!((broken.name.as_str(), broken.members.len()), ("aurora", 0));
        assert_eq!(broken.errors.len(), 1);
    }
}
