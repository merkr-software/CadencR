//! Defaults of user-defined sidebar workspaces, shared by new-session entry points.

use std::{collections::HashMap, path::Path};

use serde::Deserialize;
use sqlx::SqlitePool;

use super::{provider_is_available, ResolvedSelection, SelectionError, SelectionOrigin};
use crate::domain::{
    agents::{
        providers::{canonical_provider_or_error, provider_model_catalog_entry},
        runtime::{model_setting_key, runtime_setting_key},
    },
    features::repository::project_id_for_feature,
    settings, settings_store,
};
use crate::error::AppError;

const SETTING_KEY: &str = "sidebar_workspaces";
const DEFAULT_WORKSPACE_ID: &str = "default";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Configuration {
    workspaces: Vec<SidebarWorkspace>,
    project_workspace_ids: HashMap<String, String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SidebarWorkspace {
    id: String,
    default_model: Option<ModelPreference>,
    default_profile: Option<ProfilePreference>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ModelPreference {
    provider_id: String,
    model_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProfilePreference {
    provider_id: String,
    profile_id: String,
}

impl Configuration {
    fn read() -> Result<Option<Self>, AppError> {
        let Some(raw) = settings_store::global_read(SETTING_KEY)?.filter(|raw| !raw.is_empty())
        else {
            return Ok(None);
        };
        let config: Self = serde_json::from_str(&raw).map_err(|error| {
            settings_store::file::invalid_settings(format!(
                "Invalid {SETTING_KEY} setting: {error}"
            ))
        })?;
        Ok(Some(config))
    }

    fn into_project(self, project_id: i64) -> Option<SidebarWorkspace> {
        let workspace_id = self
            .project_workspace_ids
            .get(&project_id.to_string())
            .filter(|id| self.workspaces.iter().any(|workspace| workspace.id == **id))
            .map_or(DEFAULT_WORKSPACE_ID, String::as_str);
        self.workspaces
            .into_iter()
            .find(|workspace| workspace.id == workspace_id)
    }
}

impl SidebarWorkspace {
    pub(crate) fn for_project(project_id: i64) -> Result<Option<Self>, AppError> {
        Ok(Configuration::read()?.and_then(|config| config.into_project(project_id)))
    }

    pub(crate) async fn for_feature(
        pool: &SqlitePool,
        feature_id: i64,
    ) -> Result<Option<Self>, AppError> {
        let Some(config) = Configuration::read()? else {
            return Ok(None);
        };
        match project_id_for_feature(pool, feature_id).await {
            Ok(project_id) => Ok(config.into_project(project_id)),
            Err(AppError::NotFound(_)) => Ok(None),
            Err(error) => Err(error),
        }
    }

    pub(crate) fn profile_for(&self, provider: &str) -> Option<&str> {
        self.default_profile
            .as_ref()
            .filter(|preference| preference.provider_id == provider)
            .map(|preference| preference.profile_id.as_str())
    }

    /// A feature's own model and provider settings take precedence.
    pub(crate) async fn resolve_model(
        &self,
        pool: &SqlitePool,
        cwd: Option<&Path>,
        feature_id: Option<i64>,
        profile: Option<&str>,
    ) -> Result<Option<ResolvedSelection>, SelectionError> {
        let Some(preference) = &self.default_model else {
            return Ok(None);
        };
        if let Some(feature_id) = feature_id {
            for key in [runtime_setting_key("session"), model_setting_key("session")] {
                if settings::feature_setting(pool, feature_id, &key)
                    .await?
                    .is_some()
                {
                    return Ok(None);
                }
            }
        }
        let Ok(provider_id) = canonical_provider_or_error(&preference.provider_id) else {
            return Ok(None);
        };
        let profile = profile.or_else(|| self.profile_for(&provider_id));
        if !provider_is_available(pool, cwd, profile, &provider_id).await? {
            return Ok(None);
        }
        let model = provider_model_catalog_entry(
            pool,
            cwd,
            &provider_id,
            Some(&preference.model_id),
            profile,
        )
        .await?;
        Ok(model.map(|model| ResolvedSelection {
            provider_id,
            model_id: model.id,
            provider_origin: SelectionOrigin::Project,
            model_origin: SelectionOrigin::Project,
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::Configuration;

    #[test]
    fn selects_the_defaults_of_the_project_workspace() {
        let value = serde_json::json!({
            "workspaces": [
                {"id": "default", "defaultModel": {"providerId": "codex_cli", "modelId": "first"}},
                {"id": "other", "defaultModel": {"providerId": "codex_cli", "modelId": "second"},
                    "defaultProfile": {"providerId": "codex_cli", "profileId": "other-codex"}},
                {"id": "profile-only", "defaultProfile": {"providerId": "claude_code", "profileId": "claude-profile"}},
                {"id": "empty"}
            ],
            "projectWorkspaceIds": {"1": "other", "2": "profile-only", "3": "deleted-workspace", "5": "empty"}
        });
        let workspace = |project_id| {
            serde_json::from_value::<Configuration>(value.clone())
                .unwrap()
                .into_project(project_id)
        };

        let other = workspace(1).unwrap();
        assert_eq!(other.profile_for("codex_cli"), Some("other-codex"));
        assert_eq!(other.profile_for("claude_code"), None);
        assert_eq!(other.default_model.unwrap().model_id, "second");

        let profile_only = workspace(2).unwrap();
        assert_eq!(
            profile_only.profile_for("claude_code"),
            Some("claude-profile")
        );
        assert!(profile_only.default_model.is_none());
        for project_id in [3, 4] {
            assert_eq!(
                workspace(project_id)
                    .unwrap()
                    .default_model
                    .unwrap()
                    .model_id,
                "first"
            );
        }
        let empty = workspace(5).unwrap();
        assert!(empty.default_model.is_none());
        assert!(empty.default_profile.is_none());
    }
}
