//! Decode OpenCode history records. The host reads and persists the rows.
use cadencr_agent_api::history::ImportedMessage;
pub use opencode_sdk_rs::canonical_tool_name;
use opencode_sdk_rs::parsing::parse_message_from;
use opencode_sdk_rs::types::{MessagePart, MessageRole, ModelRef};
use serde_json::Value;

pub fn session_model(raw: Option<String>) -> Option<String> {
    let model_ref = serde_json::from_str::<ModelRef>(raw.as_deref()?).ok()?;
    Some(format!("{}/{}", model_ref.provider_id, model_ref.model_id))
}

pub fn append_message(message_json: &Value, out: &mut Vec<ImportedMessage>) {
    let Some(message) = parse_message_from(message_json) else {
        return;
    };
    for part in message.parts {
        if let Some(imported) = imported_message_from_part(
            &message.role,
            message.model.as_deref(),
            part,
            message.created_at.as_deref(),
        ) {
            out.push(imported);
        }
    }
}

fn imported_message_from_part(
    role: &MessageRole,
    model: Option<&str>,
    part: MessagePart,
    created_at: Option<&str>,
) -> Option<ImportedMessage> {
    match part {
        MessagePart::Text { text, .. } => Some(ImportedMessage {
            role: role_name(role),
            content: text,
            message_type: "text".to_string(),
            tool_name: None,
            tool_use_id: None,
            model: model.map(ToOwned::to_owned),
            created_at: created_at.map(ToOwned::to_owned),
        }),
        MessagePart::Thinking { thinking, .. } => Some(ImportedMessage {
            role: "assistant".to_string(),
            content: thinking,
            message_type: "thinking".to_string(),
            tool_name: None,
            tool_use_id: None,
            model: model.map(ToOwned::to_owned),
            created_at: created_at.map(ToOwned::to_owned),
        }),
        MessagePart::ToolUse {
            tool_id,
            name,
            input,
            ..
        } => Some(ImportedMessage {
            role: "assistant".to_string(),
            content: input.to_string(),
            message_type: "tool_call".to_string(),
            tool_name: Some(name),
            tool_use_id: Some(tool_id),
            model: model.map(ToOwned::to_owned),
            created_at: created_at.map(ToOwned::to_owned),
        }),
        MessagePart::ToolResult {
            tool_use_id,
            is_error,
            content,
            ..
        } => Some(ImportedMessage {
            role: "tool".to_string(),
            content: string_content(content),
            message_type: if is_error {
                "tool_error"
            } else {
                "tool_result"
            }
            .to_string(),
            tool_name: None,
            tool_use_id: Some(tool_use_id),
            model: None,
            created_at: created_at.map(ToOwned::to_owned),
        }),
        MessagePart::StepFinish { .. } | MessagePart::Other(_) => None,
    }
}

fn role_name(role: &MessageRole) -> String {
    match role {
        MessageRole::User => "user".to_string(),
        MessageRole::Assistant => "assistant".to_string(),
        MessageRole::System => "system".to_string(),
        MessageRole::Other(role) => role.clone(),
    }
}

fn string_content(value: Value) -> String {
    match value {
        Value::String(text) => text,
        other => other.to_string(),
    }
}
