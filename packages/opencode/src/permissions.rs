use serde_json::Value;

use cadencr_acp::runtime::permission_events::parse_permission_options;
use cadencr_agent_api::adapter::extract_permission_preview;
use cadencr_agent_api::adapter::{RuntimePermissionDecision, RuntimePermissionOption};

use cadencr_agent_api::adapter::RuntimePermissionRequest;

pub fn permission_options() -> Vec<RuntimePermissionOption> {
    vec![
        RuntimePermissionOption {
            decision: RuntimePermissionDecision::AllowOnce,
            option_id: None,
            label: "Allow once".to_string(),
            description: "Approve this request only".to_string(),
            collect_feedback: false,
        },
        RuntimePermissionOption {
            decision: RuntimePermissionDecision::AllowForSession,
            option_id: Some("allow_for_session".to_string()),
            label: "Allow for this session".to_string(),
            description: "Let OpenCode allow similar requests during this session".to_string(),
            collect_feedback: false,
        },
        RuntimePermissionOption {
            decision: RuntimePermissionDecision::Deny,
            option_id: None,
            label: "Deny".to_string(),
            description: "Reject this request".to_string(),
            collect_feedback: false,
        },
    ]
}

pub fn parse_permission_request(raw: &Value) -> Option<RuntimePermissionRequest> {
    if raw.get("type").and_then(Value::as_str) != Some("acp_permission_request") {
        return None;
    }
    let tool_input = raw
        .get("tool_input")
        .cloned()
        .unwrap_or_else(|| serde_json::json!({}));
    let preview = extract_permission_preview(&tool_input);

    Some(RuntimePermissionRequest {
        request_id: raw.get("request_id").and_then(Value::as_str)?.to_string(),
        // The tool invocation (call_...) is distinct from the permission (per_...).
        tool_use_id: raw
            .get("call_id")
            .and_then(Value::as_str)
            .map(ToOwned::to_owned),
        tool_name: raw.get("tool_name").and_then(Value::as_str)?.to_string(),
        tool_input,
        description: raw
            .get("description")
            .and_then(Value::as_str)
            .map(ToOwned::to_owned),
        preview,
        pattern: None,
        options: parse_permission_options(raw.get("options")).unwrap_or_else(permission_options),
    })
}

#[cfg(test)]
mod tests {
    use super::{parse_permission_request, permission_options};
    use cadencr_agent_api::adapter::RuntimePermissionDecision;
    use serde_json::json;

    #[test]
    fn parses_acp_permission_request_payload() {
        let payload = parse_permission_request(&json!({
            "type": "acp_permission_request",
            "request_id": "req-1",
            "tool_name": "Bash",
            "tool_input": { "command": "git status" },
            "description": "Run git status"
        }))
        .unwrap();

        assert_eq!(payload.request_id, "req-1");
        assert_eq!(payload.tool_use_id, None);
        assert_eq!(payload.tool_name, "Bash");
        assert_eq!(payload.tool_input, json!({ "command": "git status" }));
        assert_eq!(payload.description.as_deref(), Some("Run git status"));
        assert_eq!(payload.preview.as_deref(), Some("git status"));
        assert_eq!(payload.options.len(), 3);
    }

    #[test]
    fn parses_call_id_when_present() {
        let payload = parse_permission_request(&json!({
            "type": "acp_permission_request",
            "request_id": "per_1",
            "call_id": "call_1",
            "tool_name": "cadencr-browser_browser_open_url",
            "tool_input": {},
        }))
        .unwrap();
        assert_eq!(payload.tool_use_id.as_deref(), Some("call_1"));
    }

    #[test]
    fn parses_nested_opencode_command_preview() {
        let payload = parse_permission_request(&json!({
            "type": "acp_permission_request",
            "request_id": "req-1",
            "tool_name": "bash",
            "tool_input": { "metadata": { "command": "git status" } },
            "description": "Run git status"
        }))
        .unwrap();

        assert_eq!(payload.preview.as_deref(), Some("git status"));
    }

    #[test]
    fn parses_nested_metadata_args_command_array_preview() {
        let payload = parse_permission_request(&json!({
            "type": "acp_permission_request",
            "request_id": "req-array",
            "tool_name": "bash",
            "tool_input": {
                "metadata": {
                    "args": { "command": ["git", "status", "--short"] }
                }
            }
        }))
        .unwrap();

        assert_eq!(payload.preview.as_deref(), Some("git status --short"));
    }

    #[test]
    fn parses_nested_opencode_path_preview() {
        let payload = parse_permission_request(&json!({
            "type": "acp_permission_request",
            "request_id": "req-2",
            "tool_name": "external_directory",
            "tool_input": { "metadata": { "path": "/etc/hosts" } },
            "description": "Needs access"
        }))
        .unwrap();

        assert_eq!(payload.preview.as_deref(), Some("/etc/hosts"));
    }

    #[test]
    fn parses_upstream_metadata_filepath_preview() {
        let payload = parse_permission_request(&json!({
            "type": "acp_permission_request",
            "request_id": "req-actual",
            "tool_name": "external_directory",
            "tool_input": {
                "metadata": { "filepath": "/etc/hosts", "parentDir": "/etc" },
                "patterns": ["/etc/*"]
            }
        }))
        .unwrap();

        assert_eq!(payload.preview.as_deref(), Some("/etc/hosts"));
    }

    #[test]
    fn prefers_exact_always_entry_over_pattern_preview() {
        let payload = parse_permission_request(&json!({
            "type": "acp_permission_request",
            "request_id": "req-3",
            "tool_name": "external_directory",
            "tool_input": {
                "patterns": ["/etc/*"],
                "always": ["/etc/hosts"]
            }
        }))
        .unwrap();

        assert_eq!(payload.preview.as_deref(), Some("/etc/hosts"));
    }

    #[test]
    fn prefers_nested_metadata_args_path_over_pattern_preview() {
        let payload = parse_permission_request(&json!({
            "type": "acp_permission_request",
            "request_id": "req-4",
            "tool_name": "external_directory",
            "tool_input": {
                "metadata": {
                    "args": { "path": "/etc/hosts" }
                },
                "patterns": ["/etc/*"]
            }
        }))
        .unwrap();

        assert_eq!(payload.preview.as_deref(), Some("/etc/hosts"));
    }

    #[test]
    fn opencode_permission_options_label_always_as_session_scoped() {
        let options = permission_options();
        assert_eq!(
            options[1].decision,
            RuntimePermissionDecision::AllowForSession
        );
        assert_eq!(options[1].option_id.as_deref(), Some("allow_for_session"));
        assert_eq!(options[1].label, "Allow for this session");
    }

    #[test]
    fn parses_allow_for_session_permission_option() {
        let payload = parse_permission_request(&json!({
            "type": "acp_permission_request",
            "request_id": "req-session",
            "tool_name": "bash",
            "tool_input": {},
            "options": [
                {
                    "decision": "allow_for_session",
                    "option_id": "session",
                    "label": "Allow for this session",
                    "description": "Allow similar requests this session"
                }
            ]
        }))
        .unwrap();

        let options = payload.options;
        assert_eq!(
            options[0].decision,
            RuntimePermissionDecision::AllowForSession
        );
        assert_eq!(options[0].option_id.as_deref(), Some("session"));
    }

    #[test]
    fn ignores_non_opencode_permission_events() {
        assert!(parse_permission_request(&json!({ "type": "other" })).is_none());
    }
}
