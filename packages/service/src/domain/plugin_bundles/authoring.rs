//! **Settings → Plugins → Create plugin**.
//!
//! 1. Check the whole request with the rules its files will have to pass, so a
//!    name a part would refuse never becomes a folder.
//! 2. Claim a free id: the plugin's folder name, with every part's id free too.
//!    Write the parts, `git init` and commit. A failure here removes the folder.
//! 3. Accept the permissions of the tab and page scaffolds, create the project,
//!    turn them on, and register the provider last.
//!
//! The folder outlives a failure in step 3: the error names the retry
//! ([`open`]), which finishes what is missing.

use std::path::Path;

use axum::http::StatusCode;
use cadencr_plugin_core::plugin::{validate_manifest, PluginMemberKind};
use cadencr_plugin_core::tab::is_valid_tab_id;
use sqlx::SqlitePool;

use super::members::{self, Bundle, Member};
use super::models::{CreatePluginBundleRequest, PluginBundleWorkspace};
use super::scaffold::{self, NewBundle, NewTheme};
use super::workspace;
use crate::domain::agents::providers::development::part as provider;
use crate::domain::plugin_tabs::{authoring as tab_authoring, consent, registry};
use crate::domain::projects::authoring_workspace::{claim_folder, discard_folder, owned_project};
use crate::domain::projects::models::ProjectAuthoringTarget;
use crate::domain::themes::models::CreateThemeRequest;
use crate::domain::themes::{paths as theme_paths, store as theme_store};
use crate::error::AppError;
use crate::shared::slug::slugify;

const FALLBACK_ID: &str = "my-plugin";
/// Leaves room for the parts' suffixes and a `-2`: a part's id is a slug, which
/// is at most 50 characters.
const MAX_BASE_ID_CHARS: usize = 40;

pub async fn create(
    pool: &SqlitePool,
    request: CreatePluginBundleRequest,
) -> Result<PluginBundleWorkspace, AppError> {
    let name = request.name.trim().to_owned();
    let description = request
        .description
        .map(|text| text.trim().to_owned())
        .filter(|text| !text.is_empty());
    let wanted = [
        (request.tab, PluginMemberKind::Tab),
        (request.page, PluginMemberKind::Page),
        (request.provider, PluginMemberKind::Provider),
        (request.theme.is_some(), PluginMemberKind::Theme),
    ];
    let kinds: Vec<_> = wanted
        .into_iter()
        .filter_map(|(wanted, kind)| wanted.then_some(kind))
        .collect();
    let mut input = NewBundle {
        name: &name,
        description: description.as_deref(),
        kinds: &kinds,
        theme: None,
    };
    check(&input)?;
    let theme = request.theme.map(|it| new_theme(it, &name)).transpose()?;
    input.theme = theme.as_ref();

    let root = members::bundles_dir();
    crate::shared::secure_fs::create_dir_owner_only(&root).map_err(|error| {
        AppError::internal(format!("cannot create the plugins folder: {error}"))
    })?;
    let is_free = |id: String| async move { is_free(pool, &id, input.kinds).await };
    let claimed = claim_folder(&root, &base_id(&name), is_free).await?;
    let (id, dir) =
        claimed.ok_or_else(|| invalid_name(format!("too many plugins are named like `{name}`")))?;
    if let Err(error) = populate(&dir, &id, &input).await {
        return Err(discard_folder(&dir, error).await);
    }
    finish(pool, &id).await.map_err(|error| {
        AppError::coded(
            StatusCode::CONFLICT,
            "PLUGIN_BUNDLE_SETUP_FAILED",
            format!(
                "the plugin `{id}` was created at {}, but its setup did not finish: {error}. \
                 Retry with POST /api/plugin-bundles/{id}/workspace",
                dir.display()
            ),
        )
    })
}

/// The plugin's project, created if missing ("Open project"), and the retry of
/// a creation that stopped after its folder existed: a tab or page whose setup
/// is still pending is turned on, as creation would have. A provider is
/// registered from its own button.
pub async fn open(pool: &SqlitePool, id: &str) -> Result<PluginBundleWorkspace, AppError> {
    let bundle = members::get(&members::bundles_dir(), id)?;
    let workspace = workspace::ensure_for(pool, &bundle).await?;
    turn_tabs_on(pool, &bundle, workspace.project_id).await?;
    Ok(workspace)
}

/// Make provider part `provider_id` one of this machine's providers, from the
/// next start on.
pub async fn register_provider(id: &str, provider_id: &str) -> Result<(), AppError> {
    let bundle = members::get(&members::bundles_dir(), id)?;
    let part = bundle
        .members()
        .into_iter()
        .find(|part| part.kind == PluginMemberKind::Provider && part.id == provider_id);
    match part {
        Some(part) => register(&part).await,
        None => Err(AppError::coded(
            StatusCode::NOT_FOUND,
            "PLUGIN_PROVIDER_NOT_FOUND",
            format!("the plugin `{id}` has no provider `{provider_id}`"),
        )),
    }
}

async fn register(part: &Member) -> Result<(), AppError> {
    let descriptor = part
        .descriptor
        .as_deref()
        .ok_or_else(|| AppError::internal("a provider part has a descriptor"))?;
    provider::register(&part.directory, descriptor).await
}

/// Before the providers are loaded: give this machine's copies what their parts
/// say now. A part that cannot be read keeps its last copy, and its plugin's
/// card says why.
pub async fn refresh_providers() {
    let parts = match members::all(&members::bundles_dir()) {
        Ok(parts) => parts,
        Err(error) => return tracing::warn!("cannot refresh the providers built here: {error}"),
    };
    for part in &parts {
        let Some(descriptor) = part.descriptor.as_deref() else {
            continue;
        };
        if let Err(error) = provider::refresh(&part.directory, descriptor).await {
            tracing::warn!(
                provider_id = part.id,
                "cannot refresh the provider: {error}"
            );
        }
    }
}

fn new_theme(request: CreateThemeRequest, name: &str) -> Result<NewTheme, AppError> {
    let (mut document, copy_assets_from) = request.into_document();
    document.label = name.to_owned();
    Ok(NewTheme {
        document: theme_store::new_document(document)?,
        copy_assets_from,
    })
}

/// Every rule the request can break, checked before anything is written. The
/// id is ours, so one that is always valid stands in for it.
fn check(input: &NewBundle<'_>) -> Result<(), AppError> {
    if input.kinds.is_empty() {
        return Err(AppError::coded(
            StatusCode::BAD_REQUEST,
            "PLUGIN_BUNDLE_EMPTY",
            "choose at least one part",
        ));
    }
    let findings = validate_manifest(&scaffold::manifest(FALLBACK_ID, input));
    if !findings.is_valid() {
        return Err(invalid_name(findings.describe_errors()));
    }
    for kind in input.kinds {
        match kind {
            PluginMemberKind::Tab | PluginMemberKind::Page => {
                let page = *kind == PluginMemberKind::Page;
                tab_authoring::check_manifest(&scaffold::tab_input(FALLBACK_ID, input, page))?;
            }
            PluginMemberKind::Provider => provider::check_name(input.name)?,
            PluginMemberKind::Theme | PluginMemberKind::Lsp => {}
        }
    }
    Ok(())
}

/// The id to try first: the name's slug, cut to leave room for the parts'
/// suffixes. A provider's id starts with a letter, so the plugin's does.
fn base_id(name: &str) -> String {
    let slug = slugify(name);
    let id = match slug.chars().next() {
        None => FALLBACK_ID.to_owned(),
        Some(first) if first.is_ascii_digit() => format!("plugin-{slug}"),
        Some(_) => slug,
    };
    let cut: String = id.chars().take(MAX_BASE_ID_CHARS).collect();
    cut.trim_end_matches('-').to_owned()
}

/// Whether the plugin may be called `id`: no project owns it, and every part's
/// id is free among its own kind.
async fn is_free(
    pool: &SqlitePool,
    id: &str,
    kinds: &[PluginMemberKind],
) -> Result<bool, AppError> {
    if owned_project(pool, ProjectAuthoringTarget::Plugin, id)
        .await?
        .is_some()
    {
        return Ok(false);
    }
    for kind in kinds {
        let part = scaffold::part_id(id, *kind);
        let free = match kind {
            PluginMemberKind::Tab | PluginMemberKind::Page => {
                tab_authoring::is_id_free(pool, &part).await?
            }
            PluginMemberKind::Provider => provider::is_id_free(&part)?,
            PluginMemberKind::Theme => theme_paths::theme_dir(&part)?.symlink_metadata().is_err(),
            PluginMemberKind::Lsp => true,
        };
        if !free {
            return Ok(false);
        }
    }
    Ok(true)
}

async fn populate(dir: &Path, id: &str, input: &NewBundle<'_>) -> Result<(), AppError> {
    scaffold::write(dir, id, input).await?;
    workspace::ensure_repository(dir).await
}

async fn finish(pool: &SqlitePool, id: &str) -> Result<PluginBundleWorkspace, AppError> {
    let bundle = members::get(&members::bundles_dir(), id)?;
    let parts = bundle.members();
    consent::forget_plugin(pool, &consent::PluginKey::local(id)).await?;
    for part in parts.iter().filter(|part| part.is_tab()) {
        let tab = registry::get(&part.id).await?;
        consent::accept_for_setup(pool, &part.id, &tab.require_asked()?).await?;
    }
    let workspace = workspace::ensure_for(pool, &bundle).await?;
    turn_tabs_on(pool, &bundle, workspace.project_id).await?;
    for part in &parts {
        if part.kind == PluginMemberKind::Provider {
            register(part).await?;
        }
    }
    Ok(workspace)
}

/// Turn on every tab and page whose setup is pending, in the plugin's project.
async fn turn_tabs_on(pool: &SqlitePool, bundle: &Bundle, project_id: i64) -> Result<(), AppError> {
    for part in bundle.members() {
        // A folder whose name is no tab id: the plugin's card says so.
        if !part.is_tab() || !is_valid_tab_id(&part.id) {
            continue;
        }
        let tab = registry::get(&part.id).await?;
        // A tab with a folder of its own takes the id over; it is not ours.
        if tab.bundle.as_deref() == Some(bundle.id.as_str()) {
            tab_authoring::finish_setup(pool, &tab, project_id).await?;
        }
    }
    Ok(())
}

fn invalid_name(message: String) -> AppError {
    AppError::coded(
        StatusCode::BAD_REQUEST,
        "PLUGIN_BUNDLE_NAME_INVALID",
        message,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::plugin_bundles::members::tests::write_bundle;
    use crate::domain::plugin_tabs::enablement;
    use crate::domain::plugin_tabs::test_support::{error_code, pool, write_tab};
    use crate::domain::themes::models::ThemeAppearance;
    use crate::domain::themes::test_support::{dracula_css_vars, dracula_xterm};
    use crate::shared::git_cli::run_git;
    use cadencr_plugin_core::tab::test_support::manifest_json_for;

    fn request(name: &str) -> CreatePluginBundleRequest {
        CreatePluginBundleRequest {
            name: name.into(),
            description: Some(" Shows things. ".into()),
            tab: true,
            page: true,
            provider: true,
            theme: Some(CreateThemeRequest {
                label: "Dracula".into(),
                appearance: ThemeAppearance::Dark,
                css_vars: dracula_css_vars(),
                xterm: dracula_xterm(),
                chrome: Default::default(),
                copy_assets_from: None,
            }),
        }
    }

    #[tokio::test]
    async fn every_part_of_a_new_plugin_runs_from_its_folder() {
        let pool = pool().await;
        let created = create(&pool, request("Aurora")).await.unwrap();
        assert_eq!(created.bundle_id, "aurora");
        assert_eq!(created.tab_id.as_deref(), Some("aurora-tab"));
        let dir = Path::new(&created.dir);
        let status = run_git(&["status", "--porcelain"], dir).await.unwrap();
        assert!(status.trim().is_empty(), "fully committed: {status}");

        let tab = registry::get("aurora-tab").await.unwrap();
        assert_eq!(tab.bundle.as_deref(), Some("aurora"));
        let on = |id: &'static str, project| enablement::effective(&pool, id, project);
        assert!(on("aurora-tab", created.project_id).await.unwrap());
        let page = registry::get("aurora-page").await.unwrap();
        let everywhere = enablement::resolve(&pool, &page, None).await.unwrap();
        assert!(everywhere.effective, "a page belongs to no project");

        let theme = theme_store::get("aurora-theme").await.unwrap();
        assert_eq!(theme.label.as_deref(), Some("Aurora"));
        assert_eq!(theme.bundle_id.as_deref(), Some("aurora"));
        assert!(theme.issues.is_empty(), "{:?}", theme.issues);
        assert_eq!(theme_store::list().await.unwrap().len(), 1);
        assert_eq!(
            error_code(&theme_store::delete("aurora-theme").await.unwrap_err()),
            "THEME_IN_PLUGIN"
        );
        assert!(!provider::is_id_free("aurora-agent").unwrap());

        // Every way in opens the same conversation.
        let from_tab = tab_authoring::open(&pool, "aurora-tab").await.unwrap();
        let from_theme = crate::domain::themes::workspace::ensure(&pool, "aurora-theme")
            .await
            .unwrap();
        assert_eq!(from_theme.file, "aurora-theme/theme.json");
        let again = open(&pool, "aurora").await.unwrap();
        for feature in [from_tab.feature_id, from_theme.feature_id, again.feature_id] {
            assert_eq!(feature, created.feature_id);
        }
    }

    #[tokio::test]
    async fn a_new_plugin_is_not_allowed_what_an_earlier_one_of_its_id_was() {
        let pool = pool().await;
        let earlier: cadencr_plugin_core::tab::TabManifest =
            serde_json::from_value(manifest_json_for(
                "earlier",
                serde_json::json!({
                    "network": { "allowed_origins": ["https://earlier.example"], "reasoning": "r" },
                }),
            ))
            .unwrap();
        let asked = |plugin| consent::Asked {
            manifest: &earlier,
            backend_digest: None,
            plugin: Some(plugin),
        };
        let plugin = consent::PluginKey::local("aurora");
        consent::accept(&pool, "earlier", &asked(plugin.clone()))
            .await
            .unwrap();
        let mut request = request("Aurora");
        (request.provider, request.theme) = (false, None);
        create(&pool, request).await.unwrap();
        let allowed = consent::AllowedAccess::all(&pool).await.unwrap();
        let missing = allowed
            .missing(&asked(plugin))
            .expect("its own parts are allowed");
        let missing: Vec<_> = missing.iter().map(|item| item.key()).collect();
        assert!(missing.contains(&r#"{"origin":"https://earlier.example"}"#.to_owned()));
    }

    #[tokio::test]
    async fn a_taken_part_id_moves_the_whole_plugin_to_the_next_one() {
        let pool = pool().await;
        write_tab("aurora-tab", serde_json::json!({}));
        let created = create(&pool, request("Aurora")).await.unwrap();
        assert_eq!(created.bundle_id, "aurora-2");
        assert_eq!(created.tab_id.as_deref(), Some("aurora-2-tab"));
        let second = create(&pool, request("Aurora")).await.unwrap();
        assert_eq!(second.bundle_id, "aurora-3");
    }

    #[tokio::test]
    async fn a_refused_request_leaves_no_folder() {
        let pool = pool().await;
        let mut nothing = request("Aurora");
        nothing.tab = false;
        nothing.page = false;
        nothing.provider = false;
        nothing.theme = None;
        let mut broken_theme = request("Aurora");
        broken_theme.theme.as_mut().unwrap().css_vars.clear();
        let refused = [
            (nothing, "PLUGIN_BUNDLE_EMPTY"),
            (request("  "), "PLUGIN_BUNDLE_NAME_INVALID"),
            (request(&"a".repeat(65)), "PLUGIN_BUNDLE_NAME_INVALID"),
            (request("A/B"), "INVALID_PROVIDER_DISPLAY_NAME"),
            (broken_theme, ""),
        ];
        for (request, code) in refused {
            let error = create(&pool, request).await.unwrap_err();
            assert_eq!(error.coded_error_or(""), code, "{error}");
        }
        assert!(members::list(&members::bundles_dir()).unwrap().is_empty());
    }

    #[tokio::test]
    async fn opening_finishes_an_interrupted_creation_only() {
        let pool = pool().await;
        let created = create(&pool, request("Aurora")).await.unwrap();
        let root = members::bundles_dir();
        // The same folder under another name was never set up here.
        write_bundle(&root, "copied", &[("tab", "copied-tab")]);
        std::fs::copy(
            Path::new(&created.dir).join("aurora-tab/tab.json"),
            root.join("copied/copied-tab/tab.json"),
        )
        .unwrap();
        let text = std::fs::read_to_string(root.join("copied/copied-tab/tab.json")).unwrap();
        let text = text.replace("aurora-tab", "copied-tab");
        std::fs::write(root.join("copied/copied-tab/tab.json"), text).unwrap();
        let copied = open(&pool, "copied").await.unwrap();
        assert_ne!(copied.project_id, created.project_id);
        let on = enablement::effective(&pool, "copied-tab", copied.project_id).await;
        assert!(!on.unwrap(), "a folder copied by hand turns nothing on");

        // Accepted, then stopped before it was on.
        let tab = registry::get("copied-tab").await.unwrap();
        let (_, hash) = tab.require_valid().unwrap();
        consent::record_for_setup(&pool, "copied-tab", &hash)
            .await
            .unwrap();
        open(&pool, "copied").await.unwrap();
        let on = enablement::effective(&pool, "copied-tab", copied.project_id).await;
        assert!(on.unwrap());
    }

    #[tokio::test]
    async fn a_badly_named_tab_folder_does_not_close_the_plugin() {
        let pool = pool().await;
        let root = members::bundles_dir();
        write_bundle(&root, "aurora", &[("tab", "Aurora_Tab")]);
        let opened = open(&pool, "aurora").await.unwrap();
        assert_eq!(opened.bundle_id, "aurora");
    }

    #[tokio::test]
    async fn a_provider_part_is_registered_once() {
        let pool = pool().await;
        create(&pool, request("Aurora")).await.unwrap();
        let taken = register_provider("aurora", "aurora-agent").await;
        assert_eq!(
            error_code(&taken.unwrap_err()),
            "PROVIDER_ALREADY_INSTALLED"
        );
        let missing = register_provider("aurora", "aurora-tab").await;
        assert_eq!(
            error_code(&missing.unwrap_err()),
            "PLUGIN_PROVIDER_NOT_FOUND"
        );
    }

    #[test]
    fn ids_leave_room_for_every_part() {
        assert_eq!(base_id("Aurora Suite"), "aurora-suite");
        assert_eq!(base_id("2026 Board"), "plugin-2026-board");
        assert_eq!(base_id("✨"), "my-plugin");
        let long = base_id(&format!("2{}", "Aurora ".repeat(9)));
        for kind in PluginMemberKind::ALL {
            let part = scaffold::part_id(&format!("{long}-999"), kind);
            assert_eq!(slugify(&part), part, "a slug as it is");
        }
    }
}
