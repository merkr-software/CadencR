use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

/// Legacy `projects.kind` used by theme projects created before durable
/// authoring metadata. New theme projects remain `kind = 'user'` and use
/// [`ProjectAuthoringTarget::Theme`] plus `plugin_id`; this constant exists only
/// so old rows can still be found without reclassifying them.
pub const THEME_PROJECT_KIND: &str = "theme";

/// The plugin content authored by an otherwise ordinary user project.
#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq, Eq, ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum ProjectAuthoringTarget {
    Theme,
    Provider,
    /// A custom tab (`docs/CUSTOM_TABS.md`); `plugin_id` is the tab id.
    Tab,
    /// A plugin of several parts (`docs/MULTI_EXPORT_PLUGINS.md`);
    /// `plugin_id` is its `plugin.json` id.
    Plugin,
}

impl ProjectAuthoringTarget {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Theme => "theme",
            Self::Provider => "provider",
            Self::Tab => "tab",
            Self::Plugin => "plugin",
        }
    }
}

impl TryFrom<&str> for ProjectAuthoringTarget {
    type Error = String;

    fn try_from(value: &str) -> Result<Self, Self::Error> {
        match value {
            "theme" => Ok(Self::Theme),
            "provider" => Ok(Self::Provider),
            "tab" => Ok(Self::Tab),
            "plugin" => Ok(Self::Plugin),
            _ => Err(format!("unknown project authoring target {value:?}")),
        }
    }
}

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct Project {
    pub id: i64,
    pub name: String,
    pub path: String,
    pub branch_prefix: Option<String>,
    pub created_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub authoring_target: Option<ProjectAuthoringTarget>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub plugin_id: Option<String>,
    /// The folder is not where the project records it (moved or deleted
    /// outside Cadencr); the user can locate it.
    pub path_missing: bool,
    /// The folder's `remote.origin.url`, credentials removed; `None` without
    /// an origin (or before the startup backfill read it).
    pub origin_url: Option<String>,
    /// `origin_url` normalized to `host/owner/repo`: the project's identity
    /// across machines (`remote_identity`).
    pub origin_identity: Option<String>,
}

/// Result of read-only, local preparation checks for an authored provider.
#[derive(Debug, Serialize, ToSchema)]
pub struct PublicationReadinessResponse {
    pub project_id: i64,
    pub plugin_id: String,
    pub local_preparation: PublicationPreparationStatus,
    pub summary: String,
    pub checks: Vec<PublicationReadinessCheck>,
    pub supported_package_targets: Vec<String>,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum PublicationPreparationStatus {
    Prepared,
    Blocked,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct PublicationReadinessCheck {
    pub id: String,
    pub label: String,
    pub status: PublicationCheckStatus,
    pub detail: String,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum PublicationCheckStatus {
    Pass,
    Warning,
    Fail,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct CreateProjectRequest {
    pub name: String,
    pub path: String,
}

/// Rename a project, move its folder, or both.
#[derive(Debug, Deserialize, ToSchema)]
pub struct UpdateProjectRequest {
    /// The new display name; omitted keeps the current one.
    #[serde(default)]
    pub name: Option<String>,
    /// Where the folder goes; omitted leaves it where it is.
    #[serde(default)]
    pub folder: Option<ProjectFolderChange>,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct ProjectFolderChange {
    /// The folder's new absolute path.
    pub path: String,
    pub mode: ProjectFolderMode,
}

#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq, Eq, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ProjectFolderMode {
    /// Cadencr moves (or renames) the folder to `path`.
    Move,
    /// The folder was already moved outside Cadencr; it now is at `path`.
    Locate,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct UpdateProjectResponse {
    pub project: Project,
    /// What could not follow the folder, for the user.
    pub warnings: Vec<String>,
    /// A move to another volume copied the folder: the original is still
    /// here, for the user to delete once satisfied.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub original_left_at: Option<String>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct ProjectSetting {
    pub key: String,
    pub value: Option<String>,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct SetProjectSettingRequest {
    pub key: String,
    pub value: String,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_project_serde_roundtrip() {
        let project = Project {
            id: 1,
            name: "Test Project".to_string(),
            path: "/tmp/test".to_string(),
            branch_prefix: Some("feat/".to_string()),
            created_at: "2024-01-01T00:00:00".to_string(),
            authoring_target: None,
            plugin_id: None,
            path_missing: false,
            origin_url: None,
            origin_identity: None,
        };
        let json = serde_json::to_string(&project).unwrap();
        assert!(json.contains("Test Project"));
        assert!(json.contains("feat/"));
    }

    #[test]
    fn authoring_targets_round_trip_through_their_column_value() {
        for target in [
            ProjectAuthoringTarget::Theme,
            ProjectAuthoringTarget::Provider,
            ProjectAuthoringTarget::Tab,
            ProjectAuthoringTarget::Plugin,
        ] {
            assert_eq!(
                ProjectAuthoringTarget::try_from(target.as_str()),
                Ok(target)
            );
            assert_eq!(
                serde_json::to_value(target).unwrap(),
                serde_json::Value::String(target.as_str().into())
            );
        }
        assert!(ProjectAuthoringTarget::try_from("bogus").is_err());
    }

    #[test]
    fn test_create_project_request_deserialize() {
        let json = r#"{"name": "My Project", "path": "/home/user/project"}"#;
        let req: CreateProjectRequest = serde_json::from_str(json).unwrap();
        assert_eq!(req.name, "My Project");
        assert_eq!(req.path, "/home/user/project");
    }

    #[test]
    fn test_set_project_setting_request_deserialize() {
        let json = r#"{"key": "branch_prefix", "value": "feature/"}"#;
        let req: SetProjectSettingRequest = serde_json::from_str(json).unwrap();
        assert_eq!(req.key, "branch_prefix");
        assert_eq!(req.value, "feature/");
    }
}
