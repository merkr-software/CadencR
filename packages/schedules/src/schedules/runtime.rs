//! Resolves the provider/model/thinking triple for a conversation a schedule
//! creates.
//!
//! A schedule may pin any of them. One that pins neither agent nor model starts
//! on the pair "New session" would use when the run fires, the same pair the
//! editor's model chip shows, rather than on a hardcoded provider or the CLI's
//! own default.

use std::path::Path;

use sqlx::SqlitePool;

use crate::error::AppError;
use crate::schedules::models::ScheduleTarget;
use crate::schedules::pins::{access_mode_for, model_for, permission_mode_for, trimmed};
use cadencr_agents::providers::{
    canonical_provider_or_error, configured_access_mode, default_provider_id,
    resolve_effective_provider, resolve_requested_model_entry_or_provider_default, runtime_adapter,
};
use cadencr_agents::runtime::runtime_setting_key;
use cadencr_agents::selection::{resolve_session_selection, sidebar_workspace::SidebarWorkspace};
use cadencr_agents::{ResolvedSelection, SelectionOrigin};
use cadencr_base::settings;
use cadencr_projects::projects::service::resolve_project_root;

#[derive(Debug, Clone)]
pub struct ScheduleRuntime {
    pub provider: String,
    pub model: Option<String>,
    pub thinking_level: Option<String>,
    pub profile: Option<String>,
    pub permission_mode: Option<String>,
    pub codex_permission_mode: Option<String>,
    pub overrides: cadencr_agents::adapter::RuntimeConfigOverrides,
}

/// The inputs to runtime resolution that must stay paired with the provider
/// used for Auto placement, even if the project changes workspace meanwhile.
pub(super) struct RuntimeSelection {
    pub(super) provider: String,
    workspace: Option<SidebarWorkspace>,
    inherited: Option<ResolvedSelection>,
}

pub(super) async fn resolve(
    read_pool: &SqlitePool,
    project_id: i64,
    project_path: &str,
    target: &ScheduleTarget,
    selected: Option<RuntimeSelection>,
) -> Result<ScheduleRuntime, AppError> {
    let RuntimeSelection {
        provider,
        workspace,
        inherited,
    } = match selected {
        Some(selected) => selected,
        None => select(read_pool, project_id, project_path, target).await?,
    };
    // A pin wins over a sidebar workspace default and the globally active profile.
    let pinned_profile = trimmed(target.profile.as_deref());
    let selected_profile = pinned_profile.as_deref().or_else(|| {
        workspace
            .as_ref()
            .and_then(|workspace| workspace.profile_for(&provider))
    });
    let adapter = runtime_adapter(&provider)
        .ok_or_else(|| AppError::BadRequest(format!("provider '{provider}' is unavailable")))?;
    let profile = adapter
        .resolve_profile(selected_profile, Path::new(project_path))
        .await
        .map_err(cadencr_agents::profile_selection_error)?
        .map(|resolved| resolved.identity);
    let (model, pinned_model) = resolve_model(
        read_pool,
        project_path,
        &provider,
        profile.as_deref(),
        target,
        inherited.as_ref(),
    )
    .await?;
    let capabilities = adapter
        .workspace_capabilities(Path::new(project_path))
        .await
        .map_err(|error| AppError::BadRequest(error.to_string()))?;
    let permission_mode =
        permission_mode_for(&provider, &capabilities, target.permission_mode.as_deref())?;
    let codex_permission_mode = access_mode(&*adapter, &capabilities, target)?;
    Ok(ScheduleRuntime {
        provider,
        model,
        thinking_level: trimmed(target.thinking_level.as_deref()),
        profile,
        permission_mode,
        codex_permission_mode,
        overrides: cadencr_agents::adapter::RuntimeConfigOverrides {
            model: pinned_model,
            thinking_effort: trimmed(target.thinking_level.as_deref()),
            fast_mode: None,
        },
    })
}

/// The pair "New session" would start on, for a schedule that pins neither
/// agent nor model.
///
/// Use the project's workspace defaults when the schedule can inherit them.
/// A schedule that pins its agent skips this selection and uses that agent's
/// default. A pinned profile supplies its own model catalog.
async fn new_session_selection(
    read_pool: &SqlitePool,
    target: &ScheduleTarget,
    workspace: Option<&SidebarWorkspace>,
) -> Result<Option<ResolvedSelection>, AppError> {
    if trimmed(target.provider.as_deref()).is_some() || trimmed(target.model.as_deref()).is_some() {
        return Ok(None);
    }
    let pinned_profile = trimmed(target.profile.as_deref());
    // Older schedules can pin a profile without a provider. Keep the global
    // selection for these pins so a project move cannot reinterpret the account.
    let workspace_defaults = workspace.filter(|_| pinned_profile.is_none());
    Ok(Some(
        resolve_session_selection(
            read_pool,
            None,
            None,
            pinned_profile.as_deref(),
            workspace_defaults,
        )
        .await?,
    ))
}

/// The model the run starts on, and the override that pins it.
///
/// A pinned model is validated like any pin. Otherwise the run takes the
/// inherited model when the catalog of the run's own profile and project (or
/// the provider's built-in list) has it, and that catalog's default when it
/// doesn't, rather than failing a run that used to start. Leaving the model
/// unset, as this used to, let the CLI pick its own default: the chip said
/// Haiku and the run used Opus.
///
/// Like "New session" (`session_init::provider::effective_selection`), the run
/// always gets a concrete model, but only a chosen one is pinned in the
/// overrides: a default leaves the profile's own configuration in charge where
/// the provider has one.
async fn resolve_model(
    read_pool: &SqlitePool,
    project_path: &str,
    provider: &str,
    profile: Option<&str>,
    target: &ScheduleTarget,
    inherited: Option<&ResolvedSelection>,
) -> Result<(Option<String>, Option<String>), AppError> {
    if let Some(pinned) = trimmed(target.model.as_deref()) {
        let model = model_for(
            read_pool,
            Some(project_path),
            provider,
            Some(&pinned),
            profile,
        )
        .await?;
        return Ok((model, Some(pinned)));
    }
    let model = resolve_requested_model_entry_or_provider_default(
        read_pool,
        Some(Path::new(project_path)),
        provider,
        inherited.map(|selection| selection.model_id.as_str()),
        profile,
    )
    .await?
    .map(|entry| entry.id);
    let chosen = inherited.is_some_and(|selection| {
        selection.model_origin != SelectionOrigin::ProviderDefault
            && model.as_deref() == Some(selection.model_id.as_str())
    });
    Ok((model.clone(), model.filter(|_| chosen)))
}

/// Choose the provider and capture its inherited workspace values before placement.
pub(super) async fn select_for_project(
    read_pool: &SqlitePool,
    project_id: i64,
    target: &ScheduleTarget,
) -> Result<RuntimeSelection, AppError> {
    let path = resolve_project_root(read_pool, project_id).await?;
    select(read_pool, project_id, &path.to_string_lossy(), target).await
}

async fn select(
    read_pool: &SqlitePool,
    project_id: i64,
    project_path: &str,
    target: &ScheduleTarget,
) -> Result<RuntimeSelection, AppError> {
    let workspace = SidebarWorkspace::for_project(project_id)?;
    let inherited = new_session_selection(read_pool, target, workspace.as_ref()).await?;
    let provider = resolve_provider(
        read_pool,
        project_id,
        project_path,
        target,
        inherited.as_ref(),
    )
    .await?;
    Ok(RuntimeSelection {
        provider,
        workspace,
        inherited,
    })
}

async fn resolve_provider(
    read_pool: &SqlitePool,
    project_id: i64,
    project_path: &str,
    target: &ScheduleTarget,
    inherited: Option<&ResolvedSelection>,
) -> Result<String, AppError> {
    if let Some(requested) = trimmed(target.provider.as_deref()) {
        return canonical_provider_or_error(&requested)
            .map_err(|error| AppError::BadRequest(error.to_string()));
    }
    if let Some(selection) = inherited {
        return Ok(selection.provider_id.clone());
    }
    let configured = settings::resolve_setting(
        read_pool,
        &runtime_setting_key("session"),
        None,
        Some(project_id),
        Some(default_provider_id()),
    )
    .await?
    .unwrap_or_else(|| default_provider_id().to_string());
    let effective = resolve_effective_provider(
        read_pool,
        Some(Path::new(project_path)),
        configured,
        target.model.as_deref(),
    )
    .await;
    canonical_provider_or_error(&effective).map_err(|error| AppError::BadRequest(error.to_string()))
}

/// The access mode the created session starts in.
///
/// A pin wins; otherwise the provider's configured default is carried forward,
/// because the session row is what the spawn path reads — leaving it empty
/// would start the run in the CLI's own default rather than the one the user
/// chose in settings. Providers without an access axis resolve to `None` and
/// the column keeps its `'default'` literal.
fn access_mode(
    adapter: &dyn cadencr_agents::adapter::AgentRuntimeAdapter,
    capabilities: &cadencr_agents::adapter::RuntimeCapabilities,
    target: &ScheduleTarget,
) -> Result<Option<String>, AppError> {
    if let Some(pinned) = access_mode_for(capabilities, target.access_mode.as_deref())? {
        return Ok(Some(pinned));
    }
    if capabilities.access.is_none() {
        return Ok(None);
    }
    Ok(capabilities
        .access_mode(None, configured_access_mode(adapter)?)
        .map(|mode| cadencr_agents::adapter::access_mode_wire(&mode).to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::schedules::repository::test_support::daily_new_conversation;
    use cadencr_agents::resolve_selection;
    use cadencr_agents::selection::PromptedSelection;
    use cadencr_conversations::test_support::fixture;

    const PROJECT_PATH: &str = "/tmp/proj";

    /// What a user prompt on `model` records as the workspace's last-used
    /// selection: the snapshot the chip's query reads first.
    async fn last_prompt_on(provider: &str, model: &str) {
        PromptedSelection {
            provider: provider.into(),
            model: Some(model.into()),
            profile: None,
            thinking_effort: None,
            fast_mode: false,
            permission_mode: None,
        }
        .remember()
        .await
        .unwrap();
    }

    async fn run_for(target: &ScheduleTarget) -> (SqlitePool, ScheduleRuntime) {
        let (pool, project_id, _) = fixture().await;
        let mut target = target.clone();
        target.project_id = Some(project_id);
        let runtime = resolve(&pool, project_id, PROJECT_PATH, &target, None)
            .await
            .unwrap();
        (pool, runtime)
    }

    fn unpinned() -> ScheduleTarget {
        daily_new_conversation(0, "09:00").target
    }

    #[tokio::test]
    async fn a_new_conversation_schedule_inherits_its_workspace_profile_unless_pinned() {
        use cadencr_agents::claude_code::profiles::upsert_profile;
        use cadencr_base::settings_store::global_set;

        upsert_profile("scheduled-work", &Default::default())
            .await
            .unwrap();
        let config = serde_json::json!({
            "workspaces": [{"id": "default",
                "defaultProfile": {"providerId": "claude_code", "profileId": "scheduled-work"}}],
            "projectWorkspaceIds": {}
        });
        global_set("sidebar_workspaces", &config.to_string())
            .await
            .unwrap();

        let mut target = unpinned();
        target.provider = Some("claude_code".into());
        let (_, runtime) = run_for(&target).await;
        assert_eq!(runtime.profile.as_deref(), Some("scheduled-work"));

        target.profile = Some("default".into());
        let (_, runtime) = run_for(&target).await;
        assert_eq!(runtime.profile.as_deref(), Some("default"));
    }

    #[tokio::test]
    async fn auto_keeps_the_selection_it_placed_when_the_project_moves() {
        cadencr_claude_code::ClaudeCodeAdapter::with_static_catalog_for_test(
            check_auto_selection_after_project_move(),
        )
        .await;
    }

    async fn check_auto_selection_after_project_move() {
        use cadencr_agents::claude_code::profiles::upsert_profile;
        use cadencr_base::settings_store::global_set;

        let (pool, project_id, _) = fixture().await;
        upsert_profile("scheduled-work", &Default::default())
            .await
            .unwrap();
        let config = |assignments| {
            serde_json::json!({
                "workspaces": [
                    {"id": "default",
                     "defaultModel": {"providerId": "claude_code", "modelId": "sonnet"}},
                    {"id": "studio",
                     "defaultModel": {"providerId": "claude_code", "modelId": "haiku"},
                     "defaultProfile": {"providerId": "claude_code", "profileId": "scheduled-work"}}
                ],
                "projectWorkspaceIds": assignments
            })
            .to_string()
        };
        global_set(
            "sidebar_workspaces",
            &config(serde_json::json!({(project_id.to_string()): "studio"})),
        )
        .await
        .unwrap();
        let mut target = unpinned();
        target.project_id = Some(project_id);
        target.node = Some("auto".into());
        let selection = select(&pool, project_id, PROJECT_PATH, &target)
            .await
            .unwrap();
        assert_eq!(selection.provider, "claude_code");
        let placed = selection.inherited.as_ref().unwrap();
        assert_eq!(placed.model_id, "haiku");
        assert_eq!(placed.model_origin, SelectionOrigin::Project);

        global_set("sidebar_workspaces", &config(serde_json::json!({})))
            .await
            .unwrap();
        let fresh = select(&pool, project_id, PROJECT_PATH, &target)
            .await
            .unwrap();
        let fresh = fresh.inherited.unwrap();
        assert_eq!(fresh.model_id, "sonnet");
        assert_eq!(fresh.model_origin, SelectionOrigin::Project);
        let runtime = resolve(&pool, project_id, PROJECT_PATH, &target, Some(selection))
            .await
            .unwrap();
        assert_eq!(runtime.provider, "claude_code");
        assert_eq!(runtime.model.as_deref(), Some("haiku"));
        assert_eq!(runtime.profile.as_deref(), Some("scheduled-work"));
        assert_eq!(runtime.overrides.model.as_deref(), Some("haiku"));
        assert!(target.provider.is_none() && target.model.is_none() && target.profile.is_none());
    }

    /// Found in QA: the chip showed the "New session" model (Haiku) for a
    /// schedule that pinned none, but the run left the model unset and the CLI
    /// started on its own default (Opus).
    #[tokio::test]
    async fn an_unpinned_schedule_runs_on_the_model_its_chip_shows() {
        last_prompt_on("claude_code", "haiku").await;
        let (pool, runtime) = run_for(&unpinned()).await;
        // What the chip reads: `GET /api/agent-runtime/selection`, unscoped.
        let chip = resolve_selection(&pool, None, "session", None, None)
            .await
            .unwrap();

        assert_eq!(runtime.provider, chip.provider_id);
        assert_eq!(runtime.model.as_deref(), Some(chip.model_id.as_str()));
        if chip.provider_id == "claude_code" {
            assert_eq!(chip.model_id, "haiku");
            assert_eq!(runtime.overrides.model.as_deref(), Some("haiku"));
        }
    }

    /// A schedule pinned to an agent but not a model runs on that agent's
    /// default, which is what its chip shows, never on another agent's pick.
    #[tokio::test]
    async fn a_schedule_pinned_to_an_agent_runs_on_its_default_model() {
        last_prompt_on("claude_code", "haiku").await;
        let mut target = unpinned();
        target.provider = Some("claude_code".into());
        let (pool, runtime) = run_for(&target).await;
        let default = resolve_requested_model_entry_or_provider_default(
            &pool,
            Some(Path::new(PROJECT_PATH)),
            "claude_code",
            None,
            runtime.profile.as_deref(),
        )
        .await
        .unwrap()
        .map(|entry| entry.id);

        assert_eq!(runtime.provider, "claude_code");
        assert_eq!(runtime.model, default);
        // A default is not a choice: nothing pins it over the profile's own.
        assert_eq!(runtime.overrides.model, None);
    }

    #[tokio::test]
    async fn a_pinned_model_wins_over_the_new_session_selection() {
        last_prompt_on("claude_code", "haiku").await;
        let mut target = unpinned();
        target.provider = Some("claude_code".into());
        target.model = Some("sonnet".into());
        let (_, runtime) = run_for(&target).await;

        assert_eq!(runtime.model.as_deref(), Some("sonnet"));
        assert_eq!(runtime.overrides.model.as_deref(), Some("sonnet"));
    }

    /// An inherited model the run's catalog doesn't list (say, one only another
    /// profile's gateway serves) falls back to the default, which is then not a
    /// choice to pin over the profile's own configuration.
    #[tokio::test]
    async fn an_inherited_model_the_catalog_lacks_falls_back_unpinned() {
        let (pool, _, _) = fixture().await;
        let inherited = ResolvedSelection {
            provider_id: "claude_code".into(),
            model_id: "not-a-model".into(),
            provider_origin: SelectionOrigin::Global,
            model_origin: SelectionOrigin::Global,
        };
        let default = resolve_requested_model_entry_or_provider_default(
            &pool,
            Some(Path::new(PROJECT_PATH)),
            "claude_code",
            None,
            None,
        )
        .await
        .unwrap()
        .map(|entry| entry.id);

        let (model, pinned) = resolve_model(
            &pool,
            PROJECT_PATH,
            "claude_code",
            None,
            &unpinned(),
            Some(&inherited),
        )
        .await
        .unwrap();

        assert_eq!(model, default);
        assert_eq!(pinned, None);
    }
}
