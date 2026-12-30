//! Connector-owned access mode: a synthetic `access` select config option.
//!
//! `agy acp` does not expose an approval-policy axis besides `--dangerously-skip-permissions`
//! (which would bypass the connector completely and leave no way to enforce guardrails).
//! The connector therefore avoids `--dangerously-skip-permissions`, advertises its own
//! `access` select option (`_meta.cadencr.role = "access_mode"`), and evaluates incoming
//! `session/request_permission` requests in-place against strict guardrails.

use cadencr_provider_sdk::meta::{
    access_mode_meta, access_mode_role_meta, merge_meta, AccessMode as HostAccessMode,
};
use serde_json::{json, Value};

pub const ACCESS_CONFIG_ID: &str = "access";

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum AccessMode {
    #[default]
    Default,
    AutoReview,
    FullAccess,
}

const ALL: [AccessMode; 3] = [
    AccessMode::Default,
    AccessMode::AutoReview,
    AccessMode::FullAccess,
];

impl AccessMode {
    pub fn from_value(value: &str) -> Option<Self> {
        ALL.into_iter().find(|mode| mode.value() == value)
    }

    fn value(self) -> &'static str {
        match self {
            Self::Default => "default",
            Self::AutoReview => "auto_review",
            Self::FullAccess => "full_access",
        }
    }

    fn host_mode(self) -> HostAccessMode {
        match self {
            Self::Default => HostAccessMode::Default,
            Self::AutoReview => HostAccessMode::AutoReview,
            Self::FullAccess => HostAccessMode::FullAccess,
        }
    }

    fn label(self) -> &'static str {
        match self {
            Self::Default => "Default",
            Self::AutoReview => "Auto Review",
            Self::FullAccess => "Full Access",
        }
    }

    fn description(self) -> &'static str {
        match self {
            Self::Default => {
                "Uses Antigravity's native sandbox and permission prompts. Verified CadencR MCP tools still auto-approve in Auto mode."
            }
            Self::AutoReview => {
                "Keeps Antigravity's sandbox enabled and auto-approves routine escalated commands and external MCP tools. Blocks privilege escalation (sudo) and home/root/database destruction, and asks before destructive git, piped shell execution, or sensitive paths."
            }
            Self::FullAccess => {
                "Auto-approves escalated commands, file edits, and MCP tools while enforcing hard guardrails that block sudo/privilege escalation, home/root deletion, disk wipes, and CadencR production database modifications."
            }
        }
    }

    pub fn config_option(self) -> Value {
        let options: Vec<Value> = ALL
            .into_iter()
            .map(|mode| {
                let mut entry = json!({
                    "value": mode.value(),
                    "name": mode.label(),
                    "description": mode.description(),
                });
                if let Some(object) = entry.as_object_mut() {
                    merge_meta(object, access_mode_meta(mode.host_mode()));
                }
                entry
            })
            .collect();
        let mut option = json!({
            "id": ACCESS_CONFIG_ID,
            "name": "Access",
            "description": "How much Antigravity may do without asking. Applies immediately without restarting the session; hard guardrails remain active.",
            "type": "select",
            "currentValue": self.value(),
            "options": options,
        });
        if let Some(object) = option.as_object_mut() {
            merge_meta(object, access_mode_role_meta());
        }
        option
    }
}

#[cfg(test)]
mod tests {
    use agent_client_protocol::schema::v1::SessionConfigOption;

    use super::AccessMode;

    #[test]
    fn synthetic_access_option_is_a_valid_acp_select_with_cadencr_role_metadata() {
        let option: SessionConfigOption =
            serde_json::from_value(AccessMode::AutoReview.config_option()).unwrap();
        assert_eq!(option.id.0.as_ref(), "access");

        let value = AccessMode::AutoReview.config_option();
        assert_eq!(value["currentValue"], "auto_review");
        assert_eq!(value["_meta"]["cadencr"]["role"], "access_mode");

        let host_ids: Vec<&str> = value["options"]
            .as_array()
            .unwrap()
            .iter()
            .map(|entry| entry["_meta"]["cadencr"]["accessMode"].as_str().unwrap())
            .collect();
        assert_eq!(host_ids, ["default", "autoReview", "fullAccess"]);

        assert_eq!(AccessMode::from_value("default"), Some(AccessMode::Default));
        assert_eq!(
            AccessMode::from_value("auto_review"),
            Some(AccessMode::AutoReview)
        );
        assert_eq!(
            AccessMode::from_value("full_access"),
            Some(AccessMode::FullAccess)
        );
        assert_eq!(AccessMode::from_value("fullAccess"), None);
    }
}
