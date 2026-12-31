//! The visuals and the questions among a conversation's tool calls, read from
//! what each provider stored of them.

use serde::Deserialize;
use serde_json::Value;

use super::model::AskStatus;
use crate::ui_asks::{UiAskCancelReason, UiAskResult};

const VISUAL_CREATE_TOOL: &str = "project_visual_create";
const VISUAL_EDIT_TOOL: &str = "project_visual_edit";
const ASK_TOOL: &str = "project_ask_ui";

/// Nesting seen in practice is three levels; the cap only guards odd payloads.
const MAX_UNWRAP_DEPTH: usize = 6;

/// A saved call to one of Cadencr's object tools, with its result.
#[derive(Debug, Clone, sqlx::FromRow)]
pub(super) struct ToolCallRow {
    pub id: i64,
    pub session_id: i64,
    pub tool_name: String,
    /// Its arguments, for a question only: a visual's hold its whole page.
    pub content: String,
    pub created_at: String,
    pub result: Option<String>,
    pub failed: bool,
}

/// A call to one of those tools, whatever separates the server from the tool
/// in the name its provider gives it (`mcp__cadencr-project__…`).
///
/// `idx_agent_messages_session_type_tool` answers the name without reading the
/// messages, which are up to 150,000 in one conversation.
pub(super) const TOOL_CALLS_SQL: &str = r#"
SELECT c.id, c.session_id, c.tool_name,
    CASE WHEN c.tool_name LIKE '%project_ask_ui' THEN c.content ELSE '' END AS content,
    COALESCE(c.created_at, '') AS created_at,
    r.content AS result, COALESCE(r.message_type = 'tool_error', 0) AS failed
FROM agent_messages c
LEFT JOIN agent_messages r ON r.session_id = c.session_id AND r.tool_use_id = c.tool_use_id
    AND r.message_type IN ('tool_result', 'tool_error')
WHERE c.session_id IN (SELECT id FROM agent_sessions WHERE feature_id = ?1)
  AND c.message_type = 'tool_call'
  AND (c.tool_name LIKE '%project_ask_ui' OR c.tool_name LIKE '%project_visual_create'
       OR c.tool_name LIKE '%project_visual_edit')
ORDER BY +c.id"#;

#[derive(Debug, PartialEq, Eq)]
pub(super) struct AskCall {
    pub title: Option<String>,
    /// None while no result is saved.
    pub ended: Option<(AskStatus, Option<String>)>,
}

/// The visual a successful create or edit made a version of.
pub(super) fn visual_made(call: &ToolCallRow) -> Option<i64> {
    let makes =
        call.tool_name.ends_with(VISUAL_CREATE_TOOL) || call.tool_name.ends_with(VISUAL_EDIT_TOOL);
    if !makes || call.failed {
        return None;
    }
    find_response(&parse(call.result.as_deref()?)?, "visual_id", 0)?
        .get("visual_id")?
        .as_i64()
}

pub(super) fn ask_of(call: &ToolCallRow) -> Option<AskCall> {
    call.tool_name.ends_with(ASK_TOOL).then(|| AskCall {
        title: parse(&call.content).and_then(|input| asked_title(&input)),
        ended: call
            .result
            .as_deref()
            .map(|result| ask_outcome(result, call.failed)),
    })
}

/// The title among the call's arguments, which some providers wrap in
/// `{server, tool, arguments}`.
fn asked_title(input: &Value) -> Option<String> {
    let arguments = input.get("arguments").unwrap_or(input);
    let title = arguments.get("title")?.as_str()?.trim();
    (!title.is_empty()).then(|| title.to_owned())
}

fn ask_outcome(result: &str, failed: bool) -> (AskStatus, Option<String>) {
    let outcome = parse(result)
        .and_then(|value| find_response(&value, "outcome", 0))
        .and_then(|response| UiAskResult::deserialize(response).ok());
    match outcome {
        Some(UiAskResult::Submitted { button, .. }) => (AskStatus::Submitted, button),
        Some(UiAskResult::Cancelled { reason }) => {
            let status = match reason {
                UiAskCancelReason::User => AskStatus::Dismissed,
                UiAskCancelReason::Timeout => AskStatus::TimedOut,
                UiAskCancelReason::Interrupted => AskStatus::Interrupted,
            };
            (status, None)
        }
        // A Stop writes a result of its own, which is no outcome.
        None if failed => (AskStatus::Failed, None),
        None => (AskStatus::Interrupted, None),
    }
}

fn parse(text: &str) -> Option<Value> {
    let text = text.trim();
    if !text.starts_with(['{', '[']) {
        return None;
    }
    // An error message or a clipped payload carries no response.
    serde_json::from_str(text).ok()
}

/// The first JSON object holding `key`, unwrapped from its MCP content:
/// Claude stores the content array, Codex the whole result, and either holds
/// the server's response as JSON text. Mirrors `findMcpResponse` in the
/// desktop's `lib/mcp-result.ts`.
fn find_response(value: &Value, key: &str, depth: usize) -> Option<Value> {
    if depth > MAX_UNWRAP_DEPTH {
        return None;
    }
    match value {
        Value::String(text) => find_response(&parse(text)?, key, depth + 1),
        Value::Array(items) => items
            .iter()
            .find_map(|item| find_response(item, key, depth + 1)),
        Value::Object(object) if object.contains_key(key) => Some(value.clone()),
        Value::Object(object) => object
            .get("text")
            .filter(|text| text.is_string())
            .or_else(|| object.get("content"))
            .and_then(|inner| find_response(inner, key, depth + 1)),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn call(tool: &str, content: Value, result: Option<Value>) -> ToolCallRow {
        ToolCallRow {
            id: 1,
            session_id: 777,
            tool_name: format!("mcp__cadencr-project__{tool}"),
            content: content.to_string(),
            created_at: String::new(),
            result: result.map(|value| value.to_string()),
            failed: false,
        }
    }

    fn mcp_text(response: &Value) -> Value {
        json!([{ "type": "text", "text": response.to_string() }])
    }

    #[test]
    fn a_visual_is_named_by_its_result_whatever_wraps_it() {
        let made = json!({ "visual_id": 12, "version": 3, "title": "Load" });
        for result in [
            made.clone(),
            mcp_text(&made),
            json!({ "content": mcp_text(&made) }),
        ] {
            let edit = call(VISUAL_EDIT_TOOL, json!({}), Some(result));
            assert_eq!(visual_made(&edit), Some(12));
        }
        let failed = ToolCallRow {
            failed: true,
            ..call(VISUAL_CREATE_TOOL, json!({}), Some(made.clone()))
        };
        assert_eq!(visual_made(&failed), None);
        assert_eq!(
            visual_made(&call(VISUAL_CREATE_TOOL, json!({}), None)),
            None
        );
        assert_eq!(visual_made(&call(ASK_TOOL, json!({}), Some(made))), None);
    }

    #[test]
    fn an_ask_reads_its_title_and_how_it_ended() {
        let ended = |result: Value| {
            ask_of(&call(
                ASK_TOOL,
                json!({ "title": "Pick" }),
                Some(mcp_text(&result)),
            ))
            .unwrap()
        };
        let submitted = ended(json!({ "outcome": "submitted", "button": "ok", "values": {} }));
        assert_eq!(submitted.title.as_deref(), Some("Pick"));
        assert_eq!(
            submitted.ended,
            Some((AskStatus::Submitted, Some("ok".into())))
        );
        for (reason, status) in [
            ("user", AskStatus::Dismissed),
            ("timeout", AskStatus::TimedOut),
            ("interrupted", AskStatus::Interrupted),
        ] {
            assert_eq!(
                ended(json!({ "outcome": "cancelled", "reason": reason })).ended,
                Some((status, None))
            );
        }
    }

    #[test]
    fn an_ask_without_an_outcome_was_refused_or_cut() {
        let wrapped = json!({ "server": "cadencr-project", "arguments": { "title": " Plan " } });
        let running = ask_of(&call(ASK_TOOL, wrapped, None)).unwrap();
        assert_eq!(running.title.as_deref(), Some("Plan"));
        assert_eq!(running.ended, None);

        let refused = ToolCallRow {
            failed: true,
            result: Some("Invalid spec".into()),
            ..call(ASK_TOOL, json!({}), None)
        };
        assert_eq!(
            ask_of(&refused).unwrap().ended,
            Some((AskStatus::Failed, None))
        );
        assert_eq!(
            ask_of(&call(VISUAL_CREATE_TOOL, json!({}), None)),
            None::<AskCall>
        );
    }
}
