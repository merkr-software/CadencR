use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

pub use crate::domain::agents::runtime::ProviderSettings as FeatureProviderSettings;
use crate::domain::features::archive_cleanup::{CleanupReport, CleanupSelection};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema, sqlx::Type)]
#[serde(rename_all = "lowercase")]
#[sqlx(type_name = "TEXT", rename_all = "lowercase")]
pub enum FeatureStatus {
    Active,
    Archived,
}

impl FeatureStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Active => "active",
            Self::Archived => "archived",
        }
    }
}

#[derive(Debug, Serialize, sqlx::FromRow, ToSchema)]
pub struct Feature {
    pub id: i64,
    /// Names this conversation on every CadencR machine; `id` is local to
    /// this database.
    pub uuid: String,
    pub project_id: i64,
    pub title: String,
    /// Feature archive state. Only `active` and `archived` are valid.
    pub status: FeatureStatus,
    #[serde(rename = "type")]
    pub type_: String,
    pub label: Option<String>,
    pub model_session: Option<String>,
    /// Effective provider id for sidebar display (latest session, else feature setting).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub runtime_provider: Option<String>,
    /// Thinking effort on the latest agent session, when set.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thinking_effort: Option<String>,
    /// Collaboration mode on the latest agent session. Read by surfaces that
    /// configure a conversation without opening it — the schedule editor shows
    /// it as the mode a scheduled run inherits.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub permission_mode: Option<String>,
    /// Provider access mode on the latest agent session (`codex_permission_mode`
    /// is the legacy storage name; the contract here is provider-neutral).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub access_mode: Option<String>,
    /// Claude profile the latest agent session runs under, when set.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub profile: Option<String>,
    pub created_at: String,
    /// Whether the conversation is pinned to the top of the sidebar.
    pub is_pinned: bool,
    pub spawned_by_feature_id: Option<i64>,
    pub spawn_link_type: Option<String>,
    /// When archived-conversation cleanup last removed images or shortened
    /// tool output in this conversation (UTC, `YYYY-MM-DD HH:MM:SS`); `None`
    /// when its content is whole. Kept after un-archiving and new activity, and
    /// inherited by forks.
    pub content_compacted_at: Option<String>,
    /// Latest user message across the conversation's sessions, else its
    /// creation time: the sidebar's sort key. Set by the list endpoints only.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[sqlx(default)]
    pub last_activity_at: Option<String>,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct CreateFeatureRequest {
    pub project_id: i64,
    pub title: Option<String>,
    #[serde(rename = "type")]
    pub type_: Option<String>,
    /// One of `"new"`, `"reuse"`, `"skip"`. When `"reuse"`, `reuse_branch`
    /// must be set. Persisted to `feature_settings.worktree_mode` before the
    /// `ensure_worktree` background task is spawned.
    pub worktree_mode: Option<String>,
    /// Branch name to attach to when `worktree_mode == "reuse"`. Validated as
    /// non-empty and non-flag-prefixed in the handler.
    pub reuse_branch: Option<String>,
    /// A UUID the client chose for this launch: a repeat with the same key
    /// answers the conversation the first request made instead of creating
    /// another (`launch_key`). A machine whose build predates it ignores it.
    #[serde(default)]
    pub launch_key: Option<String>,
    /// Another machine's composer starting this conversation: what its first
    /// prompt makes, refused before the conversation exists when it cannot
    /// be made here (`MESH_*` codes, docs/MESH.md). A machine whose build
    /// predates it ignores it.
    #[serde(default)]
    pub launch_branch: Option<super::launch_branch::LaunchBranch>,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct UpdateTitleRequest {
    pub title: String,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct UpdateStatusRequest {
    pub status: FeatureStatus,
}

/// The Archive dialog's options: which relatives to archive along, and the
/// cleanup to run on the selected conversation once the archive commits.
#[derive(Debug, Default, Clone, Deserialize, ToSchema)]
pub struct ArchiveRequest {
    #[serde(default)]
    pub include_parent: bool,
    #[serde(default)]
    pub include_descendants: bool,
    #[serde(default)]
    pub kill_terminals: bool,
    #[serde(default)]
    pub close_browser_tabs: bool,
    #[serde(default)]
    pub remove_worktree: bool,
    /// Also removes the worktree, which git requires first.
    #[serde(default)]
    pub remove_branch: bool,
    /// Discard uncommitted changes; only after the user confirmed it.
    #[serde(default)]
    pub force_remove_worktree: bool,
    /// Delete the branch even when unmerged; only after the user confirmed it.
    #[serde(default)]
    pub force_remove_branch: bool,
}

impl ArchiveRequest {
    pub fn cleanup(&self) -> CleanupSelection {
        CleanupSelection {
            kill_terminals: self.kill_terminals,
            close_browser_tabs: self.close_browser_tabs,
            remove_worktree: self.remove_worktree,
            remove_branch: self.remove_branch,
            force_remove_worktree: self.force_remove_worktree,
            force_remove_branch: self.force_remove_branch,
            // Known only from the project's settings: the archive sets it.
            run_destroy_commands: false,
        }
    }
}

#[derive(Debug, PartialEq, Eq, Serialize, ToSchema)]
pub struct ArchivePreview {
    pub parent_ids: Vec<i64>,
    pub descendant_ids: Vec<i64>,
    pub has_relations: bool,
}

#[derive(Debug, PartialEq, Eq, Serialize, ToSchema)]
pub struct ArchiveResponse {
    pub archived_ids: Vec<i64>,
    /// Each requested cleanup step's outcome, on the selected conversation.
    pub cleanup: CleanupReport,
}

/// Result of archiving every eligible session of a project: the archived
/// feature ids plus how many active sessions were kept because they are
/// pinned or have an agent turn in flight.
#[derive(Debug, PartialEq, Eq, Serialize, ToSchema)]
pub struct ArchiveProjectSessionsResponse {
    pub archived_ids: Vec<i64>,
    pub skipped_pinned: i64,
    pub skipped_running: i64,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct UpdateLabelRequest {
    pub label: Option<String>,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct UpdatePinnedRequest {
    pub pinned: bool,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct IsEmptyResponse {
    pub empty: bool,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct FeatureActivity {
    pub feature_id: i64,
    pub shell_count: i64,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct ArchivedFeatureCount {
    pub count: i64,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct WorkingDirResponse {
    pub path: Option<String>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct CreateFeatureResponse {
    pub id: i64,
}

#[derive(Serialize, ToSchema)]
#[schema(as = FeaturesSuccessResponse)]
pub struct SuccessResponse {
    pub success: bool,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct FeatureSetting {
    pub key: String,
    pub value: String,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct SetFeatureSettingRequest {
    pub key: String,
    pub value: String,
}

/// Per-feature model overrides. ws-session uses `session`.
#[derive(Debug, Serialize, ToSchema)]
pub struct FeatureModelSettings {
    pub session: String,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct SetFeatureModelSettingRequest {
    pub model_type: String,
    pub model: String,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct SetFeatureProviderSettingRequest {
    pub provider_type: String,
    pub provider: String,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_feature_serde_roundtrip() {
        let feature = Feature {
            id: 1,
            uuid: "4f8c1d2e-0a1b-4c3d-8e9f-a0b1c2d3e4f5".to_string(),
            project_id: 2,
            title: "Test Feature".to_string(),
            status: FeatureStatus::Active,
            type_: "ws-session".to_string(),
            label: Some("Review".to_string()),
            model_session: Some("claude-session".to_string()),
            runtime_provider: Some("claude_code".to_string()),
            thinking_effort: Some("high".to_string()),
            permission_mode: Some("plan".to_string()),
            access_mode: None,
            profile: None,
            created_at: "2024-01-01T00:00:00".to_string(),
            is_pinned: false,
            spawned_by_feature_id: None,
            spawn_link_type: None,
            content_compacted_at: Some("2026-11-20 03:00:00".to_string()),
            last_activity_at: None,
        };

        let json = serde_json::to_string(&feature).unwrap();
        assert!(json.contains(r#""type""#));
        let deserialized: serde_json::Value = serde_json::from_str(&json).unwrap();
        assert_eq!(deserialized["type"], "ws-session");
        assert_eq!(deserialized["title"], "Test Feature");
        assert_eq!(deserialized["label"], "Review");
        assert_eq!(deserialized["content_compacted_at"], "2026-11-20 03:00:00");
    }

    #[test]
    fn test_feature_setting_serde_roundtrip() {
        let setting = FeatureSetting {
            key: "instructions".to_string(),
            value: "do this".to_string(),
        };
        let json = serde_json::to_string(&setting).unwrap();
        let back: FeatureSetting = serde_json::from_str(&json).unwrap();
        assert_eq!(back.key, "instructions");
        assert_eq!(back.value, "do this");
    }

    #[test]
    fn test_feature_model_settings_serde_roundtrip() {
        let settings = FeatureModelSettings {
            session: "claude-session".to_string(),
        };
        let json = serde_json::to_string(&settings).unwrap();
        let val: serde_json::Value = serde_json::from_str(&json).unwrap();
        assert_eq!(val["session"], "claude-session");
    }

    #[test]
    fn test_create_feature_request_serde() {
        let json = r#"{"project_id": 1, "title": "My Feature", "type": "ws-session"}"#;
        let req: CreateFeatureRequest = serde_json::from_str(json).unwrap();
        assert_eq!(req.project_id, 1);
        assert_eq!(req.title.as_deref(), Some("My Feature"));
        assert_eq!(req.type_.as_deref(), Some("ws-session"));
        assert!(req.worktree_mode.is_none());
        assert!(req.reuse_branch.is_none());
    }

    #[test]
    fn test_create_feature_request_serde_with_worktree_fields() {
        let json = r#"{
            "project_id": 1,
            "title": "Feat",
            "type": "ws-session",
            "worktree_mode": "reuse",
            "reuse_branch": "feat/existing"
        }"#;
        let req: CreateFeatureRequest = serde_json::from_str(json).unwrap();
        assert_eq!(req.worktree_mode.as_deref(), Some("reuse"));
        assert_eq!(req.reuse_branch.as_deref(), Some("feat/existing"));
    }

    #[test]
    fn test_update_title_request_serde() {
        let json = r#"{"title": "New Title"}"#;
        let req: UpdateTitleRequest = serde_json::from_str(json).unwrap();
        assert_eq!(req.title, "New Title");
    }

    #[test]
    fn test_set_feature_setting_request_serde() {
        let json = r#"{"key": "instructions", "value": "do this"}"#;
        let req: SetFeatureSettingRequest = serde_json::from_str(json).unwrap();
        assert_eq!(req.key, "instructions");
        assert_eq!(req.value, "do this");
    }

    #[test]
    fn test_set_feature_model_setting_request_serde() {
        let json = r#"{"model_type": "session", "model": "claude-3"}"#;
        let req: SetFeatureModelSettingRequest = serde_json::from_str(json).unwrap();
        assert_eq!(req.model_type, "session");
        assert_eq!(req.model, "claude-3");
    }

    #[test]
    fn test_create_feature_request_minimal() {
        let json = r#"{"project_id": 1}"#;
        let req: CreateFeatureRequest = serde_json::from_str(json).unwrap();
        assert_eq!(req.project_id, 1);
        assert!(req.title.is_none());
        assert!(req.type_.is_none());
    }

    #[test]
    fn test_create_feature_response_serde() {
        let resp = CreateFeatureResponse { id: 42 };
        let json = serde_json::to_string(&resp).unwrap();
        let val: serde_json::Value = serde_json::from_str(&json).unwrap();
        assert_eq!(val["id"], 42);
    }

    #[test]
    fn test_working_dir_response_serde() {
        let resp = WorkingDirResponse {
            path: Some("/tmp/dir".to_string()),
        };
        let json = serde_json::to_string(&resp).unwrap();
        let val: serde_json::Value = serde_json::from_str(&json).unwrap();
        assert_eq!(val["path"], "/tmp/dir");
    }
}
