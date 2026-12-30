mod session;

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use serde_json::{json, Value};

use crate::access::{AccessMode, ACCESS_CONFIG_ID};
use crate::cli;
use crate::events::request_id as request_id_key;

pub use self::session::catalog_mode;
use self::session::{
    advertise_prompt_steering, decorate_agent_info, decorate_options, SessionConfigState,
};

const INVALID_PARAMS: i64 = -32602;

/// Outcome of inspecting a host-to-agent JSON-RPC message for config handling.
pub enum HostConfigAction {
    /// Forward the (possibly rewritten) message to `agy`.
    Forward,
    /// Answer the host locally without forwarding to `agy`.
    Reply(Value),
    /// Drop a synthetic notification that `agy` does not understand.
    Drop,
}

/// Snapshot of session fields needed when evaluating a permission request.
pub struct SessionGuardrailInfo<'a> {
    pub access: AccessMode,
    pub mode: Option<&'a str>,
    pub cwd: Option<&'a Path>,
    pub canonical_cwd: Option<&'a Path>,
}

enum PendingSessionOp {
    OpenSession {
        requested_session_id: Option<String>,
        cwd: Option<PathBuf>,
    },
    SetOption {
        session_id: String,
        config_id: String,
        value: Value,
    },
    SetMode {
        session_id: String,
        mode_id: String,
    },
    CloseSession {
        session_id: String,
    },
}

#[derive(Default)]
pub struct ConfigMapper {
    system_prompt_append: bool,
    sessions: HashMap<String, SessionConfigState>,
    pending: HashMap<String, PendingSessionOp>,
}

impl ConfigMapper {
    pub fn guardrail_info(&self, session_id: Option<&str>) -> SessionGuardrailInfo<'_> {
        match session_id.and_then(|id| self.sessions.get(id)) {
            Some(session) => SessionGuardrailInfo {
                access: session.access,
                mode: session.mode.as_deref(),
                cwd: session.cwd.as_deref(),
                canonical_cwd: session.canonical_cwd.as_deref(),
            },
            None => SessionGuardrailInfo {
                access: AccessMode::Default,
                mode: None,
                cwd: None,
                canonical_cwd: None,
            },
        }
    }

    pub fn map_agent(&mut self, message: &mut Value) {
        match message.get("method").and_then(Value::as_str) {
            Some("session/update") => self.map_session_update(message),
            None => self.map_response(message),
            Some(_) => {}
        }
    }

    pub fn handle_host(&mut self, message: &mut Value) -> HostConfigAction {
        self.map_system_prompt(message);
        let Some(method) = message.get("method").and_then(Value::as_str) else {
            return HostConfigAction::Forward;
        };
        if method == "session/set_config_option"
            && message.pointer("/params/configId").and_then(Value::as_str) == Some(ACCESS_CONFIG_ID)
        {
            return self.handle_access_change(message);
        }
        if matches!(
            method,
            "session/new"
                | "session/resume"
                | "session/load"
                | "session/set_config_option"
                | "session/set_mode"
                | "session/close"
        ) {
            if let Some(id_key) = request_id_key(message.get("id")) {
                self.record_pending_op(method, id_key, message);
            }
        }
        HostConfigAction::Forward
    }

    fn record_pending_op(&mut self, method: &str, id_key: String, message: &Value) {
        let param_str = |ptr| message.pointer(ptr).and_then(Value::as_str);
        match method {
            "session/new" | "session/resume" | "session/load" => {
                let op = PendingSessionOp::OpenSession {
                    requested_session_id: param_str("/params/sessionId").map(str::to_owned),
                    cwd: param_str("/params/cwd")
                        .filter(|dir| !dir.is_empty())
                        .map(PathBuf::from),
                };
                self.pending.insert(id_key, op);
            }
            "session/set_config_option" => {
                if let (Some(session_id), Some(config_id), Some(value)) = (
                    param_str("/params/sessionId"),
                    param_str("/params/configId"),
                    message.pointer("/params/value").cloned(),
                ) {
                    self.pending.insert(
                        id_key,
                        PendingSessionOp::SetOption {
                            session_id: session_id.to_owned(),
                            config_id: config_id.to_owned(),
                            value,
                        },
                    );
                }
            }
            "session/set_mode" => {
                if let (Some(session_id), Some(mode_id)) =
                    (param_str("/params/sessionId"), param_str("/params/modeId"))
                {
                    self.pending.insert(
                        id_key,
                        PendingSessionOp::SetMode {
                            session_id: session_id.to_owned(),
                            mode_id: mode_id.to_owned(),
                        },
                    );
                }
            }
            "session/close" => {
                if let Some(session_id) = param_str("/params/sessionId") {
                    self.pending.insert(
                        id_key,
                        PendingSessionOp::CloseSession {
                            session_id: session_id.to_owned(),
                        },
                    );
                }
            }
            _ => {}
        }
    }

    fn handle_access_change(&mut self, message: &Value) -> HostConfigAction {
        let Some(id) = message
            .get("id")
            .filter(|id| id.is_string() || id.is_number())
            .cloned()
        else {
            return HostConfigAction::Drop;
        };
        let Some(session_id) = message
            .pointer("/params/sessionId")
            .and_then(Value::as_str)
            .filter(|id| !id.is_empty())
        else {
            return HostConfigAction::Reply(invalid_params_reply(id, "`sessionId` is required"));
        };
        let Some(raw_value) = message.pointer("/params/value").and_then(Value::as_str) else {
            return HostConfigAction::Reply(invalid_params_reply(
                id,
                "the `access` value must be a string",
            ));
        };
        let Some(target) = AccessMode::from_value(raw_value) else {
            return HostConfigAction::Reply(invalid_params_reply(
                id,
                &format!("unknown `access` value `{raw_value}`"),
            ));
        };
        let Some(session) = self.sessions.get_mut(session_id) else {
            return HostConfigAction::Reply(invalid_params_reply(
                id,
                &format!("unknown session `{session_id}`"),
            ));
        };
        session.access = target;
        HostConfigAction::Reply(json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": { "configOptions": session.host_options() }
        }))
    }

    fn map_session_update(&mut self, message: &mut Value) {
        let is_config_update = match message
            .pointer("/params/update/sessionUpdate")
            .and_then(Value::as_str)
        {
            Some("config_option_update") => true,
            Some("current_mode_update") => false,
            _ => return,
        };
        let session_id = message
            .pointer("/params/sessionId")
            .and_then(Value::as_str)
            .map(str::to_owned);
        let Some(update) = message.pointer_mut("/params/update") else {
            return;
        };
        if is_config_update {
            match session_id {
                Some(session_id) => {
                    let entry = self.sessions.entry(session_id).or_default();
                    if !entry.observe_and_rewrite_options(update) {
                        if let (Some(id), Some(value)) = (
                            update
                                .pointer("/configOption/id")
                                .or_else(|| update.pointer("/configOption/name"))
                                .and_then(Value::as_str),
                            update.pointer("/configOption/value").cloned(),
                        ) {
                            entry.set_option_value(id, value);
                        }
                    }
                }
                None => decorate_options(update),
            }
        } else if let (Some(session_id), Some(mode_id)) = (
            session_id,
            update.get("currentModeId").and_then(Value::as_str),
        ) {
            self.sessions
                .entry(session_id)
                .or_default()
                .set_mode(mode_id);
        }
    }

    fn map_response(&mut self, message: &mut Value) {
        let pending = if self.pending.is_empty() {
            None
        } else {
            request_id_key(message.get("id")).and_then(|key| self.pending.remove(&key))
        };
        if let Some(result) = message.get_mut("result") {
            if let Some(capabilities) = result.get("agentCapabilities") {
                self.system_prompt_append = capabilities
                    .pointer("/_meta/antigravity/systemPrompt/append")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                advertise_prompt_steering(result);
                decorate_agent_info(result);
            }
            self.apply_pending_result(pending, result);
        }
        if message.pointer("/error/code").and_then(Value::as_i64) == Some(-32000)
            && message.pointer("/error/message").and_then(Value::as_str)
                == Some("Authentication required")
        {
            message["error"]["message"] =
                json!(format!("Authentication required. {}", cli::SIGN_IN));
        }
    }

    fn apply_pending_result(&mut self, pending: Option<PendingSessionOp>, result: &mut Value) {
        match pending {
            Some(PendingSessionOp::OpenSession {
                requested_session_id,
                cwd,
            }) => {
                let session_id = result
                    .get("sessionId")
                    .and_then(Value::as_str)
                    .map(str::to_owned)
                    .or(requested_session_id);
                let Some(session_id) = session_id else {
                    decorate_options(result);
                    return;
                };
                let entry = self.sessions.entry(session_id).or_default();
                if let Some(cwd) = cwd {
                    entry.set_cwd(cwd);
                }
                entry.observe_session_snapshot(result);
            }
            Some(PendingSessionOp::SetOption {
                session_id,
                config_id,
                value,
            }) => {
                let entry = self.sessions.entry(session_id).or_default();
                if !entry.observe_and_rewrite_options(result) {
                    entry.set_option_value(&config_id, value);
                }
            }
            Some(PendingSessionOp::SetMode {
                session_id,
                mode_id,
            }) => {
                let entry = self.sessions.entry(session_id).or_default();
                entry.set_mode(&mode_id);
                entry.observe_and_rewrite_options(result);
            }
            Some(PendingSessionOp::CloseSession { session_id }) => {
                self.sessions.remove(&session_id);
            }
            None => decorate_options(result),
        }
    }

    fn map_system_prompt(&self, message: &mut Value) {
        if !self.system_prompt_append || message["method"] != "session/new" {
            return;
        }
        let Some(prompt) = message
            .pointer("/params/_meta/com.cadencr/systemPrompt")
            .and_then(Value::as_str)
            .filter(|prompt| !prompt.is_empty())
        else {
            return;
        };
        let prompt = json!(prompt);
        let Some(meta) = message
            .pointer_mut("/params/_meta")
            .and_then(Value::as_object_mut)
        else {
            return;
        };
        if let Some(antigravity) = meta
            .entry("antigravity")
            .or_insert_with(|| json!({}))
            .as_object_mut()
        {
            if let Some(system_prompt) = antigravity
                .entry("systemPrompt")
                .or_insert_with(|| json!({}))
                .as_object_mut()
            {
                system_prompt.entry("append").or_insert(prompt);
            }
        }
    }
}

fn invalid_params_reply(id: Value, message: &str) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": { "code": INVALID_PARAMS, "message": message }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn steering_is_negotiated_from_the_native_cli_and_acp_versions() {
        for (cli, acp, expected) in [
            ("1.5.14", 1, true),
            ("1.5.0", 1, true),
            ("1.5.0-beta.1", 1, false),
            ("1.4.99", 1, false),
            ("2.0.0", 1, false),
            ("unknown", 1, false),
            ("1.5.14", 2, false),
        ] {
            let mut response = json!({"result":{"protocolVersion":acp,"agentInfo":{"version":cli},
                "agentCapabilities":{"_meta":{"antigravity":{"feature":true}}}}});
            ConfigMapper::default().map_agent(&mut response);
            assert_eq!(
                response
                    .pointer("/result/agentCapabilities/_meta/cadencr/promptSteering")
                    .is_some(),
                expected
            );
            assert_eq!(
                response["result"]["agentCapabilities"]["_meta"]["antigravity"]["feature"],
                true
            );
        }
    }

    #[test]
    fn synthetic_access_option_tracks_session_state_and_survives_native_updates() {
        let mut mapper = ConfigMapper::default();
        let mut open = json!({
            "jsonrpc": "2.0", "id": 1, "method": "session/new",
            "params": { "cwd": "/tmp/demo" }
        });
        assert!(matches!(
            mapper.handle_host(&mut open),
            HostConfigAction::Forward
        ));
        // An advisory cancel that races the response must not drop session tracking.
        let mut cancel = json!({
            "jsonrpc": "2.0", "method": "$/cancel_request", "params": { "requestId": 1 }
        });
        assert!(matches!(
            mapper.handle_host(&mut cancel),
            HostConfigAction::Forward
        ));

        let mut open_resp = json!({
            "jsonrpc": "2.0", "id": 1,
            "result": {
                "sessionId": "s1",
                "configOptions": [
                    {"id": "model", "name": "Model", "type": "select", "currentValue": "m1", "options": []},
                    catalog_mode()
                ]
            }
        });
        mapper.map_agent(&mut open_resp);
        let options = open_resp["result"]["configOptions"].as_array().unwrap();
        assert_eq!(options.len(), 3);
        assert_eq!(options[2]["id"], "access");
        assert_eq!(options[2]["currentValue"], "default");
        let info = mapper.guardrail_info(Some("s1"));
        assert_eq!(info.access, AccessMode::Default);
        assert_eq!(info.mode, Some("default"));
        assert_eq!(info.cwd, Some(Path::new("/tmp/demo")));

        let mut set_access = json!({
            "jsonrpc": "2.0", "id": 2, "method": "session/set_config_option",
            "params": { "sessionId": "s1", "configId": "access", "value": "auto_review" }
        });
        let HostConfigAction::Reply(reply) = mapper.handle_host(&mut set_access) else {
            panic!("expected synthetic access reply");
        };
        assert_eq!(reply["id"], 2);
        assert_eq!(reply["result"]["configOptions"][0]["id"], "model");
        assert_eq!(
            reply["result"]["configOptions"][2]["currentValue"],
            "auto_review"
        );
        assert_eq!(
            mapper.guardrail_info(Some("s1")).access,
            AccessMode::AutoReview
        );

        // Native config update and current_mode_update preserve access and update mode.
        let mut native_update = json!({
            "jsonrpc": "2.0", "method": "session/update",
            "params": {
                "sessionId": "s1",
                "update": {
                    "sessionUpdate": "config_option_update",
                    "configOptions": [{
                        "id": "mode", "name": "Mode", "type": "select", "currentValue": "plan",
                        "options": [{"value": "plan", "name": "Plan"}]
                    }]
                }
            }
        });
        mapper.map_agent(&mut native_update);
        let updated = native_update["params"]["update"]["configOptions"]
            .as_array()
            .unwrap();
        assert_eq!(updated.len(), 2);
        assert_eq!(updated[1]["id"], "access");
        assert_eq!(updated[1]["currentValue"], "auto_review");
        assert_eq!(mapper.guardrail_info(Some("s1")).mode, Some("plan"));

        let mut mode_update = json!({
            "jsonrpc": "2.0", "method": "session/update",
            "params": {
                "sessionId": "s1",
                "update": { "sessionUpdate": "current_mode_update", "currentModeId": "auto" }
            }
        });
        mapper.map_agent(&mut mode_update);
        assert_eq!(mapper.guardrail_info(Some("s1")).mode, Some("auto"));

        // Resume without configOptions still advertises access and updates mode from modes.
        let mut resume = json!({
            "jsonrpc": "2.0", "id": 4, "method": "session/resume",
            "params": { "sessionId": "s1", "cwd": "/tmp/demo" }
        });
        assert!(matches!(
            mapper.handle_host(&mut resume),
            HostConfigAction::Forward
        ));
        let mut resume_resp = json!({
            "jsonrpc": "2.0", "id": 4,
            "result": { "modes": { "currentModeId": "default" } }
        });
        mapper.map_agent(&mut resume_resp);
        assert_eq!(mapper.guardrail_info(Some("s1")).mode, Some("default"));
        assert!(resume_resp["result"]["configOptions"]
            .as_array()
            .unwrap()
            .iter()
            .any(|opt| opt["id"] == "access" && opt["currentValue"] == "auto_review"));

        // Resume with a fresh configOptions array lacking `mode` must use the
        // fresh `modes.currentModeId` (and clear stale cached mode if absent).
        let mut resume_without_mode = json!({
            "jsonrpc": "2.0", "id": 41, "method": "session/resume",
            "params": { "sessionId": "s1", "cwd": "/tmp/demo" }
        });
        assert!(matches!(
            mapper.handle_host(&mut resume_without_mode),
            HostConfigAction::Forward
        ));
        let mut resume_plan_resp = json!({
            "jsonrpc": "2.0", "id": 41,
            "result": {
                "configOptions": [
                    {"id": "model", "name": "Model", "type": "select", "currentValue": "m1", "options": []}
                ],
                "modes": { "currentModeId": "plan" }
            }
        });
        mapper.map_agent(&mut resume_plan_resp);
        assert_eq!(mapper.guardrail_info(Some("s1")).mode, Some("plan"));

        let mut resume_empty_mode = json!({
            "jsonrpc": "2.0", "id": 42, "method": "session/resume",
            "params": { "sessionId": "s1", "cwd": "/tmp/demo" }
        });
        assert!(matches!(
            mapper.handle_host(&mut resume_empty_mode),
            HostConfigAction::Forward
        ));
        let mut resume_empty_resp = json!({
            "jsonrpc": "2.0", "id": 42,
            "result": {
                "configOptions": [
                    {"id": "model", "name": "Model", "type": "select", "currentValue": "m1", "options": []}
                ]
            }
        });
        mapper.map_agent(&mut resume_empty_resp);
        assert_eq!(mapper.guardrail_info(Some("s1")).mode, None);

        // Resume omitting both configOptions and modes clears both cached mode
        // and any stale cached `mode` option before returning configOptions.
        let mut set_mode = json!({
            "jsonrpc": "2.0", "id": 43, "method": "session/resume",
            "params": { "sessionId": "s1", "cwd": "/tmp/demo" }
        });
        assert!(matches!(
            mapper.handle_host(&mut set_mode),
            HostConfigAction::Forward
        ));
        let mut with_mode_resp = json!({
            "jsonrpc": "2.0", "id": 43,
            "result": { "configOptions": [catalog_mode()] }
        });
        mapper.map_agent(&mut with_mode_resp);
        assert_eq!(mapper.guardrail_info(Some("s1")).mode, Some("default"));

        let mut bare_resume = json!({
            "jsonrpc": "2.0", "id": 44, "method": "session/resume",
            "params": { "sessionId": "s1", "cwd": "/tmp/demo" }
        });
        assert!(matches!(
            mapper.handle_host(&mut bare_resume),
            HostConfigAction::Forward
        ));
        let mut bare_resume_resp = json!({ "jsonrpc": "2.0", "id": 44, "result": {} });
        mapper.map_agent(&mut bare_resume_resp);
        assert_eq!(mapper.guardrail_info(Some("s1")).mode, None);
        assert!(bare_resume_resp["result"]["configOptions"]
            .as_array()
            .unwrap()
            .iter()
            .all(|opt| opt["id"] != "mode"));

        // Close cleans up session state.
        let mut close = json!({
            "jsonrpc": "2.0", "id": 5, "method": "session/close",
            "params": { "sessionId": "s1" }
        });
        assert!(matches!(
            mapper.handle_host(&mut close),
            HostConfigAction::Forward
        ));
        let mut close_resp = json!({"jsonrpc": "2.0", "id": 5, "result": {}});
        mapper.map_agent(&mut close_resp);

        let mut after_close = json!({
            "jsonrpc": "2.0", "id": 6, "method": "session/set_config_option",
            "params": { "sessionId": "s1", "configId": "access", "value": "default" }
        });
        let HostConfigAction::Reply(err_reply) = mapper.handle_host(&mut after_close) else {
            panic!("expected unknown session error");
        };
        assert_eq!(err_reply["error"]["code"], -32602);
    }
}
