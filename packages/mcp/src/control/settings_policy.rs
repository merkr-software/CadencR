//! What the `*_get_settings` / `*_update_settings` MCP tools let an agent see
//! and change: the keys the settings UI writes (the HTTP allowlists), minus the
//! few that would let an agent widen its own reach, with every value checked
//! against the registry before anything is written.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::settings_docs::{self, SettingDoc, SidebarPreset};
use crate::settings_tool::SettingsGroup;
use cadencr_base::settings::{thinking_effort_model_key, THINKING_EFFORT_MODEL_PREFIX};
use cadencr_base::settings_allowlist::{
    PROJECT_ALLOWED_KEYS, SIDEBAR_DISPLAY_KEYS, WORKSPACE_ALLOWED_KEYS,
};
use cadencr_base::settings_store::registry::ValueKind;
use cadencr_base::settings_store::Scope;

/// Keys the settings UI writes but an agent may not: they lift approval gates
/// (permission modes), swap the agent CLI that every future turn runs, route
/// API credentials (Codex profiles, forge hosts), or expose this machine to the
/// network (remote access). `setup_worktree` and `destroy_worktree` stay
/// writable: they are the point of the tools. A setup's output shows in the
/// worktree's setup log; destroy commands show theirs only when one fails, in
/// the error of the removal they kept.
const AGENT_PROTECTED_KEYS: &[&str] = &[
    "claude_bypass_permissions_enabled",
    "codex_full_access_enabled",
    "codex_permission_mode",
    "claude_cli_path",
    "codex_cli_path",
    "opencode_cli_path",
    "codex_profiles",
    cadencr_git::forge::FORGE_HOSTS_SETTING,
    cadencr_mesh::remote::REMOTE_ENABLED_SETTING,
    cadencr_mesh::remote::REMOTE_TUNNEL_HOST_SETTING,
];

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum SettingsScope {
    Global,
    Project,
}

impl SettingsScope {
    fn store_scope(self) -> Scope {
        match self {
            Self::Global => Scope::Workspace,
            Self::Project => Scope::Project,
        }
    }

    fn other(self) -> Self {
        match self {
            Self::Global => Self::Project,
            Self::Project => Self::Global,
        }
    }

    fn label(self) -> &'static str {
        match self {
            Self::Global => "global",
            Self::Project => "project",
        }
    }

    fn is_key_known(self, key: &str) -> bool {
        self.store_scope().is_key_known(key)
    }
}

/// The settings one read is about.
#[derive(Debug)]
pub(super) enum Selection<'a> {
    All,
    Keys(&'a [String]),
    Group(SettingsGroup),
}

impl<'a> Selection<'a> {
    /// Refuse keys or a group the scope doesn't have, so a typo or the wrong
    /// scope isn't mistaken for "unset, the default applies".
    pub(super) fn new(
        scope: SettingsScope,
        keys: &'a [String],
        group: Option<SettingsGroup>,
    ) -> Result<Self, String> {
        let Some(group) = group else {
            check_known_keys(scope, keys)?;
            return Ok(if keys.is_empty() {
                Self::All
            } else {
                Self::Keys(keys)
            });
        };
        if !keys.is_empty() {
            return Err("pass keys or group, not both".into());
        }
        let has_keys = |scope: SettingsScope| {
            writable_keys(scope)
                .any(|key| settings_docs::find(key).is_some_and(|(g, _)| g == group))
        };
        if has_keys(scope) {
            return Ok(Self::Group(group));
        }
        let other = scope.other().label();
        Err(format!(
            "this group has no {} setting; its settings have scope \"{other}\"",
            scope.label()
        ))
    }

    pub(super) fn includes(&self, key: &str) -> bool {
        match self {
            Self::All => true,
            Self::Keys(keys) => keys.iter().any(|wanted| wanted == key),
            Self::Group(group) => group_of(key) == Some(*group),
        }
    }
}

fn group_of(key: &str) -> Option<SettingsGroup> {
    if key.starts_with(THINKING_EFFORT_MODEL_PREFIX) {
        return Some(SettingsGroup::Agents);
    }
    settings_docs::find(key).map(|(group, _)| group)
}

/// Keys an agent may change in one scope, with what they do and the value shape
/// the registry enforces, plus the dynamic key families it can't enumerate.
#[derive(Debug, Serialize)]
pub(super) struct Catalog {
    #[serde(skip_serializing_if = "Option::is_none")]
    guide: Option<&'static str>,
    keys: Vec<CatalogEntry>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    patterns: Vec<KeyPattern>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    presets: Vec<SidebarPreset>,
}

#[derive(Debug, Serialize)]
struct CatalogEntry {
    key: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    group: Option<SettingsGroup>,
    #[serde(flatten)]
    doc: Option<&'static SettingDoc>,
    #[serde(rename = "type")]
    kind: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    allowed: Option<&'static [&'static str]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    min: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    max: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    default: Option<&'static str>,
}

#[derive(Debug, Serialize)]
struct KeyPattern {
    pattern: String,
    description: &'static str,
}

fn is_agent_protected(key: &str) -> bool {
    // Provider access-mode defaults and virtual-skill wizard preferences can
    // lift approval gates (`fullAccess`, `bypassPermissions`).
    AGENT_PROTECTED_KEYS.contains(&key)
        || cadencr_base::settings_allowlist::is_provider_access_mode_key(key)
        || cadencr_base::settings_allowlist::is_virtual_skill_config_key(key)
}

fn writable_keys(scope: SettingsScope) -> impl Iterator<Item = &'static str> {
    let (keys, extra): (&[&'static str], &[&'static str]) = match scope {
        SettingsScope::Global => (WORKSPACE_ALLOWED_KEYS, SIDEBAR_DISPLAY_KEYS),
        SettingsScope::Project => (PROJECT_ALLOWED_KEYS, &[]),
    };
    keys.iter()
        .chain(extra)
        .copied()
        .filter(|key| !is_agent_protected(key))
}

/// The catalog for `scope`, narrowed to `selection`. Keys without a registry
/// spec are free-form strings (commands, ids, colors, JSON-encoded
/// arrays/maps). The sidebar's guide and presets come with its group only: the
/// whole catalog is long enough without them.
pub(super) fn catalog(scope: SettingsScope, selection: &Selection<'_>) -> Catalog {
    let keys = writable_keys(scope)
        .filter(|key| selection.includes(key))
        .map(|key| catalog_entry(scope.store_scope(), key))
        .collect();
    let lists_models = matches!(
        selection,
        Selection::All | Selection::Group(SettingsGroup::Agents)
    );
    let patterns = match scope {
        SettingsScope::Global if lists_models => vec![KeyPattern {
            pattern: thinking_effort_model_key("<provider_id>", "<model_id>"),
            description: "Last-used thinking level for one provider/model pair (a thinking_levels value from project_list_agent_providers).",
        }],
        _ => Vec::new(),
    };
    let is_sidebar = matches!(selection, Selection::Group(SettingsGroup::Sidebar));
    Catalog {
        guide: is_sidebar.then(settings_docs::sidebar_guide),
        keys,
        patterns,
        presets: if is_sidebar {
            settings_docs::sidebar_presets()
        } else {
            Vec::new()
        },
    }
}

fn catalog_entry(scope: Scope, key: &'static str) -> CatalogEntry {
    let spec = scope.spec(key);
    let (kind, allowed, min, max) = match spec.map(|spec| spec.kind) {
        Some(
            ValueKind::LspLanguages
            | ValueKind::StringArray
            | ValueKind::StringMap
            | ValueKind::TabReplacements
            | ValueKind::MachineId
            | ValueKind::VirtualSkillConfig,
        ) => ("string", None, None, None),
        Some(ValueKind::Bool) => ("boolean", None, None, None),
        Some(ValueKind::Enum(values)) => ("enum", Some(values), None, None),
        Some(ValueKind::Number) => ("number", None, None, None),
        Some(ValueKind::IntegerRange { min, max }) => ("integer", None, Some(min), Some(max)),
        Some(ValueKind::IdList(values)) => ("list", Some(values), None, None),
        None => ("string", None, None, None),
    };
    let (group, doc) = settings_docs::find(key).unzip();
    CatalogEntry {
        key,
        group,
        doc,
        kind,
        allowed,
        min,
        max,
        default: spec.and_then(|spec| spec.default),
    }
}

fn check_known_keys(scope: SettingsScope, keys: &[String]) -> Result<(), String> {
    let unknown: Vec<&str> = keys
        .iter()
        .map(String::as_str)
        .filter(|key| !scope.is_key_known(key))
        .collect();
    if unknown.is_empty() {
        Ok(())
    } else {
        Err(format!(
            "unknown {} setting(s): {}; read the catalog with include_catalog=true",
            scope.label(),
            unknown.join(", ")
        ))
    }
}

/// Turn the agent's `values` object into store writes (`None` removes the key
/// so its default applies again). All-or-nothing: every problem is reported at
/// once and nothing is written unless every entry is acceptable.
pub(super) fn validate_updates(
    scope: SettingsScope,
    values: &serde_json::Map<String, Value>,
) -> Result<BTreeMap<String, Option<String>>, String> {
    if values.is_empty() {
        return Err("values must contain at least one setting".into());
    }
    let mut updates = BTreeMap::new();
    let mut problems = Vec::new();
    for (key, raw) in values {
        match validate_entry(scope, key, raw) {
            Ok(value) => {
                updates.insert(key.clone(), value);
            }
            Err(problem) => problems.push(format!("{key}: {problem}")),
        }
    }
    if problems.is_empty() {
        Ok(updates)
    } else {
        Err(format!("No setting was changed. {}", problems.join("; ")))
    }
}

fn validate_entry(scope: SettingsScope, key: &str, raw: &Value) -> Result<Option<String>, String> {
    if !scope.is_key_known(key) {
        return Err(format!(
            "unknown {} setting; read the catalog with include_catalog=true",
            scope.label()
        ));
    }
    if is_agent_protected(key) {
        return Err("only the user can change this setting, in CadencR's settings".into());
    }
    let Some(value) = coerce_value(raw) else {
        return Ok(None);
    };
    match scope.store_scope().spec(key) {
        Some(spec) if !spec.is_valid(&value) => Err(format!(
            "invalid value {value:?} ({}); pass null to reset it to its default",
            expected_shape(spec.kind)
        )),
        _ => Ok(Some(value)),
    }
}

/// Settings are stored as strings. Agents naturally send booleans and numbers,
/// and JSON-valued keys (arrays/maps) are stored JSON-encoded — accept each.
fn coerce_value(raw: &Value) -> Option<String> {
    match raw {
        Value::Null => None,
        Value::String(value) => Some(value.clone()),
        Value::Bool(_) | Value::Number(_) | Value::Array(_) | Value::Object(_) => {
            Some(raw.to_string())
        }
    }
}

fn expected_shape(kind: ValueKind) -> String {
    match kind {
        ValueKind::Bool => "expected true or false".into(),
        ValueKind::LspLanguages => {
            "expected a language map with primary server ids or null, and linter id arrays".into()
        }
        ValueKind::StringArray => "expected a JSON array of nonempty strings".into(),
        ValueKind::StringMap => "expected a JSON object of nonempty strings".into(),
        ValueKind::Enum(values) => format!("expected one of {}", values.join(", ")),
        ValueKind::Number => "expected a number".into(),
        ValueKind::IntegerRange { min, max } => format!("expected an integer from {min} to {max}"),
        ValueKind::IdList(values) => format!(
            "expected a comma-separated list of distinct values among {}",
            values.join(", ")
        ),
        ValueKind::TabReplacements => format!(
            "expected a JSON object mapping built-in tabs ({}) to distinct custom tab ids",
            cadencr_plugin_core::tab::REPLACEABLE_TABS.join(", ")
        ),
        ValueKind::MachineId => {
            "expected a machine id (lowercase UUID), or an empty string for none".into()
        }
        ValueKind::VirtualSkillConfig => {
            "expected a JSON object with optional target, thinking, permissionMode, and worktree"
                .into()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn values(value: Value) -> serde_json::Map<String, Value> {
        value.as_object().unwrap().clone()
    }

    #[test]
    fn project_updates_accept_the_worktree_setup_command() {
        let updates = validate_updates(
            SettingsScope::Project,
            &values(json!({
                "setup_worktree": "pnpm install\npnpm dev:configure-worktree",
                "branch_prefix": "feature/",
                "default_worktree_mode": "new"
            })),
        )
        .unwrap();
        assert_eq!(
            updates["setup_worktree"].as_deref(),
            Some("pnpm install\npnpm dev:configure-worktree")
        );
        assert_eq!(updates["default_worktree_mode"].as_deref(), Some("new"));
    }

    #[test]
    fn booleans_numbers_null_and_json_values_are_coerced() {
        let updates = validate_updates(
            SettingsScope::Global,
            &values(json!({
                "editor_auto_save": false,
                "retention_compact_archived_days": 14,
                "theme_current": null,
                "favorite_models": ["claude_code:opus"]
            })),
        )
        .unwrap();
        assert_eq!(updates["editor_auto_save"].as_deref(), Some("false"));
        assert_eq!(
            updates["retention_compact_archived_days"].as_deref(),
            Some("14")
        );
        assert_eq!(updates["theme_current"], None);
        assert_eq!(
            updates["favorite_models"].as_deref(),
            Some(r#"["claude_code:opus"]"#)
        );
    }

    #[test]
    fn one_bad_entry_rejects_the_whole_batch_and_names_every_problem() {
        let error = validate_updates(
            SettingsScope::Global,
            &values(json!({
                "theme_current": "tokyo-night",
                "notification_mode": "loud",
                "made_up_key": "x",
                "retention_compact_archived_days": 999
            })),
        )
        .unwrap_err();
        assert!(error.starts_with("No setting was changed."), "{error}");
        assert!(
            error.contains("notification_mode: invalid value"),
            "{error}"
        );
        assert!(error.contains("native, in_app, notch, off"), "{error}");
        assert!(
            error.contains("made_up_key: unknown global setting"),
            "{error}"
        );
        assert!(error.contains("from 1 to 365"), "{error}");
        assert!(!error.contains("theme_current"), "{error}");
    }

    #[test]
    fn scope_decides_which_keys_exist() {
        let error = validate_updates(
            SettingsScope::Global,
            &values(json!({ "setup_worktree": "pnpm install" })),
        )
        .unwrap_err();
        assert!(error.contains("unknown global setting"), "{error}");
        assert!(validate_updates(
            SettingsScope::Project,
            &values(json!({ "theme_current": "x" }))
        )
        .is_err());
    }

    #[test]
    fn provider_access_mode_defaults_stay_user_only() {
        let error = validate_updates(
            SettingsScope::Global,
            &values(json!({ "provider_access_mode.acme-agent": "fullAccess" })),
        )
        .unwrap_err();
        assert!(error.contains("only the user can change"), "{error}");
    }

    #[test]
    fn virtual_skill_config_preferences_stay_user_only() {
        let error = validate_updates(
            SettingsScope::Global,
            &values(json!({
                "virtual_skill_config.review": r#"{"permissionMode":"bypassPermissions"}"#
            })),
        )
        .unwrap_err();
        assert!(error.contains("only the user can change"), "{error}");
    }

    #[test]
    fn privilege_and_credential_keys_stay_user_only() {
        for key in AGENT_PROTECTED_KEYS {
            assert!(
                Scope::Workspace.is_key_known(key),
                "{key} should be a real global key"
            );
            let error = validate_updates(SettingsScope::Global, &values(json!({ *key: "true" })))
                .unwrap_err();
            assert!(error.contains("only the user"), "{key}: {error}");
        }
    }

    #[test]
    fn retired_keys_are_neither_listed_nor_writable() {
        let listed = catalog(SettingsScope::Global, &Selection::All);
        for key in cadencr_base::settings_allowlist::RETIRED_WORKSPACE_KEYS {
            assert!(listed.keys.iter().all(|entry| entry.key != *key), "{key}");
            let error = validate_updates(SettingsScope::Global, &values(json!({ *key: "true" })))
                .unwrap_err();
            assert!(error.contains("unknown global setting"), "{key}: {error}");
        }
    }

    /// Codex cuts a tool result of about 48,000 bytes, which breaks its JSON,
    /// and the stored values come with the catalog.
    #[test]
    fn the_whole_catalog_leaves_room_for_the_values() {
        for scope in [SettingsScope::Global, SettingsScope::Project] {
            let size = serde_json::to_string(&catalog(scope, &Selection::All))
                .unwrap()
                .len();
            assert!(size < 40_000, "{scope:?} catalog grew to {size} bytes");
        }
    }

    #[test]
    fn empty_values_are_refused() {
        assert!(validate_updates(SettingsScope::Global, &serde_json::Map::new()).is_err());
    }

    #[test]
    fn telemetry_consent_is_never_agent_writable() {
        for key in [
            "telemetry",
            "diagnostics_enabled",
            "usage_enabled",
            "telemetry_diagnostics_enabled",
        ] {
            assert!(validate_updates(SettingsScope::Global, &values(json!({key: true}))).is_err());
        }
    }

    #[test]
    fn catalog_describes_value_shapes_without_user_only_keys() {
        let global = serde_json::to_value(catalog(SettingsScope::Global, &Selection::All)).unwrap();
        let entry = |key: &str| {
            global["keys"]
                .as_array()
                .unwrap()
                .iter()
                .find(|entry| entry["key"] == key)
                .cloned()
        };
        assert_eq!(entry("editor_auto_save").unwrap()["type"], "boolean");
        assert_eq!(entry("editor_auto_save").unwrap()["default"], "false");
        assert_eq!(entry("notification_mode").unwrap()["allowed"][0], "native");
        assert_eq!(
            entry("retention_compact_archived_days").unwrap()["max"],
            365
        );
        assert_eq!(entry("theme_current").unwrap()["type"], "string");
        assert!(entry("sidebar_density").is_some());
        assert!(entry("claude_bypass_permissions_enabled").is_none());
        assert_eq!(
            global["patterns"][0]["pattern"],
            "thinking_effort_model_<provider_id>_<model_id>"
        );

        let project =
            serde_json::to_value(catalog(SettingsScope::Project, &Selection::All)).unwrap();
        assert!(project["keys"]
            .as_array()
            .unwrap()
            .iter()
            .any(|entry| entry["key"] == "setup_worktree"));
        assert!(project.get("patterns").is_none());
    }

    #[test]
    fn a_keyed_read_narrows_the_catalog() {
        let narrowed = serde_json::to_value(catalog(
            SettingsScope::Global,
            &Selection::Keys(&["theme_current".to_string(), "editor_auto_save".to_string()]),
        ))
        .unwrap();
        assert_eq!(narrowed["keys"].as_array().unwrap().len(), 2);
        assert!(narrowed.get("patterns").is_none());
    }

    #[test]
    fn reads_refuse_keys_the_scope_does_not_have() {
        let known = ["setup_worktree".to_string()];
        assert!(Selection::new(SettingsScope::Project, &known, None).is_ok());
        let error = Selection::new(
            SettingsScope::Project,
            &["setup_worktre".into(), "theme_current".into()],
            None,
        )
        .unwrap_err();
        assert!(error.contains("setup_worktre, theme_current"), "{error}");
    }

    /// Without a description, an agent can only guess what a key does from its name.
    #[test]
    fn every_key_an_agent_may_change_is_described() {
        for scope in [SettingsScope::Global, SettingsScope::Project] {
            for key in writable_keys(scope) {
                assert!(
                    settings_docs::find(key).is_some(),
                    "describe {key} in settings_docs/"
                );
            }
        }
    }

    #[test]
    fn the_sidebar_group_says_how_its_keys_act_together() {
        let selection =
            Selection::new(SettingsScope::Global, &[], Some(SettingsGroup::Sidebar)).unwrap();
        assert!(!selection.includes("theme_current"));
        let sidebar = serde_json::to_value(catalog(SettingsScope::Global, &selection)).unwrap();
        let keys = sidebar["keys"].as_array().unwrap();
        assert!(keys.iter().all(|entry| entry["group"] == "sidebar"));
        for key in SIDEBAR_DISPLAY_KEYS {
            assert!(keys.iter().any(|entry| entry["key"] == *key), "{key}");
        }
        let uniform = keys
            .iter()
            .find(|entry| entry["key"] == "sidebar_uniform_rows")
            .unwrap();
        assert_eq!(uniform["label"], "Uniform rows");
        assert_eq!(uniform["type"], "boolean");
        assert!(uniform["interactions"]
            .as_str()
            .unwrap()
            .contains("sidebar_row_preview=last_message"));
        assert!(sidebar["guide"].as_str().unwrap().contains("title line"));
        assert!(sidebar.get("patterns").is_none());

        // A preset is a batch the update tool takes as it is.
        for preset in sidebar["presets"].as_array().unwrap() {
            let batch = preset["values"].as_object().unwrap();
            validate_updates(SettingsScope::Global, batch).unwrap();
        }
    }

    #[test]
    fn a_group_covers_its_dynamic_keys() {
        let agents =
            Selection::new(SettingsScope::Global, &[], Some(SettingsGroup::Agents)).unwrap();
        assert!(agents.includes(&thinking_effort_model_key("codex", "gpt-5")));
        let agents = serde_json::to_value(catalog(SettingsScope::Global, &agents)).unwrap();
        assert_eq!(agents["patterns"].as_array().unwrap().len(), 1);
        assert!(agents.get("presets").is_none());
    }

    #[test]
    fn a_group_of_the_other_scope_names_it() {
        let error =
            Selection::new(SettingsScope::Project, &[], Some(SettingsGroup::Sidebar)).unwrap_err();
        assert!(error.contains("scope \"global\""), "{error}");
        let error =
            Selection::new(SettingsScope::Global, &[], Some(SettingsGroup::Worktrees)).unwrap_err();
        assert!(error.contains("scope \"project\""), "{error}");
        for group in SettingsGroup::ALL {
            assert!(
                [SettingsScope::Global, SettingsScope::Project]
                    .into_iter()
                    .any(|scope| Selection::new(scope, &[], Some(*group)).is_ok()),
                "{group:?} is empty"
            );
        }
        let keys = ["theme_current".to_string()];
        assert!(Selection::new(
            SettingsScope::Global,
            &keys,
            Some(SettingsGroup::Appearance)
        )
        .is_err());
    }
}
