//! Static setting-key allowlists.

/// Feature setting: where "Auto" placement ran the conversation and why, as JSON.
pub const PLACEMENT_SETTING_KEY: &str = "placement";
/// Project setting naming the machine the project's tasks prefer.
pub const PREFERRED_MACHINE_KEY: &str = "preferred_machine";
/// Workspace setting listing the self-hosted forges and their kind, as JSON.
pub const FORGE_HOSTS_SETTING: &str = "forge_hosts";
/// Workspace setting persisting whether remote access starts at launch.
pub const REMOTE_ENABLED_SETTING: &str = "remote_access_enabled";
/// Workspace setting holding an optional tunnel hostname (e.g. Tailscale). When set,
/// it's added to the `Host`/`Origin` allowlist so tunneled requests aren't 421'd.
pub const REMOTE_TUNNEL_HOST_SETTING: &str = "remote_tunnel_host";
/// Workspace setting holding the uuid the desktop app uses as a device on paired machines.
pub const MESH_LOCAL_DEVICE_SETTING: &str = "mesh_local_device_uuid";

/// Workspace keys only the app writes: known when read, refused by every write endpoint.
pub const WORKSPACE_MANAGED_KEYS: &[&str] = &[MESH_LOCAL_DEVICE_SETTING];

/// Keys writable via `PUT /api/features/{id}/settings`. Covers the real
/// columns on the `features` table plus a small set of EAV keys the frontend
/// writes into `feature_settings`.
pub const FEATURE_ALLOWED_KEYS: &[&str] = &[
    "model_session",
    "agent_runtime_session",
    "skip_worktree",
    "layout_state",
    // Per-feature auto layout override: "on" / "off". Unset follows the
    // workspace `layout_auto_mode_default`. See
    // packages/desktop/src/lib/auto-layout/auto-layout-mode.ts.
    "layout_auto_mode",
    super::DRAFT_PROMPT_KEY,
    super::DRAFT_EXTRAS_KEY,
    // Git workflow (per-feature). `worktree_mode` selects how the worktree is
    // provisioned at feature creation: "new" (default), "reuse" (attach to an
    // existing branch / its worktree), or "skip". `worktree_reuse_branch`
    // carries the branch name when mode = "reuse". `worktree_base_branch`
    // (mode = "new" only) overrides the source branch the new worktree forks
    // from — defaults to the project's current HEAD when unset.
    // `target_branch` overrides the auto-detected compare target.
    // `git_view_mode` persists the Git tab segmented control: "uncommitted"
    // or "vs-target".
    "worktree_mode",
    "worktree_reuse_branch",
    "worktree_base_branch",
    "target_branch",
    "git_view_mode",
    // The machine "Auto" placement chose for this conversation and why
    // (JSON `PlacementSummary`, validated on write).
    PLACEMENT_SETTING_KEY,
];

/// Keys writable via `PUT /api/projects/{id}/settings`.
pub const PROJECT_ALLOWED_KEYS: &[&str] = &[
    "branch_prefix",
    "default_worktree_mode",
    "color",
    // Path to a logo file displayed instead of the accent dot. Project-relative
    // when the file lives in the repo, absolute when picked from elsewhere.
    // Empty string clears it and restores the color dot.
    "icon_path",
    "setup_worktree",
    // Shell commands run inside a worktree just before Cadencr removes it.
    "destroy_worktree",
    // Per-project editor tooling selection (Phase 4). Each falls back to the
    // workspace-scoped default when unset on the project (see the matching
    // entries in WORKSPACE_ALLOWED_KEYS). `editor_typescript_server` picks the
    // TS type checker; `editor_linter` picks an optional linter; `editor_formatter`
    // picks the format-on-save / format-command formatter; `editor_format_on_save`
    // toggles auto-format on save.
    "editor_typescript_server",
    "editor_linter",
    "editor_lsp_languages",
    "editor_lsp_ignored_languages",
    "editor_formatter",
    "editor_format_on_save",
    // Project-scoped JSON map of exact-file and extension language-mode
    // associations selected from the editor status bar.
    "editor_language_overrides",
    // Node id of the machine this project's tasks prefer (placement engine);
    // empty for none. Mesh-wide, so it travels with the portable settings.
    PREFERRED_MACHINE_KEY,
];

/// Workspace keys the app no longer reads or writes. They can't be changed any
/// more, but settings files that still carry them load without a warning.
pub const RETIRED_WORKSPACE_KEYS: &[&str] = &[
    "loader_style",
    // Marked the one-time switch of every macOS install to the notch.
    "notch_default_applied",
    "sidebar_right_collapsed",
];

/// Keys writable via `PUT /api/workspace/settings/{key}`.
pub const WORKSPACE_ALLOWED_KEYS: &[&str] = &[
    // Active Claude Code env profile name
    "claude_code_active_profile",
    // Structured Codex app-server profiles and the stable id selected by default.
    "codex_profiles",
    "codex_active_profile",
    // Onboarding-set CLI binary paths (consumed by `apply_binary_overrides_from_settings`).
    "claude_cli_path",
    "opencode_cli_path",
    "codex_cli_path",
    // Per-provider opt-in for the dangerous "skip every check" mode. The
    // Codex boolean remains writable for old clients; current clients use
    // `codex_permission_mode` instead.
    "claude_bypass_permissions_enabled",
    "codex_full_access_enabled",
    "codex_permission_mode",
    // UI chrome
    "sidebar_left_width",
    "sidebar_provider_logos",
    // JSON array of `provider` or `provider/profile` accounts.
    "quota_hidden_accounts",
    // JSON object: provider id → id of the limit its sidebar mark shows.
    "quota_sidebar_limits",
    "sidebar_collapsed",
    // Sidebar expansion memory, each a JSON array of ids: expanded project ids,
    // collapsed parent-conversation ids, project ids with archived shown.
    "sidebar_expanded_projects",
    "sidebar_collapsed_subtrees",
    "sidebar_archived_open_projects",
    // Saved sidebar views: a JSON array of `{id, name, query}` (queries use the
    // Agents grid filter language), and the id of the one shown ("" for none).
    "sidebar_views",
    "sidebar_active_view",
    // The "Manual" conversation order: a JSON array of conversation ids, the
    // order every sidebar group sorts by (each group keeps its members' order).
    "sidebar_conversation_order",
    // Sidebar display options (density, row template, filter) live in
    // `SIDEBAR_DISPLAY_KEYS` below.
    // UI zoom is kept per device type: desktop scales via the Electron native
    // zoom factor, mobile (remote browser/PWA) via CSS zoom — independent levels.
    "zoom_global",
    "zoom_mobile",
    "unified_agents_per_row",
    // JSON array of `<provider>:<model>` keys the user starred in the model
    // pickers. Starred models are grouped above the rest in every selector.
    "favorite_models",
    // Active theme (id from packages/desktop/src/lib/themes/registry.ts)
    "theme_current",
    // System-theme sync. When enabled, the frontend resolves the active theme
    // from the current OS appearance plus the two appearance-specific theme ids.
    "theme_follow_system",
    "theme_system_light",
    "theme_system_dark",
    // JSON array of user-theme ids (the directory slugs under
    // `~/.cadencr/plugins/themes/`) the user disabled. A disabled theme stays on disk
    // and in the gallery but is hidden from the picker. Opt-out rather than
    // opt-in so a freshly created theme is immediately usable.
    "theme_user_disabled",
    // Editor preferences
    "editor_vim_mode",
    "editor_auto_save",
    "editor_git_blame",
    "editor_max_tabs",
    // Workspace-scoped DEFAULTS for the per-project editor tooling keys above.
    // A project without an explicit value inherits these (frontend resolves
    // project-then-workspace). Mirrored in PROJECT_ALLOWED_KEYS.
    "editor_typescript_server",
    "editor_linter",
    "editor_lsp_languages",
    "editor_lsp_ignored_languages",
    "editor_formatter",
    "editor_format_on_save",
    // File-tree icon set used by the editor's @pierre/trees-based file tree.
    // One of "minimal", "standard", or "complete" — defaulting to "standard"
    // when unset. Stored as a workspace setting because the choice is global,
    // not project- or feature-scoped.
    "editor_file_tree_icon_set",
    "editor_sidebar_collapsed",
    "git_sidebar_collapsed",
    "git_merge_mode",
    // Global preferred git diff layout: "unified" (single column) or "split"
    // (side-by-side). Drives DiffViewer everywhere diffs render; the in-context
    // Split/Unified toggle writes back to this same key. Defaults "unified".
    "git_diff_view_mode",
    // Global changed-files list layout: "tree" keeps directories while
    // "filenames" shows a compact flat list. Defaults to "tree" when unset.
    "git_diff_tree_display_mode",
    // JSON map of forge hostname → kind/API/auth-source configuration. Tokens
    // never live here; they are stored separately in an owner-only file.
    FORGE_HOSTS_SETTING,
    // Where agent-finished notifications appear: "native" (system banner),
    // "in_app" (Sonner toast inside Cadencr), "notch" (the macOS notch
    // island), or "off". Mirrors
    // NOTIFICATION_MODE_KEY in packages/desktop/src/lib/notification-mode.ts.
    "notification_mode",
    // Notch island behavior (notification_mode = "notch"): `always_on` keeps
    // the compact island visible while agents are tracked, `always_animate`
    // lets the logo keep moving in the compact state.
    // `display_mode` selects the built-in display, both, or the primary display.
    "notch_always_on",
    "notch_always_animate",
    "notch_display_mode",
    "notch_primary_style",
    // Workspace-scope agent selection. `*_session` holds the pair the user
    // last prompted with (written by the backend, not a configured default);
    // `auto_name` is global-only, with an optional custom system prompt.
    "model_session",
    "last_prompt_selection",
    "model_auto_name",
    "agent_runtime_session",
    "agent_runtime_auto_name",
    // Custom system prompt for session auto-naming. Free-form; empty or unset
    // means the built-in default (DEFAULT_AUTO_NAME_SYSTEM_PROMPT in
    // conversations: ws_session/auto_name). Empty write = reset to default.
    "auto_name_system_prompt",
    // First-run onboarding overlay state.
    // `onboarding_step` is one of the values defined in
    // packages/desktop/src/lib/onboarding-step.ts; missing/unset is treated as
    // step "welcome" by the frontend so existing installs see the overlay
    // until they dismiss or complete it.
    // `default_agent_provider` is set during the onboarding's "pick agent"
    // step (provider id from the agent catalog).
    "onboarding_step",
    "default_agent_provider",
    // Set to "true" from the per-project onboarding dialog's "Don't show this
    // again" checkbox. When "true", adding a new project skips the color +
    // worktree-setup onboarding modal. Missing/unset = show the modal.
    "project_onboarding_dismissed",
    // In-app guides. `guides_enabled` "false" stops them opening by themselves
    // (unset means on). The app writes the other two: `guides_seen`, a JSON
    // array of the closed or finished guide ids, and `guides_baseline_version`,
    // the app version this user started from ("0.0.0" for a newcomer). See
    // packages/desktop/src/lib/guides/guide-settings.ts.
    "guides_enabled",
    "guides_seen",
    "guides_baseline_version",
    // Master switch for fluid UI animations. When unset the frontend falls back
    // to the OS `prefers-reduced-motion` media query. Stored as "true" / "false".
    "animations_enabled",
    "ui_language",
    "ui_language_initialized",
    // Workspace default for the feature page's auto layout mode (panes follow
    // the agent and opened links). "true" / "false"; unset means on. Each
    // feature can override it via `layout_auto_mode`.
    "layout_auto_mode_default",
    // Keyboard shortcuts bound to saved layouts, as a JSON object mapping a
    // `feature_layouts.id` to its registry key tokens: `{"3":["mod","alt","1"]}`.
    // See packages/desktop/src/lib/layout-shortcuts.ts.
    "layout_shortcuts",
    // Whether fullscreen mode (sidebar folded, current tab only) survives a
    // switch to another conversation. "true" / "false"; unset means off: the
    // switch leaves fullscreen.
    "layout_fullscreen_keep_on_switch",
    // Whether the root pane of a split is drawn as a card like the panes beside
    // it. "true" / "false"; unset means off: it stays the page's ground.
    "layout_root_pane_card",
    // The Home tab's sections, top to bottom, and those the user hid, as
    // comma-separated ids. See packages/desktop/src/lib/home/home-sections.ts.
    "home_section_order",
    "home_hidden_sections",
    // Custom tabs shown in place of built-in feature-page tabs, as a JSON
    // object `{"git":"my-vcs"}` (docs/CUSTOM_TABS.md §10). Unset: every
    // built-in shows. See packages/desktop/src/lib/plugin-tabs/tab-replacements.ts.
    "custom_tab_replacements",
    // "Season mode": temporary effects during the year's events. Purely cosmetic,
    // theme-independent. Stored as "true" / "false"; unset means off. Mirrors
    // SEASON_MODE_SETTING_KEY in packages/desktop/src/lib/season/season-setting.ts.
    "season_mode",
    // Monospace font family for the terminal, editor, and code snippets.
    // A missing value means "Default" (see DEFAULT_MONO_STACK in
    // packages/desktop/src/lib/fonts/constants.ts). Stored as the raw family
    // name. Global choice, so workspace-scoped.
    "mono_font_family",
    // Global agent stream verbosity. One of the AGENT_VERBOSITY_MODES values
    // in packages/desktop/src/lib/agent-verbosity.ts (currently "maximal" |
    // "auto_collapse" | "collapsed" | "compact"). The frontend is the source
    // of truth for the set; this allowlist only gates the write endpoint.
    "agent_stream_verbosity_mode",
    // Global agent stream "Summary mode" toggle. Stored as "true" / "false"
    // (default false when unset). When on, the frontend collapses each agent
    // turn's tool calls into a single recap block (per-tool counts) followed by
    // the turn's final message. Independent of the verbosity mode above; this
    // allowlist only gates the write endpoint. See
    // packages/desktop/src/lib/agent-verbosity.ts.
    "agent_stream_summary_mode",
    // Agent tab "Message navigator" rail (ticks marking each user prompt on
    // the stream's right edge). Stored as "true" / "false"; unset means
    // enabled. See packages/desktop/src/lib/agent-message-navigator.ts.
    "agent_message_navigator_enabled",
    // The band behind the message navigator's ticks marking the prompts whose
    // turns are on screen. Stored as "true" / "false"; unset means enabled.
    // See packages/desktop/src/lib/agent-message-navigator.ts.
    "agent_message_navigator_range_enabled",
    // Agent tab "Sticky prompt": while a reply is read, a one-line reminder at the
    // top of the transcript recalls the prompt it answers. "true" / "false"; unset
    // means enabled. See packages/desktop/src/lib/agent-message-navigator.ts.
    "agent_sticky_prompt_enabled",
    // The agent's suggested next message: a model call each, so unset means disabled.
    "prompt_suggestions_enabled",
    // How the composer's context meter reads, cycled by clicking it. One of
    // the CONTEXT_METER_DISPLAYS values in
    // packages/desktop/src/lib/context-meter-display.ts; unset means
    // "bar_percent". This allowlist only gates the write endpoint.
    "composer_context_meter_display",
    // Plays the welcome-step intro animation exactly once, on the very first
    // open of the onboarding overlay. Set to "true" by `WelcomeIntro` after
    // the animation completes (or the user clicks to skip).
    "onboarding_intro_shown",
    // Browser workspace preferences. `browser_default_mode` is "normal" or
    // "private" and `browser_search_engine` selects the address-bar search
    // provider (see packages/desktop/src/lib/browser-settings.ts).
    // `browser_mcp_enabled` is "true"/"false" (default enabled) and gates
    // whether the `cadencr-browser` MCP is attached to agent turns — read in
    // the session-prompt spawn path.
    "browser_default_mode",
    "browser_search_engine",
    // JSON array of domains whose links open in Cadencr's own browser tab
    // (instead of the system browser). Default seeded by the frontend with
    // localhost/127.0.0.1. See packages/desktop/src/lib/link-routing.ts.
    "browser_internal_domains",
    "browser_mcp_enabled",
    "project_mcp_enabled",
    "workspace_mcp_enabled",
    // "true"/"false" (default enabled): after a restart (update, rebuild,
    // crash), resume the agent turns it interrupted. Read by
    // `domain::restart_continuations`.
    "agent_restart_resume_enabled",
    "workspace_mcp_max_result_chars",
    // Storage retention. `retention_compact_archived_enabled` toggles the sweep
    // that removes inline images from tool outputs and shortens large tool
    // outputs in features archived longer than `retention_compact_archived_days`.
    // The conversation, its prompts, replies and tool arguments are never
    // deleted; the feature is marked `content_compacted_at`.
    "retention_compact_archived_enabled",
    "retention_compact_archived_days",
    // Remote access (host UI). `remote_access_enabled` persists whether the
    // remote listener auto-starts at launch; `remote_tunnel_host` holds an
    // optional tunnel hostname (e.g. Tailscale) added to the Host/Origin
    // allowlist. Both are written via the settings store, so we reference the
    // canonical key constants to keep this allowlist in sync with their source.
    REMOTE_ENABLED_SETTING,
    REMOTE_TUNNEL_HOST_SETTING,
    // Neovim Power Mode intensity (Phase 1a). One of "off", "basic", "arcade".
    "editor_vim_mode_level",
    "editor_backend",
];

/// Prefixes whose suffix is a free-form `<provider>_<model-id>` identifier.
/// Models are discovered dynamically per provider, so the suffix can't be
/// enumerated — it carries whatever characters a provider's ids use: OpenCode
/// provider-scoped refs (`opencode_openai/gpt-5.4`, the `/`), the `[1m]`
/// 1M-context suffix (`claude_code_claude-fable-5[1m]`, the brackets), version
/// dots, and so on. The suffix is only ever a JSON object key whose value is a
/// constrained effort level — it never reaches a path or shell — so we accept
/// any non-empty suffix and reject only whitespace/control characters (which no
/// real model id contains) rather than maintaining a brittle character set.
pub(super) const WORKSPACE_MODEL_PREFIXES: &[&str] =
    &[crate::settings::THINKING_EFFORT_MODEL_PREFIX];

/// Sidebar display options, also writable via `PUT /api/workspace/settings/{key}`.
/// Every key has a validator in `settings_store::registry::sidebar`, and the
/// frontend mirrors the value sets in `packages/desktop/src/lib/sidebar-config.ts`.
pub const SIDEBAR_DISPLAY_KEYS: &[&str] = &[
    "sidebar_density",
    "sidebar_font_size",
    "sidebar_title_lines",
    "sidebar_row_height",
    "sidebar_color_mode",
    "sidebar_title_source",
    "sidebar_row_status",
    "sidebar_row_time",
    "sidebar_row_branch",
    "sidebar_row_worktree_icon",
    "sidebar_row_diff",
    "sidebar_row_pr",
    "sidebar_row_ports",
    "sidebar_row_activity",
    "sidebar_row_label",
    "sidebar_row_provider",
    "sidebar_row_machine",
    "sidebar_type_to_filter",
    "sidebar_row_pending_request",
    "sidebar_project_badges",
    "sidebar_block_for_me",
    "sidebar_for_me_limit",
    "sidebar_for_me_ack",
    "sidebar_dormant_after",
    "sidebar_reveal_active",
    "sidebar_rail",
    "sidebar_block_working",
    "sidebar_block_recent",
    "sidebar_recent_count",
    "sidebar_block_counts",
    "sidebar_hide_empty_blocks",
    "sidebar_gate_popover",
    "sidebar_flash_on_change",
    "sidebar_auto_collapse",
    "sidebar_lens",
    "sidebar_conversation_sort",
    "sidebar_project_sort",
    "sidebar_sticky_headers",
    "sidebar_row_preview",
    "sidebar_row_todos",
    "sidebar_row_plugins",
    "sidebar_details_pr",
    "sidebar_uniform_rows",
    "sidebar_compact_rows",
    "sidebar_block_order",
    "sidebar_folded_blocks",
];

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn editor_vim_mode_level_is_in_workspace_allowlist() {
        assert!(
            WORKSPACE_ALLOWED_KEYS.contains(&"editor_vim_mode_level"),
            "editor_vim_mode_level must be in WORKSPACE_ALLOWED_KEYS"
        );
    }
}
