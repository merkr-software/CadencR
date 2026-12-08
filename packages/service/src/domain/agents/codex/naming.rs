//! A lean Codex thread for auto-naming. Naming needs one short answer, not
//! an agent: the thread is ephemeral (no rollout, no thread row), runs at low
//! effort outside Plan mode, and drops what Codex otherwise sends with every
//! request (memories, skills and plugins, apps, MCP servers, AGENTS.md, the
//! permissions, collaboration-mode and environment blocks, agent tools).
//!
//! Every override below is a `config.toml` key of Codex itself. An unknown key
//! is ignored by Codex, so a renamed one only makes naming heavier again; the
//! release checklist re-measures a naming turn (see the `release` skill).

use codex_app_server_sdk_rs::CodexModel;
use serde_json::{json, Map, Value};

use crate::domain::agents::adapter::{RuntimePermissionMode, RuntimeSpawnConfig};

/// The effort a naming turn asks for when its model offers it.
const NAMING_EFFORT: &str = "low";

/// A naming turn never shows its reasoning.
pub(super) const NAMING_SUMMARY: &str = "none";

/// Codex features that add tools, instructions or processes (plugin MCP
/// clients, shell snapshots, user hooks) a naming turn never uses. Thread
/// config, not `--disable`: Codex refuses to start on an unknown `--disable`.
const NAMING_DISABLED_FEATURES: &[&str] = &[
    "apps",
    "browser_use",
    "computer_use",
    "goals",
    "hooks",
    "image_generation",
    "memories",
    "multi_agent",
    "plugins",
    "shell_snapshot",
    "shell_tool",
    "sleep_tool",
    "tool_suggest",
    "unified_exec",
];

/// A naming turn only answers: read-only Q&A (`Ask`: read-only sandbox, no
/// approval to wait for, no Plan Mode prompt) at the lowest effort the model
/// offers, `low` when it has it.
pub(super) fn lean_spawn_config(
    mut config: RuntimeSpawnConfig,
    models: &[CodexModel],
) -> RuntimeSpawnConfig {
    if !config.is_auto_name() {
        return config;
    }
    config.permission_mode = Some(RuntimePermissionMode::Ask);
    // The user's access level is for their sessions; it would widen the sandbox.
    config.access_mode = None;
    let model = config
        .overrides
        .model
        .as_deref()
        .or(config.model.as_deref());
    let effort = naming_effort(models.iter().find(|entry| Some(entry.id.as_str()) == model));
    config.thinking_effort = Some(effort.clone());
    config.overrides.thinking_effort = Some(effort);
    config
}

/// `low`, unless the model lists its efforts without it: then its first one
/// (Codex lists them from the lowest).
fn naming_effort(model: Option<&CodexModel>) -> String {
    let supported = model
        .map(|model| model.supported_efforts.as_slice())
        .unwrap_or_default();
    if supported.is_empty() || supported.iter().any(|effort| effort == NAMING_EFFORT) {
        return NAMING_EFFORT.to_string();
    }
    supported[0].clone()
}

/// The thread `config` of a naming thread: every native MCP server and plugin
/// disabled (their definitions kept, as thread overrides may replace a table)
/// and the instruction blocks and features a one-line answer never needs.
pub(super) fn thread_config(native: &Value) -> Value {
    let mut config = Map::new();
    for key in [
        "include_permissions_instructions",
        "include_apps_instructions",
        "include_collaboration_mode_instructions",
        "include_environment_context",
    ] {
        config.insert(key.to_string(), Value::Bool(false));
    }
    config.insert("project_doc_max_bytes".to_string(), json!(0));
    config.insert("web_search".to_string(), json!("disabled"));
    config.insert(
        "memories".to_string(),
        json!({"use_memories": false, "generate_memories": false}),
    );
    config.insert(
        "features".to_string(),
        Value::Object(
            NAMING_DISABLED_FEATURES
                .iter()
                .map(|feature| (feature.to_string(), Value::Bool(false)))
                .collect(),
        ),
    );
    if let Some(servers) = disabled_entries(native.get("mcp_servers")) {
        config.insert("mcp_servers".to_string(), servers);
    }
    if let Some(plugins) = disabled_entries(native.get("plugins")) {
        config.insert("plugins".to_string(), plugins);
    }
    Value::Object(config)
}

/// Each configured entry with `enabled = false` and its null fields dropped
/// (Codex turns a null into an empty TOML string, invalid for numbers).
fn disabled_entries(native: Option<&Value>) -> Option<Value> {
    let entries = native?.as_object().filter(|entries| !entries.is_empty())?;
    Some(Value::Object(
        entries
            .iter()
            .map(|(name, entry)| {
                let mut entry = match super::launch::without_nulls(entry) {
                    Value::Object(fields) => fields,
                    _ => Map::new(),
                };
                entry.insert("enabled".to_string(), Value::Bool(false));
                (name.clone(), Value::Object(entry))
            })
            .collect(),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::agents::adapter::{
        RuntimeAccessMode, RuntimeConfigOverrides, RuntimePurpose,
    };

    fn model(id: &str, efforts: &[&str]) -> CodexModel {
        CodexModel {
            id: id.to_string(),
            label: id.to_string(),
            description: None,
            supported_efforts: efforts.iter().map(|effort| effort.to_string()).collect(),
            default_effort: None,
            service_tiers: Vec::new(),
            context_window: None,
            is_default: false,
        }
    }

    fn naming() -> RuntimeSpawnConfig {
        RuntimeSpawnConfig {
            purpose: Some(RuntimePurpose::AutoName),
            permission_mode: Some(RuntimePermissionMode::Plan),
            model: Some("gpt-6-luna".to_string()),
            overrides: RuntimeConfigOverrides {
                model: Some("gpt-6-luna".to_string()),
                ..RuntimeConfigOverrides::default()
            },
            ..RuntimeSpawnConfig::default()
        }
    }

    #[test]
    fn naming_is_read_only_q_and_a_at_low_effort() {
        let models = [model("gpt-6-luna", &["low", "medium", "high"])];
        let full_access = RuntimeSpawnConfig {
            access_mode: Some(RuntimeAccessMode::FullAccess),
            ..naming()
        };
        let config = lean_spawn_config(full_access, &models);
        assert_eq!(config.access_mode, None);
        assert!(matches!(
            config.permission_mode,
            Some(RuntimePermissionMode::Ask)
        ));
        assert_eq!(config.thinking_effort.as_deref(), Some("low"));
        assert_eq!(config.overrides.thinking_effort.as_deref(), Some("low"));
        assert_eq!(config.overrides.model.as_deref(), Some("gpt-6-luna"));
    }

    #[test]
    fn a_model_without_low_effort_names_at_its_lowest_one() {
        let models = [model("gpt-6-luna", &["medium", "xhigh"])];
        let config = lean_spawn_config(naming(), &models);
        assert_eq!(config.overrides.thinking_effort.as_deref(), Some("medium"));
        // Unknown to the catalog: `low`, which every listed model offers today.
        let config = lean_spawn_config(naming(), &[]);
        assert_eq!(config.overrides.thinking_effort.as_deref(), Some("low"));
    }

    #[test]
    fn a_session_keeps_its_mode_and_effort() {
        let session = RuntimeSpawnConfig {
            permission_mode: Some(RuntimePermissionMode::Plan),
            thinking_effort: Some("high".to_string()),
            ..RuntimeSpawnConfig::default()
        };
        let config = lean_spawn_config(session, &[model("gpt-6-luna", &["low"])]);
        assert!(matches!(
            config.permission_mode,
            Some(RuntimePermissionMode::Plan)
        ));
        assert_eq!(config.thinking_effort.as_deref(), Some("high"));
    }

    #[test]
    fn naming_thread_disables_native_servers_plugins_and_instruction_blocks() {
        let config = thread_config(&json!({
            "mcp_servers": {"docs": {"url": "https://example.test/mcp", "tool_timeout_sec": null}},
            "plugins": {"computer-use@openai-bundled": {"enabled": true}}
        }));
        assert_eq!(
            config["mcp_servers"]["docs"],
            json!({"url": "https://example.test/mcp", "enabled": false})
        );
        assert_eq!(
            config["plugins"]["computer-use@openai-bundled"]["enabled"],
            json!(false)
        );
        assert_eq!(config["project_doc_max_bytes"], json!(0));
        assert_eq!(config["include_permissions_instructions"], json!(false));
        assert_eq!(config["memories"]["use_memories"], json!(false));
        assert_eq!(config["features"]["multi_agent"], json!(false));
        assert_eq!(config["web_search"], json!("disabled"));
    }

    #[test]
    fn naming_thread_without_native_servers_sends_no_server_table() {
        let config = thread_config(&json!({"mcp_servers": {}}));
        assert!(config.get("mcp_servers").is_none());
        assert!(config.get("plugins").is_none());
    }
}
