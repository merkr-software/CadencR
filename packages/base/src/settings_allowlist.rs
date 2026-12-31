//! Allowlists for HTTP settings-write endpoints.
//!
//! Each `PUT /api/{features,projects,workspace}/.../settings` route consults
//! the matching function here before delegating to the repository. An unknown
//! key returns 400 so a compromised agent can't write keys the server manages
//! on its own (e.g. `worktree_path`) or keys that are documented-intent RCE
//! (e.g. `setup_worktree` on the feature scope).
//!
//! The write path is the only enforcement point. Legacy DB rows with unknown
//! keys are harmless — reads still work, and if an old key is no longer
//! writable that just means the UI that used to write it has moved on.

mod keys;

use keys::WORKSPACE_MODEL_PREFIXES;
pub use keys::{
    FEATURE_ALLOWED_KEYS, FORGE_HOSTS_SETTING, MESH_LOCAL_DEVICE_SETTING, PLACEMENT_SETTING_KEY,
    PREFERRED_MACHINE_KEY, PROJECT_ALLOWED_KEYS, REMOTE_ENABLED_SETTING,
    REMOTE_TUNNEL_HOST_SETTING, RETIRED_WORKSPACE_KEYS, SIDEBAR_DISPLAY_KEYS,
    WORKSPACE_ALLOWED_KEYS, WORKSPACE_MANAGED_KEYS,
};

/// Feature setting: the unsent text of the conversation's composer.
pub const DRAFT_PROMPT_KEY: &str = "draft_prompt";
/// Feature setting: "true" while a provisional conversation's composer holds
/// something only its device knows: an excerpt, a plugin's ticket.
pub const DRAFT_EXTRAS_KEY: &str = "draft_extras";
/// Feature setting read only, never stored: "true" while files attached to the
/// unsent prompt are saved (`draft_attachments`).
pub const DRAFT_ATTACHMENTS_KEY: &str = "draft_attachments";

/// Whether `suffix` is a plausible `<provider>_<model-id>` identifier: non-empty
/// and free of whitespace and control characters.
fn is_model_suffix(suffix: &str) -> bool {
    !suffix.is_empty() && !suffix.chars().any(|c| c.is_whitespace() || c.is_control())
}

pub fn is_feature_key_allowed(key: &str) -> bool {
    FEATURE_ALLOWED_KEYS.contains(&key)
}

pub fn is_project_key_allowed(key: &str) -> bool {
    PROJECT_ALLOWED_KEYS.contains(&key)
}

/// Workspace default access mode of an installed provider:
/// `provider_access_mode.<provider_id>`, value `default | fullAccess | autoReview`.
pub const PROVIDER_ACCESS_MODE_PREFIX: &str = "provider_access_mode.";

pub fn provider_access_mode_setting_key(provider_id: &str) -> String {
    format!("{PROVIDER_ACCESS_MODE_PREFIX}{provider_id}")
}

/// Whether `key` names a provider access-mode default for a well-formed
/// provider id (the ACP registry pattern installed providers must match).
pub fn is_provider_access_mode_key(key: &str) -> bool {
    key.strip_prefix(PROVIDER_ACCESS_MODE_PREFIX)
        .is_some_and(|id| cadencr_plugin_core::validate_provider_id(id).is_ok())
}

/// Last-used wizard configuration for a configurable `/cadencr:<name>` virtual
/// skill: `virtual_skill_config.<name>`, stored as a JSON object with optional
/// `target` (`providerId`, `modelId`), `thinking`, `permissionMode`, `worktree`,
/// `members` (each `providerId`, `modelId`, `thinking`) and `rounds`.
pub const VIRTUAL_SKILL_CONFIG_PREFIX: &str = "virtual_skill_config.";

/// Whether `key` names a virtual-skill wizard preference for a well-formed
/// virtual-skill name (`[a-z]([a-z-]*[a-z])?`, matching `cadencr:<name>`).
pub fn is_virtual_skill_config_key(key: &str) -> bool {
    key.strip_prefix(VIRTUAL_SKILL_CONFIG_PREFIX)
        .is_some_and(is_valid_virtual_skill_name)
}

fn is_valid_virtual_skill_name(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('-')
        && !name.ends_with('-')
        && name.bytes().all(|b| b.is_ascii_lowercase() || b == b'-')
}

pub fn is_workspace_key_allowed(key: &str) -> bool {
    if WORKSPACE_ALLOWED_KEYS.contains(&key) || SIDEBAR_DISPLAY_KEYS.contains(&key) {
        return true;
    }
    if is_provider_access_mode_key(key) || is_virtual_skill_config_key(key) {
        return true;
    }
    WORKSPACE_MODEL_PREFIXES
        .iter()
        .any(|p| key.strip_prefix(p).is_some_and(is_model_suffix))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn provider_access_mode_keys_follow_the_provider_id_pattern() {
        assert_eq!(
            provider_access_mode_setting_key("cursor"),
            "provider_access_mode.cursor"
        );
        assert!(is_workspace_key_allowed("provider_access_mode.cursor"));
        assert!(is_workspace_key_allowed("provider_access_mode.acme-agent"));
        for key in [
            "provider_access_mode.",
            "provider_access_mode.Cursor",
            "provider_access_mode.a b",
            "provider_access_mode.../x",
        ] {
            assert!(!is_workspace_key_allowed(key), "{key}");
            assert!(!is_feature_key_allowed(key) && !is_project_key_allowed(key));
        }
    }
    #[test]
    fn virtual_skill_config_keys_follow_the_virtual_skill_name_pattern() {
        for key in [
            "virtual_skill_config.review",
            "virtual_skill_config.handoff",
            "virtual_skill_config.deep-review",
        ] {
            assert!(is_workspace_key_allowed(key), "{key}");
            assert!(!is_feature_key_allowed(key) && !is_project_key_allowed(key));
        }
        for key in [
            "virtual_skill_config.",
            "virtual_skill_config.Review",
            "virtual_skill_config.-review",
            "virtual_skill_config.review-",
            "virtual_skill_config.cadencr:review",
            "virtual_skill_config.a b",
            "virtual_skill_config.../x",
        ] {
            assert!(!is_workspace_key_allowed(key), "{key}");
            assert!(!is_feature_key_allowed(key) && !is_project_key_allowed(key));
        }
    }
    #[test]
    fn rejects_unknown_feature_key() {
        assert!(!is_feature_key_allowed("setup_worktree"));
        assert!(!is_feature_key_allowed("worktree_path"));
        assert!(!is_feature_key_allowed("arbitrary_injected_key"));
        assert!(!is_feature_key_allowed("agent_autonomy"));
        assert!(!is_feature_key_allowed("parallel_execution"));
        assert!(!is_feature_key_allowed("model_qa"));
        assert!(!is_feature_key_allowed("agent_runtime_qa"));
    }
    #[test]
    fn accepts_known_feature_keys() {
        assert!(is_feature_key_allowed("skip_worktree"));
        assert!(is_feature_key_allowed("model_session"));
        assert!(is_feature_key_allowed("layout_state"));
        assert!(is_feature_key_allowed("draft_prompt"));
    }
    #[test]
    fn rejects_retired_bypass_acknowledged_key() {
        // `bypass_acknowledged` was the gate for an old bypass design. The
        // current design gates bypass solely on the workspace-scoped
        // `claude_bypass_permissions_enabled` capability, so the legacy key is
        // no longer read or writable at any scope.
        assert!(!is_feature_key_allowed("bypass_acknowledged"));
        assert!(!is_project_key_allowed("bypass_acknowledged"));
        assert!(!is_workspace_key_allowed("bypass_acknowledged"));
    }
    #[test]
    fn rejects_legacy_thinking_effort_keys_everywhere() {
        // Per-agent-type thinking effort settings were removed in favour of
        // per-model workspace defaults. Old keys should no longer be writable
        // at any scope.
        for k in [
            "thinking_effort_session",
            "thinking_effort_plan",
            "thinking_effort_qa",
            "thinking_effort_auto_name",
        ] {
            assert!(
                !is_feature_key_allowed(k),
                "{k} must be rejected on feature"
            );
            assert!(
                !is_project_key_allowed(k),
                "{k} must be rejected on project"
            );
            assert!(
                !is_workspace_key_allowed(k),
                "{k} must be rejected on workspace"
            );
        }
    }
    #[test]
    fn project_allows_setup_worktree_but_feature_does_not() {
        assert!(is_project_key_allowed("setup_worktree"));
        assert!(!is_feature_key_allowed("setup_worktree"));
    }
    #[test]
    fn feature_allows_git_workflow_keys() {
        // Mirror how `skip_worktree` is scoped: writable on feature only.
        for k in [
            "worktree_mode",
            "worktree_reuse_branch",
            "worktree_base_branch",
            "target_branch",
            "git_view_mode",
        ] {
            assert!(
                is_feature_key_allowed(k),
                "{k} should be allowed on feature"
            );
            assert!(
                !is_project_key_allowed(k),
                "{k} must be rejected on project"
            );
            assert!(
                !is_workspace_key_allowed(k),
                "{k} must be rejected on workspace"
            );
        }
    }
    #[test]
    fn editor_tooling_keys_allowed_on_project_and_workspace() {
        // Per-project tooling with a workspace-scoped global default fallback,
        // so the same keys must be writable at both scopes.
        for k in [
            "editor_typescript_server",
            "editor_linter",
            "editor_formatter",
            "editor_format_on_save",
        ] {
            assert!(
                is_project_key_allowed(k),
                "{k} should be allowed on project"
            );
            assert!(
                is_workspace_key_allowed(k),
                "{k} should be allowed on workspace (global default)"
            );
            assert!(
                !is_feature_key_allowed(k),
                "{k} must not be writable on feature"
            );
        }
    }

    #[test]
    fn editor_language_overrides_are_project_scoped() {
        assert!(is_project_key_allowed("editor_language_overrides"));
        assert!(!is_workspace_key_allowed("editor_language_overrides"));
        assert!(!is_feature_key_allowed("editor_language_overrides"));
    }

    #[test]
    fn preferred_machine_is_project_scoped() {
        assert!(is_project_key_allowed("preferred_machine"));
        assert!(!is_workspace_key_allowed("preferred_machine"));
        assert!(!is_feature_key_allowed("preferred_machine"));
    }

    #[test]
    fn project_allows_default_worktree_mode_only() {
        assert!(is_project_key_allowed("default_worktree_mode"));
        assert!(!is_feature_key_allowed("default_worktree_mode"));
        assert!(!is_workspace_key_allowed("default_worktree_mode"));
    }
    #[test]
    fn rejects_worktree_path_everywhere() {
        assert!(!is_feature_key_allowed("worktree_path"));
        assert!(!is_project_key_allowed("worktree_path"));
        assert!(!is_workspace_key_allowed("worktree_path"));
        assert!(!is_feature_key_allowed("worktree_branch"));
        assert!(!is_feature_key_allowed("worktree_setup_step"));
        assert!(!is_feature_key_allowed("worktree_setup_log"));
    }
    #[test]
    fn workspace_rejects_retired_per_device_ui_keys() {
        // `active_tab_*`, `editor_sidebar_visible_*`, and `lastOpenedFeature`
        // were per-device UI state; they now live in the frontend's
        // localStorage and are no longer writable at any scope.
        assert!(!is_workspace_key_allowed("editor_sidebar_visible_42"));
        assert!(!is_workspace_key_allowed("active_tab_7"));
        assert!(!is_workspace_key_allowed("lastOpenedFeature"));
    }
    #[test]
    fn retired_keys_are_no_longer_writable() {
        for key in RETIRED_WORKSPACE_KEYS {
            assert!(!is_workspace_key_allowed(key), "{key}");
        }
    }
    #[test]
    fn workspace_rejects_unknown_static_key() {
        assert!(!is_workspace_key_allowed("arbitrary"));
    }
    #[test]
    fn workspace_accepts_theme_current() {
        // Theme picker writes the active theme id (see
        // packages/desktop/src/lib/themes/registry.ts). Workspace-scoped so it
        // mirrors every other UI-chrome setting.
        assert!(is_workspace_key_allowed("theme_current"));
        assert!(is_workspace_key_allowed("theme_follow_system"));
        assert!(is_workspace_key_allowed("theme_system_light"));
        assert!(is_workspace_key_allowed("theme_system_dark"));
    }
    #[test]
    fn workspace_accepts_per_model_thinking_effort_keys() {
        assert!(is_workspace_key_allowed(
            "thinking_effort_model_claude_code_claude-opus-4"
        ));
        assert!(is_workspace_key_allowed(
            "thinking_effort_model_claude_code_claude-sonnet-4-5"
        ));
        assert!(is_workspace_key_allowed("thinking_effort_model_opencode_x"));
        assert!(is_workspace_key_allowed(
            "thinking_effort_model_provider_model.v2"
        ));
        // OpenCode provider-scoped refs carry a `/`, and the `[1m]` 1M-context
        // suffix carries brackets — both are legitimate model ids and must be
        // accepted, not flagged as unrecognized settings.
        assert!(is_workspace_key_allowed(
            "thinking_effort_model_opencode_openai/gpt-5.4"
        ));
        assert!(is_workspace_key_allowed(
            "thinking_effort_model_claude_code_claude-fable-5[1m]"
        ));
        assert!(is_workspace_key_allowed(
            "thinking_effort_model_claude_code_us.anthropic.claude-sonnet-4-6[1m]"
        ));
        // Dynamically discovered ids: a `-mini` variant the catalog grew later
        // must be accepted without touching this file.
        assert!(is_workspace_key_allowed(
            "thinking_effort_model_opencode_openai/gpt-5.4-mini"
        ));
    }
    #[test]
    fn workspace_rejects_malformed_per_model_thinking_effort_keys() {
        // The suffix is an opaque model id (a JSON key, never a path/shell arg),
        // so we reject only what no real id contains: emptiness, whitespace, and
        // control characters.
        assert!(!is_workspace_key_allowed("thinking_effort_model_"));
        assert!(!is_workspace_key_allowed("thinking_effort_model_a b"));
        assert!(!is_workspace_key_allowed("thinking_effort_model_a\tb"));
        assert!(!is_workspace_key_allowed("thinking_effort_model_a\nb"));
    }
    #[test]
    fn workspace_accepts_remote_access_settings() {
        // Written internally via the settings store (the mesh's `remote`), so the
        // read-time validator must recognize them or it flags the user's own
        // settings.json keys as unrecognized.
        assert!(is_workspace_key_allowed("remote_access_enabled"));
        assert!(is_workspace_key_allowed("remote_tunnel_host"));
        assert!(!is_feature_key_allowed("remote_access_enabled"));
        assert!(!is_project_key_allowed("remote_access_enabled"));
    }
    #[test]
    fn workspace_accepts_notification_mode() {
        // Wired to packages/desktop/src/lib/notification-mode.ts —
        // the Settings → Notifications picker writes "native" / "in_app" / "off".
        // Without this, useSetting toasts "Could not save setting".
        assert!(is_workspace_key_allowed("notification_mode"));
        assert!(!is_feature_key_allowed("notification_mode"));
        assert!(!is_project_key_allowed("notification_mode"));
    }
    #[test]
    fn workspace_accepts_sidebar_provider_logos() {
        assert!(is_workspace_key_allowed("sidebar_provider_logos"));
        assert!(!is_feature_key_allowed("sidebar_provider_logos"));
        assert!(!is_project_key_allowed("sidebar_provider_logos"));
    }
    #[test]
    fn workspace_accepts_ui_collapse_settings() {
        assert!(is_workspace_key_allowed("editor_sidebar_collapsed"));
        assert!(is_workspace_key_allowed("git_sidebar_collapsed"));
        assert!(is_workspace_key_allowed("unified_agents_per_row"));
    }
    #[test]
    fn workspace_accepts_git_diff_tree_display_mode() {
        assert!(is_workspace_key_allowed("git_diff_tree_display_mode"));
        assert!(!is_feature_key_allowed("git_diff_tree_display_mode"));
        assert!(!is_project_key_allowed("git_diff_tree_display_mode"));
    }
    #[test]
    fn workspace_accepts_sidebar_expansion_keys() {
        // The sidebar remembers what the user expanded; without these the FE
        // gets a BAD_REQUEST and every reload collapses the tree again.
        assert!(is_workspace_key_allowed("sidebar_expanded_projects"));
        assert!(is_workspace_key_allowed("sidebar_collapsed_subtrees"));
        assert!(is_workspace_key_allowed("sidebar_archived_open_projects"));
        assert!(is_workspace_key_allowed("sidebar_views"));
        assert!(is_workspace_key_allowed("sidebar_active_view"));
    }
    #[test]
    fn workspace_accepts_favorite_models() {
        // Starred models in the model pickers; without this the FE gets a
        // BAD_REQUEST and starring silently fails.
        assert!(is_workspace_key_allowed("favorite_models"));
    }
    #[test]
    fn workspace_accepts_per_device_zoom_keys() {
        // Desktop and mobile persist independent zoom levels under separate keys;
        // without both, the FE gets a BAD_REQUEST and zoom silently fails to save.
        assert!(is_workspace_key_allowed("zoom_global"));
        assert!(is_workspace_key_allowed("zoom_mobile"));
    }
    #[test]
    fn workspace_accepts_dangerous_mode_toggles() {
        // DangerousModeToggle persists these via useSetting → PUT
        // /api/workspace/settings/{key}. Without these, the FE gets a
        // BAD_REQUEST and the toggle silently fails to enable.
        assert!(is_workspace_key_allowed(
            "claude_bypass_permissions_enabled"
        ));
        assert!(is_workspace_key_allowed("codex_full_access_enabled"));
        assert!(is_workspace_key_allowed("codex_permission_mode"));
    }
    #[test]
    fn workspace_accepts_onboarding_keys() {
        // Used by the first-run OnboardingOverlay to persist the current step
        // and the default agent provider chosen by the user.
        assert!(is_workspace_key_allowed("onboarding_step"));
        assert!(is_workspace_key_allowed("default_agent_provider"));
        assert!(is_workspace_key_allowed("onboarding_intro_shown"));
        assert!(is_workspace_key_allowed("project_onboarding_dismissed"));
    }
    #[test]
    fn guide_settings_are_workspace_wide() {
        // Which guides are new and seen follows the user across devices.
        for key in ["guides_enabled", "guides_seen", "guides_baseline_version"] {
            assert!(is_workspace_key_allowed(key), "{key}");
            assert!(!is_feature_key_allowed(key), "{key}");
            assert!(!is_project_key_allowed(key), "{key}");
        }
    }
    #[test]
    fn workspace_accepts_agent_stream_verbosity_mode() {
        // Persisted by the global Settings page → "Agent output verbosity"
        // picker via useSetting. Without this, switching modes
        // returns 400 and the FE toast "Could not save setting".
        assert!(is_workspace_key_allowed("agent_stream_verbosity_mode"));
        assert!(!is_feature_key_allowed("agent_stream_verbosity_mode"));
        assert!(!is_project_key_allowed("agent_stream_verbosity_mode"));
    }
    #[test]
    fn workspace_accepts_agent_stream_summary_mode() {
        // Persisted by the global Settings page → "Agent output verbosity" →
        // "Summary mode" toggle via useSetting. Stored as "true" /
        // "false"; without this the toggle 400s and the FE toasts a save error.
        assert!(is_workspace_key_allowed("agent_stream_summary_mode"));
        assert!(!is_feature_key_allowed("agent_stream_summary_mode"));
        assert!(!is_project_key_allowed("agent_stream_summary_mode"));
    }
    #[test]
    fn workspace_accepts_composer_context_meter_display() {
        // Persisted by clicking the composer's context meter; without this the
        // click 400s and the meter never changes.
        assert!(is_workspace_key_allowed("composer_context_meter_display"));
        assert!(!is_feature_key_allowed("composer_context_meter_display"));
        assert!(!is_project_key_allowed("composer_context_meter_display"));
    }
    #[test]
    fn workspace_accepts_agent_message_navigator_enabled() {
        // Persisted by Settings → Appearance → "Message navigator" toggle via
        // useSetting; without this the toggle 400s.
        assert!(is_workspace_key_allowed("agent_message_navigator_enabled"));
        assert!(!is_feature_key_allowed("agent_message_navigator_enabled"));
        assert!(!is_project_key_allowed("agent_message_navigator_enabled"));
    }
    #[test]
    fn workspace_accepts_agent_transcript_reading_aids() {
        // Persisted by Settings → Appearance → Agent transcript ("Visible
        // range", "Sticky prompt") via useSetting; without this they 400.
        for key in [
            "agent_message_navigator_range_enabled",
            "agent_sticky_prompt_enabled",
        ] {
            assert!(is_workspace_key_allowed(key), "{key}");
            assert!(!is_feature_key_allowed(key), "{key}");
            assert!(!is_project_key_allowed(key), "{key}");
        }
    }
    #[test]
    fn workspace_accepts_prompt_suggestions_enabled() {
        // Persisted by Settings → Agents → "Suggested next message".
        assert!(is_workspace_key_allowed("prompt_suggestions_enabled"));
        assert!(!is_feature_key_allowed("prompt_suggestions_enabled"));
        assert!(!is_project_key_allowed("prompt_suggestions_enabled"));
    }
    #[test]
    fn auto_layout_keys_are_scoped() {
        // Workspace default from Settings → Browser; per-feature override
        // from the auto layout toggle beside the layout menu.
        assert!(is_workspace_key_allowed("layout_auto_mode_default"));
        assert!(!is_feature_key_allowed("layout_auto_mode_default"));
        assert!(is_feature_key_allowed("layout_auto_mode"));
        assert!(!is_workspace_key_allowed("layout_auto_mode"));
    }

    #[test]
    fn layout_shortcuts_are_workspace_wide() {
        // Saved layouts are workspace-wide, and so are the keys bound to them.
        assert!(is_workspace_key_allowed("layout_shortcuts"));
        assert!(!is_feature_key_allowed("layout_shortcuts"));
        assert!(is_workspace_key_allowed("layout_fullscreen_keep_on_switch"));
        assert!(!is_feature_key_allowed("layout_fullscreen_keep_on_switch"));
        assert!(is_workspace_key_allowed("layout_root_pane_card"));
        assert!(!is_feature_key_allowed("layout_root_pane_card"));
    }

    #[test]
    fn workspace_accepts_animations_enabled() {
        // Master switch for fluid UI animations, persisted from the Welcome
        // onboarding step and the Settings → Appearance toggle.
        assert!(is_workspace_key_allowed("animations_enabled"));
        assert!(!is_feature_key_allowed("animations_enabled"));
        assert!(!is_project_key_allowed("animations_enabled"));
    }

    #[test]
    fn workspace_accepts_season_mode() {
        // Season-mode overlay toggle, persisted from the Settings →
        // Appearance switch, the sidebar button, and the command palette.
        assert!(is_workspace_key_allowed("season_mode"));
        assert!(!is_feature_key_allowed("season_mode"));
        assert!(!is_project_key_allowed("season_mode"));
    }

    #[test]
    fn workspace_accepts_mono_font_family() {
        // Settings → Appearance mono font selector persists the chosen family
        // via useSetting → PUT /api/workspace/settings/{key}.
        assert!(is_workspace_key_allowed("mono_font_family"));
    }

    #[test]
    fn workspace_accepts_editor_file_tree_icon_set() {
        // The Settings → Appearance picker writes "minimal" / "standard" /
        // "complete" via useSetting → PUT /api/workspace/settings/{key}.
        assert!(is_workspace_key_allowed("editor_file_tree_icon_set"));
        assert!(!is_feature_key_allowed("editor_file_tree_icon_set"));
        assert!(!is_project_key_allowed("editor_file_tree_icon_set"));
    }

    #[test]
    fn workspace_accepts_browser_settings() {
        assert!(is_workspace_key_allowed("browser_default_mode"));
        assert!(is_workspace_key_allowed("browser_search_engine"));
        assert!(is_workspace_key_allowed("browser_mcp_enabled"));
        assert!(is_workspace_key_allowed("project_mcp_enabled"));
        assert!(is_workspace_key_allowed("workspace_mcp_enabled"));
        assert!(is_workspace_key_allowed("workspace_mcp_max_result_chars"));
        assert!(!is_workspace_key_allowed("project_mcp_allow_spawn"));
        assert!(!is_workspace_key_allowed("project_mcp_allow_send_message"));
        assert!(!is_feature_key_allowed("browser_mcp_enabled"));
        assert!(!is_project_key_allowed("browser_mcp_enabled"));
        assert!(!is_feature_key_allowed("browser_search_engine"));
        assert!(!is_project_key_allowed("browser_search_engine"));
    }

    #[test]
    fn workspace_accepts_agent_defaults() {
        // These flow through the global Settings page + useSetting.
        for k in [
            "model_session",
            "model_auto_name",
            "agent_runtime_session",
            "agent_runtime_auto_name",
            "auto_name_system_prompt",
        ] {
            assert!(is_workspace_key_allowed(k), "{k} should be allowed");
        }
    }

    #[test]
    fn project_rejects_session_selection_keys() {
        for k in ["model_session", "agent_runtime_session"] {
            assert!(!is_project_key_allowed(k), "{k} is no longer per-project");
        }
    }
}
