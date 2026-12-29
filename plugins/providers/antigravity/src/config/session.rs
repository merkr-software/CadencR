//! Per-session configuration tracking and native Antigravity metadata decoration.

use std::path::PathBuf;

use cadencr_provider_sdk::meta::{
    merge_meta, permission_mode_meta_with_accent, ModeAccent, PermissionMode,
};
use serde_json::{json, Value};

use crate::access::{AccessMode, ACCESS_CONFIG_ID};
use crate::native_compat::VERIFIED_CLI_VERSION;

const AUTO_MCP_HINT: &str = "Antigravity may still ask you to approve MCP tools.";

pub fn catalog_mode() -> Value {
    let mut option = json!({
        "id": "mode", "name": "Mode", "category": "mode", "type": "select",
        "currentValue": "default",
        "options": [
            {"value":"default","name":"Default","description":"Ask before edits and commands, per your permission settings."},
            {"value":"accept-edits","name":"Accept edits","description":"Approve file edits in the workspace without asking."},
            {"value":"auto","name":"Auto","description":"Approve workspace edits and safe commands automatically. Requires a personal account and terminal sandbox support."},
            {"value":"plan","name":"Plan","description":"Plan carefully before executing a task."}
        ],
    });
    decorate_mode(&mut option);
    option
}

pub(super) fn decorate_mode(option: &mut Value) {
    if option.get("id").and_then(Value::as_str) != Some("mode") {
        return;
    }
    let Some(choices) = option.get_mut("options").and_then(Value::as_array_mut) else {
        return;
    };
    for choice in choices.iter_mut().filter_map(Value::as_object_mut) {
        let (permission_mode, accent) = match choice.get("value").and_then(Value::as_str) {
            Some("default") => (PermissionMode::Default, ModeAccent::Blue),
            Some("accept-edits") => (PermissionMode::AcceptEdits, ModeAccent::Green),
            Some("auto") => {
                let detail = choice
                    .get("description")
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                if !detail.contains(AUTO_MCP_HINT) {
                    let detail = match detail.trim_end() {
                        "" => AUTO_MCP_HINT.to_owned(),
                        native => format!("{native} {AUTO_MCP_HINT}"),
                    };
                    choice.insert("description".into(), Value::String(detail));
                }
                (PermissionMode::Auto, ModeAccent::Yellow)
            }
            Some("plan") => (PermissionMode::Plan, ModeAccent::Violet),
            _ => continue,
        };
        merge_meta(
            choice,
            permission_mode_meta_with_accent(permission_mode, accent),
        );
    }
}

pub(super) fn decorate_options(payload: &mut Value) {
    if let Some(options) = payload
        .get_mut("configOptions")
        .and_then(Value::as_array_mut)
    {
        for option in options {
            decorate_mode(option);
        }
    }
}

pub(super) fn advertise_prompt_steering(result: &mut Value) {
    // agy introduced concurrent steering prompts in its ACP v1 server in 1.5.0.
    let version = result.pointer("/agentInfo/version").and_then(Value::as_str);
    if result["protocolVersion"] == 1
        && version.is_some_and(crate::native_compat::supports_prompt_steering)
    {
        if let Some(capabilities) = result["agentCapabilities"].as_object_mut() {
            merge_meta(
                capabilities,
                cadencr_provider_sdk::meta::prompt_steering_meta(),
            );
        }
    }
}

pub(super) fn decorate_agent_info(result: &mut Value) {
    let Some(info) = result.get_mut("agentInfo").and_then(Value::as_object_mut) else {
        return;
    };
    // Managed conformance compares the implementation version to the
    // connector's package metadata. Keep the native version for diagnostics.
    if let Some(version) = info.insert("version".to_string(), json!(env!("CARGO_PKG_VERSION"))) {
        if version
            .as_str()
            .is_some_and(|native| native != VERIFIED_CLI_VERSION)
        {
            eprintln!("Antigravity reported an unverified CLI version. The initial slash menu and child journal reader were verified with agy {VERIFIED_CLI_VERSION}. Check `agy --version` when diagnosing missing commands or child activity.");
        }
        let meta = [("antigravity".to_string(), json!({"cliVersion": version}))];
        merge_meta(info, meta.into_iter().collect());
    }
}

#[derive(Default)]
pub(super) struct SessionConfigState {
    pub(super) access: AccessMode,
    pub(super) cwd: Option<PathBuf>,
    pub(super) canonical_cwd: Option<PathBuf>,
    pub(super) mode: Option<String>,
    native_options: Vec<Value>,
}

impl SessionConfigState {
    pub(super) fn set_cwd(&mut self, cwd: PathBuf) {
        let normalized = crate::guardrails::lexical_normalize(&cwd);
        self.canonical_cwd = crate::guardrails::resolve_physical_path(&normalized);
        self.cwd = Some(normalized);
    }

    /// Observe native `configOptions` when present as an array and rewrite it
    /// to include the synthetic `access` option.
    pub(super) fn observe_and_rewrite_options(&mut self, payload: &mut Value) -> bool {
        let Some(options) = payload
            .get_mut("configOptions")
            .and_then(Value::as_array_mut)
        else {
            return false;
        };
        if let Some(mode) = self.replace_native_options(options) {
            self.mode = Some(mode);
        }
        *options = self.host_options();
        true
    }

    /// Apply a fresh `session/new`, `session/resume`, or `session/load` result
    /// snapshot, deriving the effective mode from the fresh payload alone and
    /// ensuring `configOptions` includes the synthetic `access` option.
    pub(super) fn observe_session_snapshot(&mut self, result: &mut Value) {
        let legacy_mode = result
            .pointer("/modes/currentModeId")
            .and_then(Value::as_str)
            .map(str::to_owned);
        if let Some(options) = result
            .get_mut("configOptions")
            .and_then(Value::as_array_mut)
        {
            let option_mode = self.replace_native_options(options);
            self.mode = option_mode.or(legacy_mode);
            *options = self.host_options();
            return;
        }
        match legacy_mode {
            Some(mode_id) => self.set_mode(&mode_id),
            None => {
                self.mode = None;
                self.native_options
                    .retain(|opt| opt.get("id").and_then(Value::as_str) != Some("mode"));
            }
        }
        if let Some(obj) = result.as_object_mut() {
            obj.insert(
                "configOptions".to_owned(),
                Value::Array(self.host_options()),
            );
        }
    }

    fn replace_native_options(&mut self, options: &mut Vec<Value>) -> Option<String> {
        let mut native = Vec::with_capacity(options.len());
        let mut observed_mode = None;
        for mut option in std::mem::take(options) {
            if option.get("id").and_then(Value::as_str) == Some(ACCESS_CONFIG_ID) {
                continue;
            }
            decorate_mode(&mut option);
            if option.get("id").and_then(Value::as_str) == Some("mode") {
                if let Some(current) = option.get("currentValue").and_then(Value::as_str) {
                    observed_mode = Some(current.to_owned());
                }
            }
            native.push(option);
        }
        self.native_options = native;
        observed_mode
    }

    pub(super) fn set_option_value(&mut self, config_id: &str, value: Value) {
        if config_id == "mode" {
            if let Some(mode) = value.as_str() {
                self.mode = Some(mode.to_owned());
            }
        }
        if let Some(option) = self
            .native_options
            .iter_mut()
            .find(|opt| opt.get("id").and_then(Value::as_str) == Some(config_id))
        {
            option["currentValue"] = value;
        }
    }

    pub(super) fn set_mode(&mut self, mode_id: &str) {
        self.set_option_value("mode", Value::String(mode_id.to_owned()));
    }

    pub(super) fn host_options(&self) -> Vec<Value> {
        let mut options = Vec::with_capacity(self.native_options.len() + 1);
        options.extend(self.native_options.iter().cloned());
        options.push(self.access.config_option());
        options
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn auto_preserves_native_mcp_guidance_and_adds_its_approval_hint_once() {
        let mut modes = json!({"id":"mode","options":[
            {"value":"auto","description":"Discover configured MCP servers."}
        ]});
        decorate_mode(&mut modes);
        decorate_mode(&mut modes);
        assert_eq!(
            modes["options"][0]["description"],
            format!("Discover configured MCP servers. {AUTO_MCP_HINT}")
        );
    }
}
