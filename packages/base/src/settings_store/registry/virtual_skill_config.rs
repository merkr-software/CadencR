//! `virtual_skill_config.<name>`: last-used wizard configuration for one
//! configurable `/cadencr:<name>` virtual skill, stored as a JSON object:
//! `{"target":{"providerId":"codex","modelId":"gpt-5"},"thinking":"high","permissionMode":"plan","worktree":"new"}`.
//!
//! Only the JSON shape is checked here. Whether the provider, model, or
//! worktree is currently available is resolved where the wizard runs, because
//! installed providers and skill options can change without rewriting settings.

use serde_json::Value;

use crate::shared::json_input;

/// Where a skill's session may run.
pub const WORKTREES: &[&str] = &["same", "new", "project", "pushed"];

/// The permission modes every provider shares.
pub const PERMISSION_MODES: &[&str] = &[
    "default",
    "acceptEdits",
    "bypassPermissions",
    "plan",
    "ask",
    "auto",
    "dontAsk",
];

/// Whether `value` can follow a flag of a `/cadencr:` command: ids only, so
/// it needs no quoting.
pub fn is_valid_flag_value(value: &str) -> bool {
    !value.is_empty() && value.chars().all(is_id_char)
}

fn is_id_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | ':' | '/' | '@' | '[' | ']')
}

fn is_token(value: &Value) -> bool {
    value.as_str().is_some_and(is_valid_flag_value)
}

/// A shared mode, or one a provider defines, written `<kind>:<name>`.
fn is_valid_permission_mode(value: &Value) -> bool {
    value.as_str().is_some_and(|mode| {
        PERMISSION_MODES.contains(&mode)
            || (is_valid_flag_value(mode)
                && mode
                    .split_once(':')
                    .is_some_and(|(kind, name)| !kind.is_empty() && !name.is_empty()))
    })
}

fn is_valid_target(value: &Value) -> bool {
    let Some(obj) = value.as_object() else {
        return false;
    };
    obj.len() == 2
        && obj.get("providerId").is_some_and(is_token)
        && obj.get("modelId").is_some_and(is_token)
}

/// One member of a skill that runs several sessions: a target, and its
/// optional thinking level.
fn is_valid_member(value: &Value) -> bool {
    let Some(obj) = value.as_object() else {
        return false;
    };
    let known = ["providerId", "modelId", "thinking"];
    obj.keys().all(|key| known.contains(&key.as_str()))
        && obj.get("providerId").is_some_and(is_token)
        && obj.get("modelId").is_some_and(is_token)
        && obj.get("thinking").is_none_or(is_token)
}

/// A JSON object with optional `target`, `thinking`, `permissionMode`, `worktree`,
/// `members` and `rounds` fields. `{}` is valid (default/reset configuration).
pub(super) fn is_valid(value: &str) -> bool {
    let Ok(map) = json_input::object(value, json_input::MAX_SETTING_BYTES) else {
        return false;
    };
    map.iter().all(|(key, val)| match key.as_str() {
        "target" => is_valid_target(val),
        "thinking" => is_token(val),
        "permissionMode" => is_valid_permission_mode(val),
        "members" => val
            .as_array()
            .is_some_and(|members| members.iter().all(is_valid_member)),
        "rounds" => val.as_u64().is_some_and(|rounds| rounds > 0),
        "worktree" => val
            .as_str()
            .is_some_and(|worktree| WORKTREES.contains(&worktree)),
        _ => false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_empty_and_well_formed_configs() {
        for valid in [
            "{}",
            r#"{"worktree":"new"}"#,
            r#"{"members":[]}"#,
            r#"{"members":[],"rounds":3}"#,
            r#"{"members":[{"providerId":"codex","modelId":"gpt-5","thinking":"high"},{"providerId":"claude_code","modelId":"opus[1m]"}]}"#,
            r#"{"target":{"providerId":"codex","modelId":"gpt-5"}}"#,
            r#"{"target":{"providerId":"claude_code","modelId":"us.anthropic.claude-sonnet-4-6[1m]"},"thinking":"high","permissionMode":"plan","worktree":"project"}"#,
            r#"{"target":{"providerId":"opencode","modelId":"openai/gpt-5.4"},"permissionMode":"opencodeAgent:build","worktree":"same"}"#,
        ] {
            assert!(is_valid(valid), "{valid}");
        }
    }

    #[test]
    fn rejects_non_objects_unknown_keys_and_malformed_fields() {
        for invalid in [
            "",
            "[]",
            r#""new""#,
            r#"{"unknown":"x"}"#,
            r#"{"worktree":"branch"}"#,
            r#"{"worktree":null}"#,
            r#"{"members":{}}"#,
            r#"{"rounds":0}"#,
            r#"{"rounds":"2"}"#,
            r#"{"members":[{"providerId":"codex"}]}"#,
            r#"{"members":[{"providerId":"codex","modelId":"a,b"}]}"#,
            r#"{"members":[{"providerId":"codex","modelId":"gpt-5","mode":"plan"}]}"#,
            r#"{"target":null}"#,
            r#"{"target":{"providerId":"codex"}}"#,
            r#"{"target":{"providerId":"codex","modelId":""}}"#,
            r#"{"target":{"providerId":"codex","modelId":"gpt 5"}}"#,
            r#"{"target":{"providerId":"codex","modelId":"gpt+5"}}"#,
            r#"{"target":{"providerId":"codex","modelId":"a`b"}}"#,
            r#"{"target":{"providerId":"codex","modelId":"gpt-5","extra":"x"}}"#,
            r#"{"thinking":""}"#,
            r#"{"thinking":"high level"}"#,
            r#"{"thinking":"high+1"}"#,
            r#"{"permissionMode":""}"#,
            r#"{"permissionMode":"bogusMode"}"#,
            r#"{"permissionMode":"opencodeAgent:"}"#,
            r#"{"permissionMode":"opencodeAgent:code reviewer"}"#,
            r#"{"permissionMode":":build"}"#,
            r#"{"permissionMode":"plan*now"}"#,
            r#"{"permissionMode":123}"#,
        ] {
            assert!(!is_valid(invalid), "{invalid}");
        }
    }
}
