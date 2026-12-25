//! Host API shapes for plugins of several parts.

use cadencr_plugin_core::plugin::{PluginIssue, PluginMemberKind};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use crate::domain::themes::models::CreateThemeRequest;

/// A new plugin: its name and which parts to start with (at least one).
#[derive(Debug, Deserialize, ToSchema)]
pub struct CreatePluginBundleRequest {
    /// Human-readable name, shared by every part; the ids are slugified from it.
    pub name: String,
    pub description: Option<String>,
    #[serde(default)]
    pub tab: bool,
    #[serde(default)]
    pub page: bool,
    /// An agent provider connector.
    #[serde(default)]
    pub provider: bool,
    /// The theme to start from. Its label is replaced with the plugin's name.
    pub theme: Option<CreateThemeRequest>,
}

/// Where a plugin is built. The renderer navigates to the conversation.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct PluginBundleWorkspace {
    pub bundle_id: String,
    pub project_id: i64,
    pub feature_id: i64,
    /// The plugin folder: the project root and the agent's cwd.
    pub dir: String,
    /// The first conversation tab among the parts, to show beside the agent.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tab_id: Option<String>,
}

/// One plugin of several parts being built on this machine.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct PluginBundleSummary {
    pub id: String,
    /// The manifest name, or the id when `plugin.json` could not be parsed.
    pub name: String,
    pub version: Option<String>,
    pub description: Option<String>,
    pub dir: String,
    pub authoring_project_id: Option<i64>,
    /// Problems of `plugin.json`; a part whose folder is wrong is not in
    /// `members`.
    pub errors: Vec<PluginIssue>,
    pub members: Vec<PluginBundleMember>,
}

/// One part and what it is on this machine.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct PluginBundleMember {
    pub kind: PluginMemberKind,
    /// The id Cadencr runs it under.
    pub id: String,
    /// Its folder, relative to the plugin's.
    pub path: String,
    pub state: PluginBundleMemberState,
    /// Why `state` is what it is, when there is more to say.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum PluginBundleMemberState {
    /// Cadencr runs it.
    Ready,
    /// Turned off.
    Off,
    /// Its permissions wait for the user.
    NeedsApproval,
    /// Its build output does not exist yet.
    NotBuilt,
    /// Its files break a rule (`detail`).
    Invalid,
    /// A built provider this machine does not know yet.
    NotRegistered,
    /// A provider registered or rebuilt since Cadencr started.
    RestartRequired,
    /// A kind Cadencr only runs once it is installed (language servers).
    NotSupportedLocally,
}
