use serde_json::{json, Value};

use cadencr_agent_api::adapter::{
    RuntimePermissionDecision, RuntimePermissionOption, RuntimePermissionResponse,
};

const LEGACY_OPTION_PREFIX: &str = "codex_legacy:";
const METHOD_APPLY_PATCH_APPROVAL: &str = "applyPatchApproval";
const METHOD_EXEC_COMMAND_APPROVAL: &str = "execCommandApproval";
const REVIEW_APPROVED: &str = "approved";
const REVIEW_APPROVED_FOR_SESSION: &str = "approved_for_session";
const REVIEW_DENIED: &str = "denied";
const REVIEW_ABORT: &str = "abort";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum LegacyPermissionMethod {
    ApplyPatchApproval,
    ExecCommandApproval,
}

/// Both legacy methods share the `ReviewDecision` vocabulary.
pub(super) fn legacy_permission_options() -> Vec<RuntimePermissionOption> {
    vec![
        review_option(
            RuntimePermissionDecision::AllowOnce,
            REVIEW_APPROVED,
            "Approve",
            "Approve this request only",
            false,
        ),
        review_option(
            RuntimePermissionDecision::AllowFuture,
            REVIEW_APPROVED_FOR_SESSION,
            "Approve for session",
            "Approve matching requests for this Codex session",
            false,
        ),
        review_option(
            RuntimePermissionDecision::Deny,
            REVIEW_DENIED,
            "Deny and continue",
            "Reject this request and let Codex continue",
            true,
        ),
        review_option(
            RuntimePermissionDecision::Deny,
            REVIEW_ABORT,
            "Cancel",
            "Reject this request and stop the current turn",
            true,
        ),
    ]
}

pub(super) fn legacy_response_value(response: &RuntimePermissionResponse) -> Value {
    let decision = legacy_review_decision_from_option_id(response.option_id.as_deref())
        .unwrap_or_else(|| fallback_review_decision(response.decision));
    json!({ "decision": decision })
}

impl LegacyPermissionMethod {
    pub(super) fn parse(method: &str) -> Option<Self> {
        match method {
            METHOD_APPLY_PATCH_APPROVAL => Some(Self::ApplyPatchApproval),
            METHOD_EXEC_COMMAND_APPROVAL => Some(Self::ExecCommandApproval),
            _ => None,
        }
    }
}

fn review_option(
    decision: RuntimePermissionDecision,
    review_decision: &str,
    label: &str,
    description: &str,
    collect_feedback: bool,
) -> RuntimePermissionOption {
    RuntimePermissionOption {
        decision,
        option_id: Some(format!("{LEGACY_OPTION_PREFIX}{review_decision}")),
        label: label.to_string(),
        description: description.to_string(),
        collect_feedback,
    }
}

fn legacy_review_decision_from_option_id(option_id: Option<&str>) -> Option<&'static str> {
    match option_id?.strip_prefix(LEGACY_OPTION_PREFIX)? {
        REVIEW_APPROVED => Some(REVIEW_APPROVED),
        REVIEW_APPROVED_FOR_SESSION => Some(REVIEW_APPROVED_FOR_SESSION),
        REVIEW_DENIED => Some(REVIEW_DENIED),
        REVIEW_ABORT => Some(REVIEW_ABORT),
        _ => None,
    }
}

fn fallback_review_decision(decision: RuntimePermissionDecision) -> &'static str {
    match decision {
        RuntimePermissionDecision::AllowOnce => REVIEW_APPROVED,
        RuntimePermissionDecision::AllowFuture | RuntimePermissionDecision::AllowForSession => {
            REVIEW_APPROVED_FOR_SESSION
        }
        RuntimePermissionDecision::Deny => REVIEW_DENIED,
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::{legacy_permission_options, LegacyPermissionMethod};
    use crate::permission_details::legacy_permission_details;
    use cadencr_agent_api::adapter::{RuntimePermissionDecision, RuntimePermissionResponse};

    #[test]
    fn legacy_exec_allow_future_maps_to_approved_for_session() {
        let response = RuntimePermissionResponse {
            request_id: "exec-1".to_string(),
            decision: RuntimePermissionDecision::AllowFuture,
            option_id: None,
            feedback: None,
            updated_input: None,
        };

        let value = super::legacy_response_value(&response);

        assert_eq!(value, json!({ "decision": "approved_for_session" }));
    }

    #[test]
    fn legacy_exec_allow_for_session_maps_to_approved_for_session() {
        let response = RuntimePermissionResponse {
            request_id: "exec-1".to_string(),
            decision: RuntimePermissionDecision::AllowForSession,
            option_id: None,
            feedback: None,
            updated_input: None,
        };

        let value = super::legacy_response_value(&response);

        assert_eq!(value, json!({ "decision": "approved_for_session" }));
    }

    #[test]
    fn legacy_apply_patch_details_are_session_approvable() {
        let details = legacy_permission_details(
            LegacyPermissionMethod::ApplyPatchApproval,
            &json!({
                "conversationId": "thread",
                "callId": "patch-1",
                "fileChanges": { "src/main.rs": { "type": "update", "unified_diff": "@@" } },
                "grantRoot": "/tmp/repo"
            }),
        );
        let options = legacy_permission_options();

        assert_eq!(details.tool_name, "ApplyPatch");
        assert!(details.supports_allow_future);
        assert_eq!(details.tool_input["grantRoot"], "/tmp/repo");
        assert!(options
            .iter()
            .any(|option| option.decision == RuntimePermissionDecision::AllowFuture));
    }
}
