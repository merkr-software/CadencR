//! In-code defaults and value validators for constrained settings.
//!
//! Only keys with a constrained value shape (booleans, enums, numbers) get a
//! spec here. Free-form keys (model ids, CLI paths, theme ids, hex colors,
//! shell commands, draft text) are intentionally absent: they're validated only
//! for being known (via the allowlist) and otherwise kept verbatim. This keeps
//! validation from ever rejecting a legitimately free value.
//!
//! `default` is the value substituted at read time when a value fails its
//! validator (super-defensive: a bad value never breaks the app). `None` means
//! "treat an invalid value as unset" and let the consumer's own fallback apply.

mod home;
mod lsp_languages;
mod sidebar;
mod tab_replacements;
pub mod virtual_skill_config;

use crate::shared::json_input;

/// The shape a setting's string value must take.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ValueKind {
    /// `"true"` or `"false"`.
    Bool,
    LspLanguages,
    StringArray,
    /// A JSON object of nonempty strings.
    StringMap,
    /// One of a fixed set of strings.
    Enum(&'static [&'static str]),
    /// Parses as a number.
    Number,
    /// Parses as an integer within an inclusive range.
    IntegerRange {
        min: i64,
        max: i64,
    },
    /// Comma-separated values from a fixed set, none twice; empty is the empty list.
    IdList(&'static [&'static str]),
    /// A JSON object of replaceable built-in tab → custom tab id.
    TabReplacements,
    /// A machine's node id (lowercase hyphenated UUID), or empty for none.
    MachineId,
    /// A JSON object storing a virtual skill's last-used wizard configuration.
    VirtualSkillConfig,
}

#[derive(Clone, Copy, Debug)]
pub struct SettingSpec {
    pub kind: ValueKind,
    pub default: Option<&'static str>,
}

impl SettingSpec {
    const fn new(kind: ValueKind, default: Option<&'static str>) -> Self {
        Self { kind, default }
    }

    /// Whether `value` satisfies this spec's kind.
    pub fn is_valid(&self, value: &str) -> bool {
        match self.kind {
            ValueKind::Bool => value == "true" || value == "false",
            ValueKind::LspLanguages => lsp_languages::is_valid(value),
            ValueKind::StringArray => {
                json_input::array::<String>(value, json_input::MAX_SETTING_BYTES)
                    .is_ok_and(|ids| ids.iter().all(|id| !id.is_empty()))
            }
            ValueKind::StringMap => json_input::object(value, json_input::MAX_SETTING_BYTES)
                .is_ok_and(|map| {
                    map.values()
                        .all(|value| value.as_str().is_some_and(|text| !text.is_empty()))
                }),
            ValueKind::Enum(allowed) => allowed.contains(&value),
            ValueKind::Number => value
                .trim()
                .parse::<f64>()
                .is_ok_and(|number| number.is_finite()),
            ValueKind::IntegerRange { min, max } => value
                .trim()
                .parse::<i64>()
                .is_ok_and(|number| (min..=max).contains(&number)),
            ValueKind::IdList(allowed) => is_id_list(value, allowed),
            ValueKind::TabReplacements => tab_replacements::is_valid(value),
            ValueKind::MachineId => is_preferred_machine_value(value),
            ValueKind::VirtualSkillConfig => virtual_skill_config::is_valid(value),
        }
    }
}

/// Whether `value` can be stored as `preferred_machine`: empty (no
/// preference) or a node id as nodes write theirs.
pub fn is_preferred_machine_value(value: &str) -> bool {
    value.is_empty() || crate::shared::cross_machine_id::is_canonical_uuid(value)
}

fn is_id_list(value: &str, allowed: &[&str]) -> bool {
    if value.is_empty() {
        return true;
    }
    let ids: Vec<&str> = value.split(',').collect();
    ids.iter()
        .enumerate()
        .all(|(index, id)| allowed.contains(id) && !ids[..index].contains(id))
}

const BOOL: ValueKind = ValueKind::Bool;
const NUMBER: ValueKind = ValueKind::Number;

/// Validators for the Phase-4 editor tooling keys. Shared between the workspace
/// (global default) and project scopes so a value valid at one scope is valid
/// at the other. Returns `None` for keys not in this set.
fn editor_tooling_spec(key: &str) -> Option<SettingSpec> {
    let spec = match key {
        "editor_lsp_languages" => SettingSpec::new(ValueKind::LspLanguages, None),
        "editor_lsp_ignored_languages" => SettingSpec::new(ValueKind::StringArray, None),
        "editor_typescript_server" => SettingSpec::new(
            ValueKind::Enum(&["typescript-language-server", "tsgo"]),
            Some("typescript-language-server"),
        ),
        "editor_linter" => SettingSpec::new(
            ValueKind::Enum(&["off", "eslint", "biome", "oxlint"]),
            Some("off"),
        ),
        "editor_formatter" => SettingSpec::new(
            ValueKind::Enum(&["off", "biome", "oxfmt", "prettier"]),
            Some("off"),
        ),
        "editor_format_on_save" => SettingSpec::new(BOOL, Some("false")),
        _ => return None,
    };
    Some(spec)
}

fn prefixed_workspace_spec(key: &str) -> Option<SettingSpec> {
    if crate::settings_allowlist::is_provider_access_mode_key(key) {
        return Some(SettingSpec::new(
            ValueKind::Enum(&["default", "fullAccess", "autoReview"]),
            Some("default"),
        ));
    }
    if crate::settings_allowlist::is_virtual_skill_config_key(key) {
        return Some(SettingSpec::new(ValueKind::VirtualSkillConfig, None));
    }
    None
}

/// What the sidebar shows of the accounts' plan limits.
fn quota_spec(key: &str) -> Option<SettingSpec> {
    match key {
        "quota_hidden_accounts" => Some(SettingSpec::new(ValueKind::StringArray, Some("[]"))),
        // Invalid → unset: each provider shows its lowest limit.
        "quota_sidebar_limits" => Some(SettingSpec::new(ValueKind::StringMap, None)),
        _ => None,
    }
}

/// The in-app guides: on until turned off, and the ids of those already seen.
fn guide_spec(key: &str) -> Option<SettingSpec> {
    match key {
        "guides_enabled" => Some(SettingSpec::new(BOOL, Some("true"))),
        "guides_seen" => Some(SettingSpec::new(ValueKind::StringArray, Some("[]"))),
        _ => None,
    }
}

/// Spec for a workspace/global key, or `None` for free-form keys.
pub fn workspace_spec(key: &str) -> Option<SettingSpec> {
    if let Some(spec) = editor_tooling_spec(key)
        .or_else(|| sidebar::sidebar_display_spec(key))
        .or_else(|| home::home_spec(key))
        .or_else(|| quota_spec(key))
        .or_else(|| guide_spec(key))
        .or_else(|| prefixed_workspace_spec(key))
    {
        return Some(spec);
    }
    let spec = match key {
        // Booleans default to "false" — the historical "unset == off" behavior.
        "editor_vim_mode"
        | "editor_auto_save"
        | "editor_git_blame"
        | "sidebar_collapsed"
        | "editor_sidebar_collapsed"
        | "git_sidebar_collapsed"
        | "theme_follow_system"
        | "notch_always_animate"
        | "claude_bypass_permissions_enabled"
        | "codex_full_access_enabled"
        | "onboarding_intro_shown"
        | "layout_fullscreen_keep_on_switch"
        | "layout_root_pane_card"
        | "ui_language_initialized" => SettingSpec::new(BOOL, Some("false")),
        // These default on.
        "sidebar_provider_logos"
        | "layout_auto_mode_default"
        | "notch_always_on"
        | "browser_mcp_enabled"
        | "project_mcp_enabled"
        | "workspace_mcp_enabled"
        | "agent_restart_resume_enabled" => SettingSpec::new(BOOL, Some("true")),
        // Unset or invalid → the system's reduced motion preference decides.
        "animations_enabled" => SettingSpec::new(BOOL, None),
        "ui_language" => SettingSpec::new(
            ValueKind::Enum(super::interface_language::VALUES),
            Some("system"),
        ),
        "workspace_mcp_max_result_chars" => SettingSpec::new(NUMBER, Some("100000")),
        // Storage retention is the only lossy maintenance pass (it drops tool
        // output images and shortens large tool outputs), so users must
        // explicitly opt in.
        "retention_compact_archived_enabled" | "prompt_suggestions_enabled" => {
            SettingSpec::new(BOOL, Some("false"))
        }
        "retention_compact_archived_days" => {
            SettingSpec::new(ValueKind::IntegerRange { min: 1, max: 365 }, Some("30"))
        }
        // Enums (mirrors the frontend option sets).
        "notification_mode" => SettingSpec::new(
            ValueKind::Enum(&["native", "in_app", "notch", "off"]),
            Some("native"),
        ),
        "notch_display_mode" => SettingSpec::new(
            ValueKind::Enum(&["builtin_always", "both", "primary"]),
            Some("builtin_always"),
        ),
        "notch_primary_style" => SettingSpec::new(
            ValueKind::Enum(&["none", "strip_4", "strip_8", "builtin"]),
            Some("strip_8"),
        ),
        "browser_default_mode" => {
            SettingSpec::new(ValueKind::Enum(&["normal", "private"]), Some("normal"))
        }
        "browser_search_engine" => SettingSpec::new(
            ValueKind::Enum(&["google", "duckduckgo", "bing", "brave"]),
            Some("google"),
        ),
        "editor_file_tree_icon_set" => SettingSpec::new(
            ValueKind::Enum(&["minimal", "standard", "complete"]),
            Some("standard"),
        ),
        "git_diff_view_mode" => {
            SettingSpec::new(ValueKind::Enum(&["unified", "split"]), Some("unified"))
        }
        "editor_vim_mode_level" => {
            SettingSpec::new(ValueKind::Enum(&["0", "1", "2", "3"]), Some("0"))
        }
        // Invalid → unset: every built-in tab shows.
        "custom_tab_replacements" => SettingSpec::new(ValueKind::TabReplacements, None),
        "agent_stream_verbosity_mode" => SettingSpec::new(
            ValueKind::Enum(&["maximal", "auto_collapse", "collapsed", "compact"]),
            None,
        ),
        // Numbers — invalid input falls through to the consumer's own default.
        "sidebar_left_width"
        | "editor_max_tabs"
        | "zoom_global"
        | "zoom_mobile"
        | "unified_agents_per_row" => SettingSpec::new(NUMBER, None),
        _ => return None,
    };
    Some(spec)
}

/// Spec for a project key, or `None` for free-form keys.
pub fn project_spec(key: &str) -> Option<SettingSpec> {
    if let Some(spec) = editor_tooling_spec(key) {
        return Some(spec);
    }
    match key {
        "default_worktree_mode" => Some(SettingSpec::new(
            ValueKind::Enum(&["new", "reuse", "skip"]),
            None,
        )),
        crate::settings_allowlist::PREFERRED_MACHINE_KEY => {
            Some(SettingSpec::new(ValueKind::MachineId, None))
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ui_language_accepts_a_catalog_or_the_system_preference() {
        let spec = workspace_spec("ui_language").unwrap();
        assert_eq!(spec.default, Some("system"));
        for value in [
            "system", "en-US", "es-ES", "de-DE", "ja-JP", "fr-FR", "pt-BR", "en", "fr",
        ] {
            assert!(spec.is_valid(value));
        }
        assert!(spec.is_valid("legacy-english"));
        assert!(!spec.is_valid("unavailable"));
    }

    #[test]
    fn bool_spec_validates() {
        let spec = workspace_spec("editor_auto_save").unwrap();
        assert!(spec.is_valid("true"));
        assert!(spec.is_valid("false"));
        assert!(!spec.is_valid("yes"));
        // As the editor reads it unset: auto-save is off until turned on.
        assert_eq!(spec.default, Some("false"));
    }

    #[test]
    fn animations_have_no_default_of_their_own() {
        let spec = workspace_spec("animations_enabled").unwrap();
        assert!(spec.is_valid("false") && !spec.is_valid("yes"));
        assert_eq!(spec.default, None);
    }

    #[test]
    fn provider_access_mode_defaults_accept_only_access_mode_ids() {
        let spec = workspace_spec("provider_access_mode.acme-agent").unwrap();
        for value in ["default", "fullAccess", "autoReview"] {
            assert!(spec.is_valid(value), "{value}");
        }
        assert!(!spec.is_valid("bypassPermissions"));
        assert_eq!(spec.default, Some("default"));
        assert!(workspace_spec("provider_access_mode.Bad Id").is_none());
    }

    #[test]
    fn virtual_skill_config_validates_json_shape_without_default() {
        let spec = workspace_spec("virtual_skill_config.review").unwrap();
        assert_eq!(spec.default, None);
        assert!(spec.is_valid("{}"));
        assert!(spec
            .is_valid(r#"{"target":{"providerId":"codex","modelId":"gpt-5"},"worktree":"new"}"#));
        assert!(!spec.is_valid(r#"{"worktree":"invalid"}"#));
        assert!(workspace_spec("virtual_skill_config.Bad Name").is_none());
    }

    #[test]
    fn sidebar_limits_accept_only_a_map_of_ids() {
        let spec = workspace_spec("quota_sidebar_limits").unwrap();
        for valid in [
            "{}",
            r#"{"claude_code":"five_hour","codex":"codex:primary"}"#,
        ] {
            assert!(spec.is_valid(valid), "{valid}");
        }
        for invalid in [
            "",
            "[]",
            r#"{"codex":null}"#,
            r#"{"codex":""}"#,
            r#"{"codex":1}"#,
        ] {
            assert!(!spec.is_valid(invalid), "{invalid}");
        }
    }

    #[test]
    fn guides_open_by_themselves_until_turned_off_and_none_is_seen() {
        let enabled = workspace_spec("guides_enabled").unwrap();
        assert_eq!(enabled.default, Some("true"));
        assert!(enabled.is_valid("false") && !enabled.is_valid("off"));
        let seen = workspace_spec("guides_seen").unwrap();
        assert_eq!(seen.default, Some("[]"));
        assert!(seen.is_valid("[]") && seen.is_valid(r#"["worktrees"]"#));
        assert!(!seen.is_valid("worktrees") && !seen.is_valid("[1]"));
        // A version string: the desktop hides guides it can't compare with it.
        assert!(workspace_spec("guides_baseline_version").is_none());
    }

    #[test]
    fn auto_layout_defaults_on() {
        assert_eq!(
            workspace_spec("layout_auto_mode_default").unwrap().default,
            Some("true")
        );
    }

    #[test]
    fn fullscreen_ends_on_conversation_switch_by_default() {
        let spec = workspace_spec("layout_fullscreen_keep_on_switch").unwrap();
        assert_eq!(spec.default, Some("false"));
    }

    #[test]
    fn root_pane_of_a_split_is_not_a_card_by_default() {
        let spec = workspace_spec("layout_root_pane_card").unwrap();
        assert_eq!(spec.default, Some("false"));
    }

    #[test]
    fn mcp_setting_defaults_enable_agent_mcp_tools_by_default() {
        assert_eq!(
            workspace_spec("project_mcp_enabled").unwrap().default,
            Some("true")
        );
        assert_eq!(
            workspace_spec("workspace_mcp_enabled").unwrap().default,
            Some("true")
        );
        assert_eq!(
            workspace_spec("workspace_mcp_max_result_chars")
                .unwrap()
                .default,
            Some("100000")
        );
        assert!(workspace_spec("project_mcp_allow_spawn").is_none());
        assert!(workspace_spec("project_mcp_allow_send_message").is_none());
    }

    #[test]
    fn enum_spec_validates() {
        let spec = workspace_spec("notification_mode").unwrap();
        assert!(spec.is_valid("native"));
        assert!(spec.is_valid("notch"));
        assert!(!spec.is_valid("loud"));
    }

    #[test]
    fn notch_display_mode_validates_and_preserves_the_builtin_default() {
        let spec = workspace_spec("notch_display_mode").unwrap();
        for mode in ["builtin_always", "both", "primary"] {
            assert!(spec.is_valid(mode));
        }
        assert!(!spec.is_valid("all"));
        assert_eq!(spec.default, Some("builtin_always"));
    }

    #[test]
    fn notch_primary_style_validates_and_keeps_the_current_strip_by_default() {
        let spec = workspace_spec("notch_primary_style").unwrap();
        for style in ["none", "strip_4", "strip_8", "builtin"] {
            assert!(spec.is_valid(style));
        }
        assert!(!spec.is_valid("strip_5"));
        assert_eq!(spec.default, Some("strip_8"));
    }

    #[test]
    fn browser_search_engine_spec_matches_frontend_options() {
        let spec = workspace_spec("browser_search_engine").unwrap();
        for valid in ["google", "duckduckgo", "bing", "brave"] {
            assert!(spec.is_valid(valid), "expected {valid} to be valid");
        }
        assert!(!spec.is_valid("ask-jeeves"));
        assert_eq!(spec.default, Some("google"));
    }

    #[test]
    fn git_diff_view_mode_spec_validates_and_defaults() {
        let spec = workspace_spec("git_diff_view_mode").unwrap();
        assert!(spec.is_valid("unified"));
        assert!(spec.is_valid("split"));
        assert!(!spec.is_valid("inline"));
        assert_eq!(spec.default, Some("unified"));
    }

    #[test]
    fn number_spec_validates() {
        let spec = workspace_spec("zoom_global").unwrap();
        assert!(spec.is_valid("1.25"));
        assert!(!spec.is_valid("big"));
        assert!(!spec.is_valid("NaN"));
        assert!(!spec.is_valid("inf"));
    }

    #[test]
    fn retention_days_are_bounded_integers() {
        let spec = workspace_spec("retention_compact_archived_days").unwrap();
        for valid in ["1", "30", "365"] {
            assert!(spec.is_valid(valid), "{valid}");
        }
        for invalid in ["NaN", "1.5", "0", "366", "-1"] {
            assert!(!spec.is_valid(invalid), "{invalid}");
        }
    }

    #[test]
    fn free_form_keys_have_no_spec() {
        assert!(workspace_spec("theme_current").is_none());
        assert!(workspace_spec("claude_cli_path").is_none());
        assert!(project_spec("branch_prefix").is_none());
        assert!(project_spec("setup_worktree").is_none());
    }

    #[test]
    fn preferred_machine_takes_a_node_id_or_nothing() {
        let spec = project_spec("preferred_machine").unwrap();
        assert!(spec.is_valid(""));
        assert!(spec.is_valid("3f2504e0-4f89-41d3-9a0c-0305e82c3301"));
        assert!(!spec.is_valid("Studio"));
        assert!(workspace_spec("preferred_machine").is_none());
    }

    #[test]
    fn project_enum_spec_validates() {
        let spec = project_spec("default_worktree_mode").unwrap();
        assert!(spec.is_valid("new"));
        assert!(!spec.is_valid("clone"));
    }

    #[test]
    fn editor_tooling_specs_present_at_both_scopes() {
        for key in [
            "editor_typescript_server",
            "editor_linter",
            "editor_formatter",
            "editor_format_on_save",
        ] {
            assert!(
                workspace_spec(key).is_some(),
                "{key} missing workspace spec"
            );
            assert!(project_spec(key).is_some(), "{key} missing project spec");
        }
    }

    #[test]
    fn editor_vim_mode_level_accepts_0_to_3_and_rejects_others() {
        let spec = workspace_spec("editor_vim_mode_level").expect("key must be registered");
        assert_eq!(spec.default, Some("0"));
        for valid in ["0", "1", "2", "3"] {
            assert!(spec.is_valid(valid), "expected {valid} to be valid");
        }
        assert!(!spec.is_valid("4"));
        assert!(!spec.is_valid("true"));
    }

    #[test]
    fn sidebar_provider_logos_default_on_and_validate() {
        let spec = workspace_spec("sidebar_provider_logos").unwrap();
        assert_eq!(spec.default, Some("true"));
        assert!(spec.is_valid("true"));
        assert!(spec.is_valid("false"));
        assert!(!spec.is_valid("hidden"));
    }

    #[test]
    fn editor_tooling_enums_validate_and_default() {
        let ts = project_spec("editor_typescript_server").unwrap();
        assert!(ts.is_valid("tsgo"));
        assert!(ts.is_valid("typescript-language-server"));
        assert!(!ts.is_valid("flow"));
        assert_eq!(ts.default, Some("typescript-language-server"));

        let linter = project_spec("editor_linter").unwrap();
        assert!(linter.is_valid("off"));
        assert!(linter.is_valid("biome"));
        assert!(!linter.is_valid("tslint"));
        assert_eq!(linter.default, Some("off"));

        let fmt = project_spec("editor_formatter").unwrap();
        assert!(fmt.is_valid("prettier"));
        assert!(!fmt.is_valid("eslint"));
        assert_eq!(fmt.default, Some("off"));

        let fos = project_spec("editor_format_on_save").unwrap();
        assert!(fos.is_valid("true"));
        assert!(!fos.is_valid("yes"));
        assert_eq!(fos.default, Some("false"));
    }
}
