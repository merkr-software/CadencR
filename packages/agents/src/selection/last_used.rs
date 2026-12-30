//! The controls of the last accepted user prompt, shared across projects.
use std::collections::BTreeMap;
use std::path::Path;

use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;

use super::super::adapter::{
    RuntimeCapabilities, RuntimeError, RuntimeProfileError, RuntimeSpawnConfig,
};
use super::super::permission_modes::{parse_permission_mode_wire, permission_mode_wire};
use super::super::providers::{
    model_supports_thinking_level, provider_catalog_entry_live_for_models, provider_registry,
};
use super::super::runtime::{model_setting_key, runtime_setting_key, ProviderStatus};
use super::sidebar_workspace::SidebarWorkspace;
use super::{resolve_configured_selection, ResolvedSelection, SelectionError, SelectionOrigin};
use crate::error::AppError;
use cadencr_base::{
    settings,
    settings_store::{self, file, Scope},
};

const SNAPSHOT: &str = "last_prompt_selection";

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct PromptedSelection {
    pub provider: String,
    pub model: Option<String>,
    pub profile: Option<String>,
    pub thinking_effort: Option<String>,
    pub fast_mode: bool,
    #[serde(default)]
    pub permission_mode: Option<String>,
}

/// A feature override takes precedence over the workspace's last prompted selection,
/// which applies across projects. An unconfigured workspace uses the provider default.
pub async fn resolve_selection(
    read_pool: &SqlitePool,
    cwd: Option<&Path>,
    agent_type: &str,
    feature_id: Option<i64>,
    profile: Option<&str>,
) -> Result<ResolvedSelection, SelectionError> {
    if agent_type != "session" {
        return resolve_configured_selection(read_pool, cwd, agent_type, feature_id, profile, None)
            .await;
    }
    let workspace = match feature_id {
        Some(id) => SidebarWorkspace::for_feature(read_pool, id).await?,
        None => None,
    };
    resolve_session_selection(read_pool, cwd, feature_id, profile, workspace.as_ref()).await
}

pub async fn resolve_session_selection(
    read_pool: &SqlitePool,
    cwd: Option<&Path>,
    feature_id: Option<i64>,
    profile: Option<&str>,
    workspace: Option<&SidebarWorkspace>,
) -> Result<ResolvedSelection, SelectionError> {
    if let Some(workspace) = workspace {
        if let Some(selection) = workspace
            .resolve_model(read_pool, cwd, feature_id, profile)
            .await?
        {
            return Ok(selection);
        }
    }
    if profile.is_none() {
        if let Some(saved) =
            PromptedSelection::for_new_session(read_pool, cwd, feature_id, workspace).await?
        {
            if let Some(model_id) = saved.model {
                return Ok(ResolvedSelection {
                    provider_id: saved.provider,
                    model_id,
                    provider_origin: SelectionOrigin::Global,
                    model_origin: SelectionOrigin::Global,
                });
            }
        }
    }
    resolve_configured_selection(read_pool, cwd, "session", feature_id, profile, workspace).await
}

impl PromptedSelection {
    /// The controls of a session about to start.
    pub fn starting(provider: &str, config: &RuntimeSpawnConfig) -> Self {
        Self {
            provider: provider.to_owned(),
            model: config.model.clone(),
            profile: config.profile.clone(),
            thinking_effort: config.thinking_effort.clone(),
            fast_mode: config.fast_mode,
            permission_mode: config.permission_mode.as_ref().map(permission_mode_wire),
        }
    }

    pub async fn remember(&self) -> Result<(), AppError> {
        let snapshot = serde_json::to_string(self).expect("prompt selection serializes");
        let entries = BTreeMap::from([
            (runtime_setting_key("session"), Some(self.provider.clone())),
            (
                model_setting_key("session"),
                Some(self.model.clone().unwrap_or_default()),
            ),
            (SNAPSHOT.into(), Some(snapshot)),
        ]);
        settings_store::global_set_many(&entries).await.map(drop)
    }

    /// A session spawned `read_only` starts in the mode its parent gave it. While
    /// it stays there, writing to it keeps the user's own last mode.
    pub async fn without_spawned_mode(
        mut self,
        pool: &SqlitePool,
        session_id: i64,
    ) -> Result<Self, AppError> {
        let spawned: Option<String> =
            sqlx::query_scalar("SELECT spawned_read_only_mode FROM agent_sessions WHERE id = ?")
                .bind(session_id)
                .fetch_optional(pool)
                .await?
                .flatten();
        if spawned.is_some() && spawned == self.permission_mode {
            self.permission_mode = settings_store::global_inspect_document(Self::read_saved)?
                .filter(|last| last.provider == self.provider)
                .and_then(|last| last.permission_mode);
        }
        Ok(self)
    }

    /// A single file read binds all six values to the same prompt. Ignore its
    /// controls if a settings client has since edited either legacy key.
    pub async fn for_new_session(
        pool: &SqlitePool,
        cwd: Option<&Path>,
        feature_id: Option<i64>,
        workspace: Option<&SidebarWorkspace>,
    ) -> Result<Option<Self>, SelectionError> {
        let stored = settings_store::global_inspect_document(Self::read_saved);
        if matches!(stored, Ok(None)) {
            return Ok(None);
        }
        if let Some(id) = feature_id {
            for key in ["agent_runtime_session", "model_session"] {
                if settings::feature_setting(pool, id, key).await?.is_some() {
                    return Ok(None);
                }
            }
        }
        let Some(mut saved) = stored? else {
            return Ok(None);
        };
        let Some(registered) = provider_registry().get(&saved.provider) else {
            return Ok(None);
        };
        let adapter = registered.adapter();
        if workspace.is_none() && saved.profile.is_some() && adapter.default_profile_id().is_none()
        {
            return Ok(None);
        }
        // The last prompt supplies controls, while a sidebar workspace supplies
        // the account. Its inherited default follows the provider's active profile.
        let profile = match workspace {
            Some(workspace) => match workspace.profile_for(&saved.provider) {
                Some(profile) => Some(profile.to_string()),
                None => adapter
                    .active_profile_id()
                    .map_err(crate::profile_selection_error)?
                    .or_else(|| adapter.default_profile_id().map(str::to_string)),
            },
            None => saved.profile.take(),
        };
        let entry =
            match provider_catalog_entry_live_for_models(pool, cwd, profile.as_deref(), registered)
                .await
            {
                Ok(entry) => entry,
                // A saved prompt can refer to a profile that the user later deleted.
                Err(RuntimeError::Profile(RuntimeProfileError::NotFound(_)))
                    if workspace.is_none() && profile.is_some() =>
                {
                    return Ok(None)
                }
                Err(error) => return Err(crate::profile_selection_error(error).into()),
            };
        if entry.status != ProviderStatus::Available {
            return Ok(None);
        }
        let Some(model) = entry.selected_model(saved.model.as_deref()) else {
            return Ok(None);
        };
        saved.profile = profile;
        saved.model = Some(model.id.clone());
        saved.thinking_effort = saved
            .thinking_effort
            .filter(|effort| model_supports_thinking_level(&model, effort) != Some(false));
        saved.fast_mode &= model.supports_fast_mode == Some(true);
        saved.permission_mode = saved
            .permission_mode
            .filter(|mode| carries_over(&registered.adapter().provider_capabilities(), mode));
        Ok(Some(saved))
    }

    fn read_saved(
        doc: &serde_json::Map<String, serde_json::Value>,
    ) -> Result<Option<Self>, AppError> {
        let Some(raw) = file::read_scalar(doc, Scope::Workspace, SNAPSHOT)? else {
            return Ok(None);
        };
        let saved: Self = serde_json::from_str(&raw).map_err(|_| {
            file::invalid_settings(format!(
                "Invalid {SNAPSHOT} setting; fix it via \"Edit JSON\""
            ))
        })?;
        let provider = file::read_scalar(doc, Scope::Workspace, "agent_runtime_session")?;
        let model = file::read_scalar(doc, Scope::Workspace, "model_session")?
            .filter(|model| !model.is_empty());
        Ok((provider.as_deref() == Some(&saved.provider) && model == saved.model).then_some(saved))
    }
}

/// Whether a new conversation starts in the mode of the last prompt. The
/// read-only sandbox is given to a session by the agent that spawned it, never
/// picked by the user: messaging that session must not lock the next one.
fn carries_over(capabilities: &RuntimeCapabilities, mode: &str) -> bool {
    parse_permission_mode_wire(mode).is_some_and(|mode| !capabilities.is_sandboxed(&mode))
}

#[cfg(test)]
mod tests {
    use super::{carries_over, PromptedSelection};
    use crate::adapter::RuntimeCapabilities;
    use cadencr_base::settings_store;

    fn prompted(provider: &str, model: Option<&str>) -> PromptedSelection {
        PromptedSelection {
            provider: provider.into(),
            model: model.map(Into::into),
            profile: None,
            thinking_effort: None,
            fast_mode: false,
            permission_mode: None,
        }
    }

    #[tokio::test]
    async fn records_the_prompted_pair_as_the_workspace_selection() {
        prompted("claude_code", Some("opus"))
            .remember()
            .await
            .unwrap();
        assert_eq!(
            settings_store::global_get("agent_runtime_session").as_deref(),
            Some("claude_code")
        );
        assert_eq!(
            settings_store::global_get("model_session").as_deref(),
            Some("opus")
        );
    }

    #[tokio::test]
    async fn a_provider_default_model_clears_the_previous_pick() {
        prompted("claude_code", Some("opus"))
            .remember()
            .await
            .unwrap();
        prompted("codex", None).remember().await.unwrap();
        assert_eq!(
            settings_store::global_get("agent_runtime_session").as_deref(),
            Some("codex")
        );
        assert_eq!(
            settings_store::global_get("model_session").unwrap_or_default(),
            ""
        );
    }

    #[tokio::test]
    async fn a_deleted_saved_profile_is_ignored_but_an_invalid_one_stops_selection() {
        let pool = sqlx::SqlitePool::connect_lazy("sqlite::memory:").unwrap();
        PromptedSelection {
            profile: Some("work".into()),
            ..prompted("claude_code", Some("opus"))
        }
        .remember()
        .await
        .unwrap();
        let read = || PromptedSelection::for_new_session(&pool, None, None, None);
        assert_eq!(read().await.unwrap(), None);

        settings_store::global_modify_object("profiles", |profiles| {
            profiles.insert("work".into(), serde_json::json!({"ENV_KEY": []}));
            Ok(())
        })
        .await
        .unwrap();
        let error = read().await.unwrap_err();
        assert_eq!(error.code(), "SETTINGS_INVALID");
        assert!(error.to_string().contains("work"));
    }

    #[test]
    fn a_read_only_sandbox_does_not_carry_over_to_a_new_conversation() {
        let sandboxed = RuntimeCapabilities {
            sandboxed_ask: true,
            ..Default::default()
        };
        assert!(!carries_over(&sandboxed, "ask"));
        assert!(carries_over(&sandboxed, "plan"));
        // Elsewhere "ask" is a mode the user picks.
        assert!(carries_over(&RuntimeCapabilities::default(), "ask"));
        assert!(!carries_over(&sandboxed, "unknown"));
    }

    /// Writing to a council member must not start the next conversation in Plan.
    #[tokio::test]
    async fn the_mode_a_parent_gave_a_reader_is_not_the_users_own() {
        let pool = crate::shared::test_db::migrated_pool().await;
        sqlx::raw_sql(
            "INSERT INTO projects (id, name, path) VALUES (1, 'p', '/tmp/p');
             INSERT INTO features (id, project_id, title) VALUES (2, 1, 'Council A');
             INSERT INTO agent_sessions (id, feature_id, agent_type, status, spawned_read_only_mode)
             VALUES (3, 2, 'session', 'running', 'plan'), (4, 2, 'session', 'running', NULL);",
        )
        .execute(&pool)
        .await
        .unwrap();
        let prompted = |provider: &str, mode: &str| PromptedSelection {
            provider: provider.into(),
            model: Some("opus".into()),
            profile: None,
            thinking_effort: None,
            fast_mode: false,
            permission_mode: Some(mode.into()),
        };
        prompted("claude_code", "acceptEdits")
            .remember()
            .await
            .unwrap();
        let kept = |provider: &'static str, mode: &'static str, session: i64| {
            let selection = prompted(provider, mode);
            let pool = pool.clone();
            async move {
                selection
                    .without_spawned_mode(&pool, session)
                    .await
                    .unwrap()
                    .permission_mode
            }
        };
        assert_eq!(
            kept("claude_code", "plan", 3).await.as_deref(),
            Some("acceptEdits")
        );
        // Another provider's modes mean nothing to this one.
        assert_eq!(kept("opencode", "plan", 3).await, None);
        // The user moved the member to another mode, or picked Plan themselves.
        assert_eq!(
            kept("claude_code", "default", 3).await.as_deref(),
            Some("default")
        );
        assert_eq!(
            kept("claude_code", "plan", 4).await.as_deref(),
            Some("plan")
        );
    }

    #[test]
    fn legacy_snapshot_without_permission_mode_deserializes() {
        let parsed: super::PromptedSelection = serde_json::from_str(
            r#"{"provider":"antigravity","model":"gemini-4-neon","profile":null,"thinking_effort":"high","fast_mode":false}"#,
        )
        .unwrap();
        assert_eq!(parsed.provider, "antigravity");
        assert_eq!(parsed.model.as_deref(), Some("gemini-4-neon"));
        assert_eq!(parsed.permission_mode, None);
    }
}
