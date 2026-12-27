//! Schemas for the settings tools both orchestration servers advertise:
//! `project_*_settings` (current project + global) and `workspace_*_settings`
//! (any project by id + global).

use serde_json::{json, Value};

use crate::settings_tool::{SettingsGroup, SettingsTool};

const PROJECT_GET: &str = "Read CadencR settings: this project's (scope \"project\", default: worktree setup and destroy commands, branch prefix, worktree mode, color, editor tooling) or the global ones (scope \"global\": theme, editor, git, notifications, sidebar, browser, agent defaults). Returns the stored values (an absent key uses its default) and the settings file path.";

const PROJECT_UPDATE: &str = "Change CadencR settings of this project (scope \"project\") or of every project (scope \"global\") as the settings UI does; open windows update live. One unknown key or invalid value rejects the whole call. setup_worktree holds the shell commands (one per line) run in each new worktree; destroy_worktree holds the ones run inside a worktree just before CadencR removes it. Permission bypass modes, agent CLI paths, credential routing (codex_profiles, forge_hosts), and remote access stay user-only. Read the current values first, with the group's catalog (include_catalog, group): some keys only act together, above all the sidebar's. Tell the user what you changed.";

const WORKSPACE_GET: &str = "Read CadencR's global settings (scope \"global\", default: theme, notifications, sidebar, agent defaults) or a registered project's (scope \"project\" with project_id: worktree setup and destroy commands, branch prefix, editor tooling). Returns the stored values (an absent key uses its default) and the settings file path.";

const WORKSPACE_UPDATE: &str = "Change CadencR's global settings (scope \"global\") or a registered project's (scope \"project\" with project_id) as the settings UI does; open windows update live. One unknown key or invalid value rejects the whole call. setup_worktree holds the shell commands (one per line) run in each new worktree of that project; destroy_worktree holds the ones run inside a worktree just before CadencR removes it. Permission bypass modes, agent CLI paths, credential routing (codex_profiles, forge_hosts), and remote access stay user-only. Read the current values first, with the group's catalog (include_catalog, group): some keys only act together, above all the sidebar's. Tell the user what you changed.";

pub(super) fn get_description(tool: SettingsTool) -> &'static str {
    match tool {
        SettingsTool::Project => PROJECT_GET,
        SettingsTool::Workspace => WORKSPACE_GET,
    }
}

pub(super) fn update_description(tool: SettingsTool) -> &'static str {
    match tool {
        SettingsTool::Project => PROJECT_UPDATE,
        SettingsTool::Workspace => WORKSPACE_UPDATE,
    }
}

pub(super) fn get_schema(tool: SettingsTool) -> Value {
    with_project_id(
        tool,
        json!({
            "type": "object",
            "properties": {
                "scope": scope_property(Some(tool.default_read_scope())),
                "keys": {
                    "type": "array",
                    "items": { "type": "string" },
                    "description": "Only these keys (null when unset), in values and catalog. Omit for every stored value."
                },
                "group": {
                    "type": "string",
                    "enum": SettingsGroup::ALL,
                    "description": "Only this group, instead of keys. worktrees: scope \"project\"; appearance, editor: both; others: \"global\"."
                },
                "include_catalog": {
                    "type": "boolean",
                    "default": false,
                    "description": "Also list the keys you can change in this scope: what each does, alone and with others, allowed values or range, default. Long without group or keys. Group sidebar adds a row guide and presets."
                }
            }
        }),
    )
}

pub(super) fn update_schema(tool: SettingsTool) -> Value {
    with_project_id(
        tool,
        json!({
            "type": "object",
            "properties": {
                "scope": scope_property(None),
                "values": {
                    "type": "object",
                    "minProperties": 1,
                    "additionalProperties": true,
                    "description": "{key: value} to change. Stored as strings (arrays/objects JSON-encoded); null restores the default."
                }
            },
            "required": ["scope", "values"]
        }),
    )
}

fn with_project_id(tool: SettingsTool, mut schema: Value) -> Value {
    if tool.allows_cross_project() {
        schema["properties"]["project_id"] = json!({
            "type": "number",
            "description": "Project id from workspace_list_projects."
        });
    }
    schema
}

fn scope_property(default: Option<&str>) -> Value {
    let mut scope = json!({
        "type": "string",
        "enum": ["project", "global"],
        "description": "Settings scope."
    });
    if let Some(default) = default {
        scope["default"] = json!(default);
    }
    scope
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_default_to_each_servers_natural_scope() {
        assert_eq!(
            get_schema(SettingsTool::Project)["properties"]["scope"]["default"],
            "project"
        );
        assert_eq!(
            get_schema(SettingsTool::Workspace)["properties"]["scope"]["default"],
            "global"
        );
    }

    #[test]
    fn only_workspace_tools_take_a_project_id() {
        for schema in [
            get_schema(SettingsTool::Project),
            update_schema(SettingsTool::Project),
        ] {
            assert!(schema["properties"].get("project_id").is_none());
        }
        for schema in [
            get_schema(SettingsTool::Workspace),
            update_schema(SettingsTool::Workspace),
        ] {
            assert_eq!(schema["properties"]["project_id"]["type"], "number");
        }
    }

    #[test]
    fn updates_require_an_explicit_scope_and_values() {
        for tool in [SettingsTool::Project, SettingsTool::Workspace] {
            let schema = update_schema(tool);
            assert_eq!(schema["required"], json!(["scope", "values"]));
            assert!(schema["properties"]["scope"].get("default").is_none());
            assert_eq!(schema["properties"]["values"]["type"], "object");
            assert!(update_description(tool).contains("setup_worktree"));
            assert!(update_description(tool).contains("user-only"));
            assert!(update_description(tool).contains("include_catalog"));
        }
    }

    #[test]
    fn reads_name_the_groups() {
        for tool in [SettingsTool::Project, SettingsTool::Workspace] {
            let groups = &get_schema(tool)["properties"]["group"]["enum"];
            assert_eq!(groups[0], "sidebar");
            assert_eq!(groups.as_array().unwrap().len(), SettingsGroup::ALL.len());
        }
    }
}
