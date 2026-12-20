use serde::{Deserialize, Serialize};

use super::spawn_session::SpawnSessionRequest;
use super::trimmed_optional;
use crate::app_state::AppState;
use crate::domain::agents::adapter::{access_mode_wire, LegacyAccessMode, RuntimeAccessMode};
use crate::domain::agents::providers::{
    canonical_provider_or_error, default_provider_id, provider_model_catalog_entry,
    resolve_model_or_error_for_profile, runtime_adapter, ProviderAdapterHandle, CODEX_PROVIDER_ID,
};
use crate::domain::settings_store::{self, file, Scope};
use crate::error::AppError;

/// A resolved target project the spawned session will be created in. Also the
/// wire shape returned in the response's `project` field.
#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub(super) struct TargetProject {
    pub(super) id: i64,
    pub(super) name: String,
    pub(super) path: String,
}

#[derive(Debug, Default, Deserialize)]
pub(super) struct SpawnBranch {
    pub(super) mode: Option<String>,
    pub(super) base: Option<String>,
    pub(super) reuse_branch: Option<String>,
}

impl SpawnBranch {
    /// Work in the existing worktree of `branch`.
    pub(super) fn reuse_worktree(branch: String) -> Self {
        Self {
            mode: Some("reuse_worktree".to_string()),
            base: None,
            reuse_branch: Some(branch),
        }
    }
}

/// The runtime a spawn asks for; every field may be left to the defaults.
#[derive(Debug, Default, Clone, Copy)]
pub(super) struct RuntimeRequest<'a> {
    pub(super) provider: Option<&'a str>,
    pub(super) model: Option<&'a str>,
    pub(super) thinking_level: Option<&'a str>,
    pub(super) profile: Option<&'a str>,
}

impl SpawnSessionRequest {
    pub(super) fn runtime_request(&self) -> RuntimeRequest<'_> {
        RuntimeRequest {
            provider: self.provider.as_deref(),
            model: self.model.as_deref(),
            thinking_level: self.thinking_level.as_deref(),
            profile: self.profile.as_deref(),
        }
    }
}

#[derive(Debug, Clone)]
pub(super) struct SpawnRuntimeSelection {
    pub(super) model: Option<String>,
    pub(super) thinking_level: Option<String>,
    pub(super) effective_provider: String,
    pub(super) adapter: ProviderAdapterHandle,
    pub(super) profile: Option<String>,
}

pub(super) fn branch_worktree_settings(
    branch: Option<&SpawnBranch>,
) -> Result<(String, Option<String>, Option<String>), AppError> {
    let default_branch = SpawnBranch::default();
    let branch = branch.unwrap_or(&default_branch);
    let mode = branch.mode.as_deref().unwrap_or("none");
    let worktree_mode = match mode {
        "none" | "skip" => "skip",
        "new" | "new_project_branch" | "new_worktree" => "new",
        "reuse" | "reuse_worktree" => "reuse",
        "pushed_branch" => {
            return Err(AppError::BadRequest(
                "pushed_branch places a session on another machine: pass node".to_string(),
            ))
        }
        other => {
            return Err(AppError::BadRequest(format!(
                "unsupported branch mode '{other}'"
            )))
        }
    };
    if worktree_mode == "reuse" && trimmed_optional(branch.reuse_branch.as_deref()).is_none() {
        return Err(AppError::BadRequest(
            "branch.reuse_branch is required for reuse_worktree".to_string(),
        ));
    }
    let base_branch = if worktree_mode == "new" {
        trimmed_optional(branch.base.as_deref())
    } else {
        None
    };
    Ok((
        worktree_mode.to_string(),
        trimmed_optional(branch.reuse_branch.as_deref()),
        base_branch,
    ))
}

/// Resolve the project a spawned session should land in. Explicit selectors
/// win: `target_project_id` / `target_project_path` (both must agree when
/// supplied). When neither is given, the spawn lands in the caller's own
/// project: agents running in managed worktrees cannot reliably derive their
/// project from the filesystem (issue #210), so the source session is the
/// authoritative fallback. Errors are phrased to point the agent at
/// `workspace_list_projects` for valid targets.
pub(super) async fn resolve_target_project(
    pool: &sqlx::SqlitePool,
    source_project_id: i64,
    target_project_id: Option<i64>,
    target_project_path: Option<&str>,
) -> Result<TargetProject, AppError> {
    let target_path = target_project_path
        .map(str::trim)
        .filter(|path| !path.is_empty());

    let target = match (target_project_id, target_path) {
        (Some(id), _) => fetch_project_by_id(pool, id).await?.ok_or_else(|| {
            AppError::BadRequest(format!(
                "No CadencR project has id {id}. Call workspace_list_projects to see available project ids, names, and paths."
            ))
        })?,
        (None, Some(path)) => fetch_project_by_path(pool, path).await?.ok_or_else(|| {
            AppError::BadRequest(format!(
                "No CadencR project is registered at path '{path}'. The path must exactly match a project root; call workspace_list_projects to see registered project paths."
            ))
        })?,
        (None, None) => fetch_project_by_id(pool, source_project_id)
            .await?
            .ok_or_else(|| {
                AppError::internal(format!(
                    "source session's project {source_project_id} no longer exists"
                ))
            })?,
    };

    // When both selectors are supplied the path acts as a confirmation guard so
    // an agent cannot accidentally target the wrong project by a stale id.
    if let (Some(id), Some(path)) = (target_project_id, target_path) {
        if target.path != path {
            return Err(AppError::BadRequest(format!(
                "project_id {id} resolves to path '{}', which does not match the supplied project_path '{path}'. Supply only one of project_id/project_path, or make them consistent.",
                target.path
            )));
        }
    }

    Ok(target)
}

pub(super) async fn fetch_project_by_id(
    pool: &sqlx::SqlitePool,
    id: i64,
) -> Result<Option<TargetProject>, AppError> {
    Ok(
        sqlx::query_as::<_, TargetProject>("SELECT id, name, path FROM projects WHERE id = ?")
            .bind(id)
            .fetch_optional(pool)
            .await?,
    )
}

async fn fetch_project_by_path(
    pool: &sqlx::SqlitePool,
    path: &str,
) -> Result<Option<TargetProject>, AppError> {
    Ok(
        sqlx::query_as::<_, TargetProject>("SELECT id, name, path FROM projects WHERE path = ?")
            .bind(path)
            .fetch_optional(pool)
            .await?,
    )
}

/// The runtime of a spawned session. `source`, the local session that
/// spawns it (none for one handed over by another machine), lends its
/// conversation's provider and its profile.
pub(super) async fn resolve_spawn_runtime(
    state: &AppState,
    source: Option<&super::scope::SessionScope>,
    target_project: &TargetProject,
    body: RuntimeRequest<'_>,
) -> Result<SpawnRuntimeSelection, AppError> {
    let provider = trimmed_optional(body.provider)
        .map(|provider| canonical_provider_or_error(&provider))
        .transpose()
        .map_err(|error| AppError::BadRequest(error.to_string()))?;
    let effective_provider = match &provider {
        Some(provider) => provider.clone(),
        None => {
            let raw_provider =
                effective_spawn_provider(state, source, target_project, body).await?;
            canonical_provider_or_error(&raw_provider)
                .map_err(|error| AppError::BadRequest(error.to_string()))?
        }
    };
    let inherited_profile = match source.filter(|_| body.profile.is_none()) {
        Some(source) => {
            let source_runtime: Option<(Option<String>, Option<String>)> =
                sqlx::query_as("SELECT runtime_provider, profile FROM agent_sessions WHERE id = ?")
                    .bind(source.session_id)
                    .fetch_optional(&state.read_pool)
                    .await?;
            source_runtime
                .filter(|(provider, _)| provider.as_deref() == Some(effective_provider.as_str()))
                .and_then(|(_, profile)| profile)
        }
        None => None,
    };
    let requested_profile =
        trimmed_optional(body.profile).or_else(|| trimmed_optional(inherited_profile.as_deref()));
    let adapter = runtime_adapter(&effective_provider).ok_or_else(|| {
        AppError::BadRequest(format!("provider '{effective_provider}' is unavailable"))
    })?;
    let profile = adapter
        .resolve_profile(
            requested_profile.as_deref(),
            std::path::Path::new(&target_project.path),
        )
        .await
        .map_err(AppError::from_profile)?
        .map(|resolved| resolved.identity);
    let (model, model_entry) = match trimmed_optional(body.model) {
        Some(model) => {
            let (model, catalog_entry) = resolve_model_or_error_for_profile(
                &state.read_pool,
                Some(std::path::Path::new(&target_project.path)),
                &effective_provider,
                &model,
                profile.as_deref(),
            )
            .await?;
            (Some(model), Some(catalog_entry))
        }
        None => {
            let entry = provider_model_catalog_entry(
                &state.read_pool,
                Some(std::path::Path::new(&target_project.path)),
                &effective_provider,
                None,
                profile.as_deref(),
            )
            .await?;
            (None, entry)
        }
    };
    let thinking_level = super::spawn_thinking::resolve(
        state,
        &effective_provider,
        model_entry,
        body.thinking_level,
    )
    .await?;
    Ok(SpawnRuntimeSelection {
        model,
        thinking_level,
        effective_provider,
        adapter,
        profile,
    })
}

pub(super) struct ResolvedCodexAccessMode {
    pub(super) mode: Option<String>,
    /// True when the request explicitly asked for an access mode higher than
    /// the user-configured default (currently only explicit `fullAccess` when
    /// the configured default is not `fullAccess`).
    pub(super) escalates_above_default: bool,
}

pub(super) async fn codex_permission_mode_for_spawn(
    state: &AppState,
    runtime: &SpawnRuntimeSelection,
    requested: Option<&str>,
) -> Result<ResolvedCodexAccessMode, AppError> {
    let Some(policy) = runtime.adapter.legacy_access_mode() else {
        return Ok(ResolvedCodexAccessMode {
            mode: None,
            escalates_above_default: false,
        });
    };
    let default_mode = configured_default(state, &policy).await?;
    let mode = match trimmed_optional(requested) {
        Some(raw) => resolve_mode(&policy, Some(&raw))?,
        None => default_mode.clone(),
    };
    Ok(ResolvedCodexAccessMode {
        mode: Some(access_mode_wire(&mode).to_owned()),
        escalates_above_default: is_above_default(mode, default_mode),
    })
}

/// The peer decides which provider runs. Check an explicit legacy mode here
/// against this machine's default even if the caller uses another provider.
pub(super) async fn codex_mode_escalates(
    state: &AppState,
    requested: &str,
) -> Result<bool, AppError> {
    let policy = runtime_adapter(CODEX_PROVIDER_ID)
        .and_then(|adapter| adapter.legacy_access_mode())
        .ok_or_else(|| AppError::internal("missing access mode policy for peer spawn"))?;
    let requested = resolve_mode(&policy, Some(requested))?;
    Ok(is_above_default(
        requested,
        configured_default(state, &policy).await?,
    ))
}

async fn configured_default(
    state: &AppState,
    policy: &LegacyAccessMode,
) -> Result<RuntimeAccessMode, AppError> {
    let configured = crate::domain::settings::resolve_setting(
        &state.read_pool,
        policy.setting_key,
        None,
        None,
        None,
    )
    .await?;
    resolve_mode(policy, configured.as_deref())
}

fn resolve_mode(
    policy: &LegacyAccessMode,
    value: Option<&str>,
) -> Result<RuntimeAccessMode, AppError> {
    (policy.resolve)(value).map_err(|error| AppError::BadRequest(error.to_string()))
}

fn is_above_default(requested: RuntimeAccessMode, default_mode: RuntimeAccessMode) -> bool {
    requested == RuntimeAccessMode::FullAccess && default_mode != RuntimeAccessMode::FullAccess
}

/// Preflight the settings that the initial dispatch can already resolve
/// without a conversation or worktree. Launch errors after creation still
/// belong to the new conversation so it can be retried in place.
pub(super) fn preflight_spawn_worktree(
    target_project: &TargetProject,
    worktree_mode: &str,
) -> Result<(), AppError> {
    // Reuse may already have a prepared worktree; new always needs provisioning.
    if worktree_mode != "new" {
        return Ok(());
    }
    let path = settings_store::paths::project_file_for_name(
        &settings_store::global_dir(),
        &target_project.name,
    );
    settings_store::cache::inspect_document(&path, |doc| {
        if let Some(doc) = doc {
            file::read_scalar(doc, Scope::Project, "branch_prefix")?;
            file::read_scalar(doc, Scope::Project, "setup_worktree")?;
        }
        Ok(())
    })
}

async fn effective_spawn_provider(
    state: &AppState,
    source: Option<&super::scope::SessionScope>,
    target_project: &TargetProject,
    body: RuntimeRequest<'_>,
) -> Result<String, AppError> {
    if let Some(provider) = trimmed_optional(body.provider) {
        return Ok(provider);
    }
    // Only inherit the caller's feature-level override when spawning inside the
    // same project; otherwise the workspace's last-used provider applies.
    let feature_scope = source
        .filter(|source| target_project.id == source.project_id)
        .map(|source| source.feature_id);
    match crate::domain::agents::resolve_selection(
        &state.read_pool,
        Some(std::path::Path::new(&target_project.path)),
        "session",
        feature_scope,
        None,
    )
    .await
    {
        Ok(selection) => Ok(selection.provider_id),
        Err(error @ crate::domain::agents::SelectionError::NoModelAvailable { .. }) => {
            // The provider may have resolved fine while its catalog is empty;
            // keep the user's configured provider only when the whole
            // resolution failed, and never hide the reason.
            tracing::warn!(
                target_project_id = target_project.id,
                %error,
                "selection resolution failed for spawn; falling back to the default provider"
            );
            Ok(default_provider_id().to_string())
        }
        Err(error) => Err(error.into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn branch_worktree_settings_preserves_base_branch_for_new_worktree() {
        let branch = SpawnBranch {
            mode: Some("new_worktree".to_string()),
            base: Some("main".to_string()),
            reuse_branch: None,
        };

        let settings = branch_worktree_settings(Some(&branch)).unwrap();

        assert_eq!(settings.0, "new");
        assert_eq!(settings.1, None);
        assert_eq!(settings.2.as_deref(), Some("main"));
    }

    async fn seed_projects_pool() -> sqlx::SqlitePool {
        let pool = sqlx::SqlitePool::connect("sqlite::memory:").await.unwrap();
        sqlx::raw_sql(
            r#"
            CREATE TABLE projects (id INTEGER PRIMARY KEY, name TEXT NOT NULL, path TEXT NOT NULL);
            INSERT INTO projects (id, name, path) VALUES
                (7, 'Caller', '/repos/caller'),
                (9, 'Target', '/repos/target');
            "#,
        )
        .execute(&pool)
        .await
        .unwrap();
        pool
    }

    // Regression for issue #210: agents in managed worktrees guessed their
    // project by lexical path ancestry and hit non-git projects. Omitting the
    // target must fall back to the caller's own project instead.
    #[tokio::test]
    async fn resolve_target_project_defaults_to_caller_project() {
        let pool = seed_projects_pool().await;
        let target = resolve_target_project(&pool, 7, None, None).await.unwrap();
        assert_eq!(target.id, 7);
        assert_eq!(target.name, "Caller");
    }

    #[tokio::test]
    async fn resolve_target_project_by_id_selects_project() {
        let pool = seed_projects_pool().await;
        let target = resolve_target_project(&pool, 7, Some(9), None)
            .await
            .unwrap();
        assert_eq!(target.id, 9);
        assert_eq!(target.name, "Target");
    }

    #[tokio::test]
    async fn resolve_target_project_by_path_selects_project() {
        let pool = seed_projects_pool().await;
        let target = resolve_target_project(&pool, 7, None, Some("  /repos/target  "))
            .await
            .unwrap();
        assert_eq!(target.id, 9);
    }

    #[tokio::test]
    async fn resolve_target_project_unknown_id_points_at_workspace_list() {
        let pool = seed_projects_pool().await;
        let error = resolve_target_project(&pool, 7, Some(404), None)
            .await
            .unwrap_err();
        assert!(matches!(error, AppError::BadRequest(_)));
        assert!(error.to_string().contains("workspace_list_projects"));
    }

    #[tokio::test]
    async fn resolve_target_project_unknown_path_points_at_workspace_list() {
        let pool = seed_projects_pool().await;
        let error = resolve_target_project(&pool, 7, None, Some("/nope"))
            .await
            .unwrap_err();
        assert!(matches!(error, AppError::BadRequest(_)));
        assert!(error.to_string().contains("workspace_list_projects"));
    }

    #[tokio::test]
    async fn resolve_target_project_rejects_inconsistent_id_and_path() {
        let pool = seed_projects_pool().await;
        let error = resolve_target_project(&pool, 7, Some(9), Some("/repos/caller"))
            .await
            .unwrap_err();
        assert!(matches!(error, AppError::BadRequest(_)));
        assert!(error.to_string().contains("does not match"));
    }
}
