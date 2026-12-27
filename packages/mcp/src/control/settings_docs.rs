//! What each setting an agent may change does, for the catalog of the
//! `*_get_settings` tools: an agent has no other way to know which keys act
//! together. `settings_docs/sidebar.json` repeats the English texts of the
//! sidebar's display options and its presets; a desktop test
//! (`sidebar-settings-docs.test.ts`) holds the two together.

use std::collections::BTreeMap;
use std::sync::LazyLock;

use serde::{Deserialize, Serialize};

use crate::settings_tool::SettingsGroup;
use cadencr_base::settings_allowlist::SIDEBAR_DISPLAY_KEYS;

/// The switch the sidebar had before its display options: presets clear it, or
/// it would keep hiding the logos of a preset that shows them.
const LEGACY_PROVIDER_LOGOS_KEY: &str = "sidebar_provider_logos";

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct SettingDoc {
    /// The option's name in the interface, when it has one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    label: Option<String>,
    description: String,
    /// The values that need more than their name.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    values: BTreeMap<String, String>,
    /// How other settings change what this one does.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    interactions: Option<String>,
}

type SettingDocs = BTreeMap<String, SettingDoc>;

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct SidebarDocs {
    guide: String,
    /// The display options a preset leaves as the user set them.
    preset_keeps: Vec<String>,
    presets: Vec<PresetDoc>,
    keys: SettingDocs,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct PresetDoc {
    id: String,
    label: String,
    description: String,
    /// What the preset changes from the defaults.
    overrides: BTreeMap<String, String>,
}

/// A built-in arrangement of the sidebar, ready to write.
#[derive(Debug, Serialize)]
pub(super) struct SidebarPreset {
    id: &'static str,
    label: &'static str,
    description: &'static str,
    /// Every display option the preset decides; `None` is the default.
    values: BTreeMap<&'static str, Option<&'static str>>,
}

static SIDEBAR: LazyLock<SidebarDocs> = LazyLock::new(|| {
    serde_json::from_str(include_str!("settings_docs/sidebar.json"))
        .expect("settings_docs/sidebar.json is valid")
});

static GENERAL: LazyLock<BTreeMap<SettingsGroup, SettingDocs>> = LazyLock::new(|| {
    serde_json::from_str(include_str!("settings_docs/general.json"))
        .expect("settings_docs/general.json is valid")
});

/// The group and the documentation of one key, `None` when it has none.
pub(super) fn find(key: &str) -> Option<(SettingsGroup, &'static SettingDoc)> {
    if let Some(doc) = SIDEBAR.keys.get(key) {
        return Some((SettingsGroup::Sidebar, doc));
    }
    GENERAL
        .iter()
        .find_map(|(group, docs)| docs.get(key).map(|doc| (*group, doc)))
}

/// How the sidebar's settings make up a row, which no single key can tell.
pub(super) fn sidebar_guide() -> &'static str {
    &SIDEBAR.guide
}

pub(super) fn sidebar_presets() -> Vec<SidebarPreset> {
    SIDEBAR
        .presets
        .iter()
        .map(|preset| {
            let defaults = SIDEBAR_DISPLAY_KEYS
                .iter()
                .copied()
                .filter(|key| !SIDEBAR.preset_keeps.iter().any(|kept| kept == key))
                .chain([LEGACY_PROVIDER_LOGOS_KEY])
                .map(|key| (key, None));
            let overrides = preset
                .overrides
                .iter()
                .map(|(key, value)| (key.as_str(), Some(value.as_str())));
            SidebarPreset {
                id: &preset.id,
                label: &preset.label,
                description: &preset.description,
                values: defaults.chain(overrides).collect(),
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use cadencr_base::settings_store::Scope;

    #[test]
    fn a_key_is_documented_once_and_exists() {
        let documented: Vec<&String> = GENERAL
            .values()
            .chain([&SIDEBAR.keys])
            .flat_map(BTreeMap::keys)
            .collect();
        for key in &documented {
            assert_eq!(
                documented.iter().filter(|other| other == &key).count(),
                1,
                "{key} is documented twice"
            );
            assert!(
                Scope::Workspace.is_key_known(key) || Scope::Project.is_key_known(key),
                "{key} is not a setting"
            );
        }
    }

    #[test]
    fn values_are_described_only_where_the_registry_accepts_them() {
        for (key, doc) in GENERAL.values().chain([&SIDEBAR.keys]).flatten() {
            let spec = Scope::Workspace
                .spec(key)
                .or_else(|| Scope::Project.spec(key));
            for value in doc.values.keys() {
                assert!(
                    spec.is_some_and(|spec| spec.is_valid(value)),
                    "{key} does not take {value}"
                );
            }
        }
    }

    #[test]
    fn presets_hold_every_option_they_decide_with_a_valid_value() {
        let presets = sidebar_presets();
        assert_eq!(presets.len(), 4);
        assert!(presets[0].values.values().all(Option::is_none), "defaults");
        for preset in &presets {
            assert_eq!(
                preset.values.len(),
                SIDEBAR_DISPLAY_KEYS.len() - SIDEBAR.preset_keeps.len() + 1,
                "{} sets an option presets leave alone",
                preset.id
            );
            for (key, value) in &preset.values {
                let spec = Scope::Workspace.spec(key).expect("a display option");
                assert!(value.is_none_or(|value| spec.is_valid(value)), "{key}");
            }
        }
    }
}
