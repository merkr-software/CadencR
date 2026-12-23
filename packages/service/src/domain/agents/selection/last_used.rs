//! The controls of the last accepted user prompt, shared across projects.
use std::collections::BTreeMap;
use std::path::Path;

use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;

use super::super::adapter::{RuntimeError, RuntimeProfileError};
use super::super::permission_modes::parse_permission_mode_wire;
use super::super::providers::{
    model_supports_thinking_level, provider_catalog_entry_live_for_models, provider_registry,
};
use super::super::runtime::{model_setting_key, runtime_setting_key, ProviderStatus};
use super::sidebar_workspace::SidebarWorkspace;
use super::{resolve_configured_selection, ResolvedSelection, SelectionError, SelectionOrigin};
use crate::domain::{
    settings,
    settings_store::{self, file, Scope},
};
use crate::error::AppError;

const SNAPSHOT: &str = "last_prompt_selection";

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct PromptedSelection {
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

pub(crate) async fn resolve_session_selection(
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

/// Record a pair from callers that only know the provider and model.
pub async fn remember_session_selection(
    provider: &str,
    model: Option<&str>,
) -> Result<(), AppError> {
    persist_selection(provider, model, None).await
}

async fn persist_selection(
    provider: &str,
    model: Option<&str>,
    snapshot: Option<String>,
) -> Result<(), AppError> {
    let entries = BTreeMap::from([
        (runtime_setting_key("session"), Some(provider.to_owned())),
        (
            model_setting_key("session"),
            Some(model.unwrap_or_default().to_owned()),
        ),
        (SNAPSHOT.into(), snapshot),
    ]);
    settings_store::global_set_many(&entries).await.map(drop)
}

impl PromptedSelection {
    pub(crate) async fn remember(&self) -> Result<(), AppError> {
        let snapshot = serde_json::to_string(self).expect("prompt selection serializes");
        persist_selection(&self.provider, self.model.as_deref(), Some(snapshot)).await
    }

    /// A single file read binds all six values to the same prompt. Ignore its
    /// controls if a settings client has since edited either legacy key.
    pub(crate) async fn for_new_session(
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
                    .map_err(AppError::from_profile)?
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
                Err(error) => return Err(AppError::from_profile(error).into()),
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
            .filter(|mode| parse_permission_mode_wire(mode).is_some());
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

#[cfg(test)]
mod tests {
    use super::{remember_session_selection, PromptedSelection};
    use crate::domain::settings_store;

    #[tokio::test]
    async fn records_the_prompted_pair_as_the_workspace_selection() {
        remember_session_selection("claude_code", Some("opus"))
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
        remember_session_selection("claude_code", Some("opus"))
            .await
            .unwrap();
        remember_session_selection("codex", None).await.unwrap();
        assert_eq!(
            settings_store::global_get("agent_runtime_session").as_deref(),
            Some("codex")
        );
        assert_eq!(settings_store::global_get_nonempty("model_session"), None);
    }

    #[tokio::test]
    async fn a_deleted_saved_profile_is_ignored_but_an_invalid_one_stops_selection() {
        let pool = sqlx::SqlitePool::connect_lazy("sqlite::memory:").unwrap();
        PromptedSelection {
            provider: "claude_code".into(),
            model: Some("opus".into()),
            profile: Some("work".into()),
            thinking_effort: None,
            fast_mode: false,
            permission_mode: None,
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
