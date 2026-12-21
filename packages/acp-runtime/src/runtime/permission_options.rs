use serde_json::Value;

use cadencr_agent_api::adapter::extract_permission_preview;
use cadencr_agent_api::adapter::{
    RuntimePermissionDecision, RuntimePermissionOption, RuntimePermissionRequest,
};

use super::schema_bridge::default_option_id;

pub(super) fn permission_option(
    decision: RuntimePermissionDecision,
    option_id: Option<String>,
    label: Option<String>,
) -> RuntimePermissionOption {
    RuntimePermissionOption {
        decision,
        option_id,
        label: label.unwrap_or_else(|| default_label(decision).to_string()),
        description: default_description(decision).to_string(),
        collect_feedback: matches!(decision, RuntimePermissionDecision::Deny),
    }
}

pub(super) fn default_options() -> Vec<RuntimePermissionOption> {
    [
        RuntimePermissionDecision::AllowOnce,
        RuntimePermissionDecision::AllowFuture,
        RuntimePermissionDecision::Deny,
    ]
    .into_iter()
    .map(|decision| {
        permission_option(
            decision,
            Some(default_option_id(decision).to_string()),
            None,
        )
    })
    .collect()
}

fn default_label(decision: RuntimePermissionDecision) -> &'static str {
    match decision {
        RuntimePermissionDecision::AllowOnce => "Allow",
        RuntimePermissionDecision::AllowFuture => "Always allow",
        RuntimePermissionDecision::AllowForSession => "Allow for this session",
        RuntimePermissionDecision::Deny => "Deny",
    }
}

fn default_description(decision: RuntimePermissionDecision) -> &'static str {
    match decision {
        RuntimePermissionDecision::AllowOnce => "Approve this single request",
        RuntimePermissionDecision::AllowFuture => {
            "Approve similar requests in this and future sessions"
        }
        RuntimePermissionDecision::AllowForSession => {
            "Approve similar requests for the rest of this session"
        }
        RuntimePermissionDecision::Deny => "Reject this request",
    }
}

pub(super) fn option_id_for_decision(
    request: &RuntimePermissionRequest,
    decision: RuntimePermissionDecision,
) -> Option<&str> {
    request
        .options
        .iter()
        .find(|option| option.decision == decision)
        .and_then(|option| option.option_id.as_deref())
}

pub(super) fn permission_request_at(
    request_id: &str,
    tool_use_id: Option<String>,
    tool_name: Option<String>,
    description: Option<String>,
    tool_input: Value,
    options: impl IntoIterator<Item = RuntimePermissionOption>,
) -> RuntimePermissionRequest {
    let options = options.into_iter().collect::<Vec<_>>();
    RuntimePermissionRequest {
        request_id: request_id.to_string(),
        tool_use_id,
        tool_name: tool_name.unwrap_or_else(|| "tool".to_string()),
        preview: extract_permission_preview(&tool_input),
        tool_input,
        description,
        pattern: None,
        options: if options.is_empty() {
            default_options()
        } else {
            options
        },
    }
}

#[cfg(test)]
mod tests {
    use super::extract_permission_preview;
    use serde_json::json;

    #[test]
    fn extract_permission_preview_extracts_nested_opencode_command_array() {
        let input = json!({
            "metadata": { "args": { "command": ["git", "status", "--short"] } }
        });
        assert_eq!(
            extract_permission_preview(&input).as_deref(),
            Some("git status --short")
        );
    }
}
