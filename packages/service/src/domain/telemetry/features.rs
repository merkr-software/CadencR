//! The fixed catalog of features whose use can be counted, and who used them.
//! Names only: no feature carries a value, an identifier or any content.
//! `docs/TELEMETRY.md` lists every one of them (checked by a test below).

use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

macro_rules! tracked_features {
    ($($variant:ident => $name:literal),+ $(,)?) => {
        /// A feature CadencR can report as used, at most once per day and source.
        #[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Deserialize, Serialize, ToSchema)]
        #[serde(rename_all = "snake_case")]
        pub enum TrackedFeature {
            $($variant),+
        }

        impl TrackedFeature {
            #[cfg(test)]
            pub const ALL: &'static [Self] = &[$(Self::$variant),+];

            pub const fn as_str(self) -> &'static str {
                match self { $(Self::$variant => $name),+ }
            }
        }
    };
}

tracked_features! {
    // Projects and conversations
    ProjectClone => "project_clone",
    ProjectSettings => "project_settings",
    ConversationImport => "conversation_import",
    ConversationArchive => "conversation_archive",
    ConversationBulkArchive => "conversation_bulk_archive",
    ConversationDelete => "conversation_delete",
    ConversationPin => "conversation_pin",
    ConversationLabel => "conversation_label",
    ConversationRename => "conversation_rename",
    ConversationAutoName => "conversation_auto_name",
    ConversationBranchLink => "conversation_branch_link",
    ConversationFork => "conversation_fork",
    ConversationRewind => "conversation_rewind",
    ConversationCompact => "conversation_compact",
    ConversationClear => "conversation_clear",
    ConversationSearch => "conversation_search",
    SideQuestion => "side_question",
    GateQuickReply => "gate_quick_reply",
    UiWidgetAnswer => "ui_widget_answer",
    ImageViewer => "image_viewer",
    DiagramViewer => "diagram_viewer",
    VisualViewer => "visual_viewer",
    // Composer
    PromptAttachment => "prompt_attachment",
    PromptShellCommand => "prompt_shell_command",
    PromptNewWorktree => "prompt_new_worktree",
    PromptNewBranch => "prompt_new_branch",
    PromptQueue => "prompt_queue",
    PromptHistory => "prompt_history",
    PromptStash => "prompt_stash",
    ModelChange => "model_change",
    ModelFavorite => "model_favorite",
    ThinkingEffortChange => "thinking_effort_change",
    PermissionModeChange => "permission_mode_change",
    AccessModeChange => "access_mode_change",
    FastMode => "fast_mode",
    ProviderProfileSwitch => "provider_profile_switch",
    SkillReview => "skill_review",
    SkillRescue => "skill_rescue",
    SkillStatus => "skill_status",
    SkillParallelize => "skill_parallelize",
    SkillOrchestrate => "skill_orchestrate",
    SkillCouncil => "skill_council",
    SkillRace => "skill_race",
    SkillHandoff => "skill_handoff",
    SkillVisualize => "skill_visualize",
    SkillUi => "skill_ui",
    // Git
    GitCommit => "git_commit",
    GitPush => "git_push",
    GitMerge => "git_merge",
    GitCheckout => "git_checkout",
    GitBranchDelete => "git_branch_delete",
    GitStage => "git_stage",
    GitStash => "git_stash",
    GitUpdateBranch => "git_update_branch",
    GitTargetBranch => "git_target_branch",
    GitPrCreate => "git_pr_create",
    GitPrMerge => "git_pr_merge",
    GitForgeToken => "git_forge_token",
    GitViewPullRequest => "git_view_pull_request",
    GitViewCommits => "git_view_commits",
    GitViewBranches => "git_view_branches",
    GitViewStashes => "git_view_stashes",
    DiffComment => "diff_comment",
    DiffCommentSend => "diff_comment_send",
    DiffViewed => "diff_viewed",
    // Editor and terminal
    EditorSave => "editor_save",
    EditorFormat => "editor_format",
    EditorFileManage => "editor_file_manage",
    EditorFileSearch => "editor_file_search",
    EditorContentSearch => "editor_content_search",
    EditorSymbols => "editor_symbols",
    EditorWorkspaceSymbols => "editor_workspace_symbols",
    EditorReferences => "editor_references",
    EditorRenameSymbol => "editor_rename_symbol",
    LanguageServerInstall => "language_server_install",
    NeovimEditor => "neovim_editor",
    TerminalSplit => "terminal_split",
    // Built-in browser
    BrowserFind => "browser_find",
    BrowserComment => "browser_comment",
    BrowserDevtools => "browser_devtools",
    BrowserResponsive => "browser_responsive",
    BrowserDownloads => "browser_downloads",
    // Workspace layout and navigation
    PaneTerminal => "pane_terminal",
    PaneGit => "pane_git",
    PaneBrowser => "pane_browser",
    PaneEditor => "pane_editor",
    PanePreview => "pane_preview",
    PaneCustomTab => "pane_custom_tab",
    PaneSplit => "pane_split",
    PanePop => "pane_pop",
    PaneFullscreen => "pane_fullscreen",
    LayoutSave => "layout_save",
    LayoutApply => "layout_apply",
    AutoLayoutToggle => "auto_layout_toggle",
    CommandPalette => "command_palette",
    ShortcutsHelp => "shortcuts_help",
    SidebarDisplayOptions => "sidebar_display_options",
    SidebarNextAttention => "sidebar_next_attention",
    AgentsPage => "agents_page",
    SchedulesPage => "schedules_page",
    MarketplacePage => "marketplace_page",
    UsageStatsPage => "usage_stats_page",
    // Automation
    CustomActionCreate => "custom_action_create",
    CustomActionRun => "custom_action_run",
    ScheduleCreate => "schedule_create",
    ScheduleRunNow => "schedule_run_now",
    // Extensions, themes and providers
    CustomTabInstall => "custom_tab_install",
    CustomTabAuthor => "custom_tab_author",
    ThemeInstall => "theme_install",
    ThemeCreate => "theme_create",
    ThemePicker => "theme_picker",
    ProviderInstall => "provider_install",
    ProviderAuthor => "provider_author",
    ProviderCliUpdate => "provider_cli_update",
    ProviderProfileSave => "provider_profile_save",
    CustomModelSave => "custom_model_save",
    McpServerInstall => "mcp_server_install",
    SkillInstall => "skill_install",
    PluginPublish => "plugin_publish",
    // Other devices and storage
    RemoteAccessEnable => "remote_access_enable",
    RemoteDevicePair => "remote_device_pair",
    MachinePair => "machine_pair",
    MachineLaunch => "machine_launch",
    StorageCleanup => "storage_cleanup",
    // CadencR tools called by agents
    AgentSpawnSession => "agent_spawn_session",
    AgentMessageSession => "agent_message_session",
    AgentReadProject => "agent_read_project",
    AgentReadWorkspace => "agent_read_workspace",
    AgentManageSchedule => "agent_manage_schedule",
    AgentArchiveSession => "agent_archive_session",
    AgentMergeSession => "agent_merge_session",
    AgentLinkSessions => "agent_link_sessions",
    AgentAnswerGate => "agent_answer_gate",
    AgentAskUi => "agent_ask_ui",
    AgentVisual => "agent_visual",
    AgentUpdateSettings => "agent_update_settings",
    AgentPeerMachine => "agent_peer_machine",
    AgentBrowser => "agent_browser",
}

/// Where a use came from. Custom tabs and calls between machines are not counted.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum FeatureSource {
    /// The desktop app on this computer.
    Desktop,
    /// Another device: a paired phone or browser, or a paired machine's desktop app,
    /// which signs in the same way.
    Remote,
    /// An agent, through a CadencR MCP tool.
    Agent,
}

/// One use reported by the local interface. The contract has no other field.
#[derive(Clone, Copy, Debug, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct FeatureUse {
    pub feature: TrackedFeature,
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    const DOC: &str = include_str!("../../../../../docs/TELEMETRY.md");

    #[test]
    fn names_are_unique_fixed_tokens_that_match_the_wire() {
        let mut names = HashSet::new();
        for feature in TrackedFeature::ALL {
            let name = feature.as_str();
            assert!(names.insert(name), "{name} is listed twice");
            assert!(name.bytes().all(|b| b.is_ascii_lowercase() || b == b'_'));
            assert_eq!(serde_json::to_value(feature).unwrap(), name);
        }
        assert!(serde_json::from_str::<FeatureUse>(r#"{"feature":"/Users/secret"}"#).is_err());
        assert!(serde_json::from_str::<FeatureUse>(
            r#"{"feature":"git_commit","path":"/Users/secret"}"#
        )
        .is_err());
    }

    /// The document is the privacy contract, and its query needs the whole
    /// catalog to show the features nobody used.
    #[test]
    fn the_privacy_document_and_its_query_list_exactly_this_catalog() {
        let catalog: HashSet<_> = TrackedFeature::ALL.iter().map(|f| f.as_str()).collect();
        let query = DOC
            .split_once("splitByWhitespace('")
            .and_then(|(_, rest)| rest.split_once("')"))
            .expect("the unused-features query lists the catalog")
            .0;
        assert_eq!(query.split_whitespace().collect::<HashSet<_>>(), catalog);
        for name in catalog {
            assert!(DOC.contains(&format!("`{name}`")), "{name} is undocumented");
        }
    }
}
