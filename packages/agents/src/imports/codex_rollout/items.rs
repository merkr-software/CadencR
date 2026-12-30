//! One rollout line turned into provider-neutral messages.

use serde_json::Value;

use crate::adapter::AgentRuntimeAdapter;
use crate::imports::types::ImportedMessage;

/// What a line of the rollout adds to its transcript.
pub(super) enum Line {
    Model(String),
    Messages(Vec<ImportedMessage>),
}

pub(super) fn parse_line(value: &Value, adapter: &dyn AgentRuntimeAdapter) -> Option<Line> {
    let timestamp = value.get("timestamp").and_then(Value::as_str);
    let line_type = item_type(value);
    let payload = envelope_payload(value);
    if line_type == Some("turn_context") {
        return string_field(payload, &["model"]).map(Line::Model);
    }
    let item = rollout_item_payload(payload);
    let messages = match item_type(item)? {
        "message" => parse_message_item(item, timestamp),
        "reasoning" => parse_reasoning_item(item, timestamp).into_iter().collect(),
        "function_call" => vec![parse_call(adapter, item, "arguments", timestamp)],
        "custom_tool_call" => vec![parse_call(adapter, item, "input", timestamp)],
        "function_call_output" | "custom_tool_call_output" => {
            vec![parse_output(item, timestamp)]
        }
        _ => return None,
    };
    Some(Line::Messages(messages))
}

/// The text the user typed in this line, if any.
pub(super) fn user_text(value: &Value) -> Option<String> {
    let item = rollout_item_payload(envelope_payload(value));
    if item_type(item) != Some("message") {
        return None;
    }
    parse_message_item(item, None)
        .into_iter()
        .find(is_user_text)
        .map(|message| message.content)
}

pub(super) fn is_user_text(message: &ImportedMessage) -> bool {
    message.role == "user" && !message.content.trim().is_empty()
}

fn envelope_payload(value: &Value) -> &Value {
    value
        .get("payload")
        .or_else(|| value.get("item"))
        .unwrap_or(&Value::Null)
}

fn rollout_item_payload(payload: &Value) -> &Value {
    payload.get("item").unwrap_or(payload)
}

fn message(
    role: &str,
    message_type: &str,
    content: String,
    timestamp: Option<&str>,
) -> ImportedMessage {
    ImportedMessage {
        role: role.to_string(),
        content,
        message_type: message_type.to_string(),
        tool_name: None,
        tool_use_id: None,
        model: None,
        created_at: timestamp.map(ToOwned::to_owned),
    }
}

fn parse_message_item(item: &Value, timestamp: Option<&str>) -> Vec<ImportedMessage> {
    let role = item
        .get("role")
        .and_then(Value::as_str)
        .unwrap_or("assistant");
    if !matches!(role, "assistant" | "user") {
        return Vec::new();
    }
    item.get("content")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(text_from_content_block)
        .filter(|text| role != "user" || !is_codex_internal_user_text(text))
        .map(|text| message(role, "text", text, timestamp))
        .collect()
}

/// Context Codex adds to the conversation in the user's name.
fn is_codex_internal_user_text(text: &str) -> bool {
    const OPENINGS: [&str; 10] = [
        "# AGENTS.md instructions",
        "<environment_context>",
        "<recommended_plugins>",
        "<turn_aborted>",
        "<codex_internal_context",
        "<subagent_notification>",
        "<user_instructions>",
        "<skill>\n<name>",
        "<image name=",
        "</image>",
    ];
    let text = text.trim_start();
    OPENINGS.iter().any(|opening| text.starts_with(opening))
}

fn parse_reasoning_item(item: &Value, timestamp: Option<&str>) -> Option<ImportedMessage> {
    let text = item
        .get("summary")
        .and_then(Value::as_array)
        .map(|parts| {
            parts
                .iter()
                .filter_map(text_from_content_block)
                .collect::<Vec<_>>()
                .join("\n")
        })
        .filter(|text| !text.trim().is_empty())
        .or_else(|| string_field(item, &["text", "content"]))?;
    Some(message("assistant", "thinking", text, timestamp))
}

/// A tool call whose input is under `field`. A custom tool's input is free
/// text, which the transcript keeps under that name, as a live one does.
fn parse_call(
    adapter: &dyn AgentRuntimeAdapter,
    item: &Value,
    field: &str,
    timestamp: Option<&str>,
) -> ImportedMessage {
    let tool_name = item
        .get("name")
        .and_then(Value::as_str)
        .filter(|name| !name.is_empty())
        .map(|name| {
            adapter.imported_tool_name(name, item.get("namespace").and_then(Value::as_str))
        });
    let content = match item.get(field) {
        Some(Value::String(raw)) if field == "input" && !is_json_object(raw) => {
            serde_json::json!({ field: raw }).to_string()
        }
        Some(Value::String(raw)) => raw.clone(),
        Some(other) => other.to_string(),
        None => String::new(),
    };
    ImportedMessage {
        tool_name,
        tool_use_id: string_field(item, &["call_id", "callId", "id"]),
        ..message("assistant", "tool_call", content, timestamp)
    }
}

fn is_json_object(raw: &str) -> bool {
    serde_json::from_str::<Value>(raw).is_ok_and(|value| value.is_object())
}

fn parse_output(item: &Value, timestamp: Option<&str>) -> ImportedMessage {
    let content = match item.get("output") {
        Some(Value::String(text)) => text.clone(),
        Some(Value::Array(blocks)) => {
            let texts: Vec<_> = blocks.iter().filter_map(text_from_content_block).collect();
            texts.join("\n")
        }
        Some(other) => other.to_string(),
        None => String::new(),
    };
    ImportedMessage {
        tool_use_id: string_field(item, &["call_id", "callId", "id"]),
        ..message("tool", "tool_result", content, timestamp)
    }
}

fn text_from_content_block(block: &Value) -> Option<String> {
    string_field(block, &["text", "content"])
}

fn item_type(value: &Value) -> Option<&str> {
    value.get("type").and_then(Value::as_str)
}

fn string_field(value: &Value, keys: &[&str]) -> Option<String> {
    keys.iter()
        .find_map(|key| value.get(*key).and_then(Value::as_str))
        .map(ToOwned::to_owned)
}
