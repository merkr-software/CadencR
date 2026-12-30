//! Tool calls of a saved conversation → Cadencr's names and inputs.
//!
//! Cursor stores a call twice: the step of the transcript (kind, id, dates,
//! typed arguments) and the JSON messages exchanged with the model (its tool
//! name, its arguments, the result text). The JSON gives a richer input than
//! the live ACP call, whose arguments Cursor reduces to one or two keys.

use std::collections::HashMap;

use cadencr_provider_sdk::ProviderError;
use serde_json::{json, Map, Value};

use super::store::Store;
use super::wire::Message;
use crate::extensions::todos::{normalized_todos, TodoBoard};
use crate::normalize::{canonical_tool_name, mcp_raw_input_name, normalize_tool_input};

/// Fields of a tool call that are not the call itself.
const TOOL_CALL_ID: u32 = 57;
const HOOK_CONTEXTS: u32 = 54;
const MCP_CALL: u32 = 15;
/// A call whose step was shortened refers to the original one.
const TRUNCATED_CALL: u32 = 34;
/// Cursor's wrapper around a tool it loads on demand, an MCP tool included.
const DYNAMIC_TOOL: &str = "CallDynamicTool";

/// What the JSON messages say of each call, by its id.
#[derive(Default)]
pub struct ToolRecords(HashMap<String, ToolRecord>);

#[derive(Default)]
struct ToolRecord {
    name: Option<String>,
    arguments: Value,
    result: Option<String>,
}

impl ToolRecords {
    pub async fn load(store: &mut Store) -> Result<Self, ProviderError> {
        let mut records = Self::default();
        store
            .json_blobs(|message| records.observe(&message))
            .await?;
        Ok(records)
    }

    /// Messages arrive oldest first and the first mention wins: Cursor may
    /// later save a message again with its result shortened.
    fn observe(&mut self, message: &Value) {
        let parts = message.get("content").and_then(Value::as_array);
        for part in parts.into_iter().flatten() {
            let text = |key: &str| part.get(key).and_then(Value::as_str);
            let Some(id) = text("toolCallId") else {
                continue;
            };
            match text("type") {
                Some("tool-call") => {
                    let record = self.0.entry(id.to_owned()).or_default();
                    if record.name.is_none() {
                        record.name = text("toolName").map(ToOwned::to_owned);
                        record.arguments = part.get("args").cloned().unwrap_or_default();
                    }
                }
                Some("tool-result") => {
                    let record = self.0.entry(id.to_owned()).or_default();
                    record.result.get_or_insert_with(|| result_text(part));
                }
                _ => {}
            }
        }
    }
}

/// The text the model received; images are left out.
fn result_text(part: &Value) -> String {
    let texts: Vec<&str> = part
        .get("experimental_content")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|content| content.get("text").and_then(Value::as_str))
        .collect();
    if !texts.is_empty() {
        return texts.join("\n");
    }
    match part.get("result") {
        Some(Value::String(text)) => text.clone(),
        None | Some(Value::Null) => String::new(),
        Some(other) => other.to_string(),
    }
}

#[derive(Debug, PartialEq)]
pub struct SavedToolCall {
    pub id: Option<String>,
    pub name: String,
    pub input: Value,
    pub result: Option<String>,
}

/// The digest of the original step, when `call` is a shortened one.
pub fn original_step<'a>(call: &Message<'a>) -> Option<&'a [u8]> {
    call.message(TRUNCATED_CALL)?.bytes(1)
}

pub fn describe(call: &Message<'_>, records: &ToolRecords, todos: &mut TodoBoard) -> SavedToolCall {
    let id = call.text(TOOL_CALL_ID).map(ToOwned::to_owned);
    let record = id.as_deref().and_then(|id| records.0.get(id));
    let (kind, body) = call
        .entries()
        .find(|(field, _)| !matches!(*field, TOOL_CALL_ID | HOOK_CONTEXTS))
        .unwrap_or_default();
    let arguments = Message::parse(body).and_then(|body| body.message(1));
    let recorded = record.and_then(|record| {
        let tool = record.name.as_deref()?;
        Some(unwrap_dynamic(tool, &record.arguments).unwrap_or((tool, &record.arguments)))
    });
    let mcp = (kind == MCP_CALL)
        .then(|| mcp_name(arguments.as_ref()?))
        .flatten();
    let (name, input) = match (mcp, recorded) {
        (Some(name), recorded) => {
            let input = recorded.map_or(json!({}), |(_, input)| input.clone());
            let input = normalize_tool_input(&name, input);
            (name, input)
        }
        (None, Some((tool, input))) => {
            let name = tool_name(tool);
            let input = tool_input(&name, input.clone(), todos);
            (name, input)
        }
        (None, None) => {
            let name = kind_name(kind).to_owned();
            let input = known_arguments(kind, arguments.as_ref());
            (name.clone(), normalize_tool_input(&name, input))
        }
    };
    SavedToolCall {
        id,
        name,
        input,
        result: record.and_then(|record| record.result.clone()),
    }
}

/// The tool and arguments inside Cursor's wrapper: an MCP tool, or one of
/// Cursor's own (`namespace: "cursor"`).
fn unwrap_dynamic<'a>(tool: &str, arguments: &'a Value) -> Option<(&'a str, &'a Value)> {
    if tool != DYNAMIC_TOOL {
        return None;
    }
    Some((
        arguments.get("toolName")?.as_str()?,
        arguments.get("arguments")?,
    ))
}

/// `mcp__server__tool`, from the server and tool the step names.
fn mcp_name(arguments: &Message<'_>) -> Option<String> {
    mcp_raw_input_name(&json!({
        "providerIdentifier": arguments.text(4)?,
        "toolName": arguments.text(5)?,
    }))
}

/// Names the models see, where they differ from the CLI's own.
fn tool_name(tool: &str) -> String {
    canonical_tool_name(match tool {
        "StrReplace" => "Edit",
        "rg" | "SemanticSearch" => "Search",
        other => other,
    })
}

fn tool_input(name: &str, input: Value, todos: &mut TodoBoard) -> Value {
    let mut input = match (name, input) {
        // The patch itself is the whole argument.
        ("ApplyPatch", Value::String(patch)) => json!({ "patch_text": patch }),
        (_, input) => input,
    };
    if name == "TodoWrite" {
        // A partial update becomes the whole list, as in a live session.
        let list = todos.apply(&input);
        input["todos"] = Value::Array(normalized_todos(&list));
    } else if name == "ExitPlanMode" && input.is_object() {
        input["todos"] = Value::Array(normalized_todos(&input));
    }
    let renames: &[(&str, &str)] = match name {
        "Write" => &[("contents", "content")],
        "Glob" => &[("glob_pattern", "pattern"), ("target_directory", "path")],
        "WebSearch" => &[("search_term", "query")],
        _ => &[],
    };
    if let Some(object) = input.as_object_mut() {
        for (from, to) in renames {
            rename(object, from, to);
        }
    }
    normalize_tool_input(name, input)
}

fn rename(object: &mut Map<String, Value>, from: &str, to: &str) {
    if !object.contains_key(to) {
        if let Some(value) = object.remove(from) {
            object.insert(to.to_owned(), value);
        }
    }
}

/// For a call whose JSON messages are gone: the step still names its kind.
fn kind_name(kind: u32) -> &'static str {
    match kind {
        1 => "Bash",
        3 => "Delete",
        4 => "Glob",
        5 | 16 => "Search",
        8 => "Read",
        9 => "TodoWrite",
        12 => "Edit",
        13 => "LS",
        17 => "ExitPlanMode",
        18 => "WebSearch",
        19 => "Agent",
        23 => "AskUserQuestion",
        24 => "Fetch",
        25 => "SwitchMode",
        28 => "GenerateImage",
        37 => "WebFetch",
        _ => "tool",
    }
}

/// The command or path of the most common kinds.
fn known_arguments(kind: u32, arguments: Option<&Message<'_>>) -> Value {
    let first = arguments.and_then(|arguments| arguments.text(1));
    match (kind, first) {
        (1, Some(command)) => json!({ "command": command }),
        (3 | 8 | 12, Some(path)) => json!({ "path": path }),
        _ => json!({}),
    }
}

#[cfg(test)]
mod tests {
    use super::{describe, SavedToolCall, ToolRecords};
    use crate::conversations::fixtures::{bytes, message, text};
    use crate::conversations::wire::Message;
    use crate::extensions::todos::TodoBoard;
    use serde_json::{json, Value};

    fn records(calls: &[(&str, &str, Value, &str)]) -> ToolRecords {
        let mut records = ToolRecords::default();
        for (id, tool, arguments, result) in calls {
            records.observe(&json!({ "role": "assistant", "content": [
                { "type": "tool-call", "toolCallId": id, "toolName": tool, "args": arguments }
            ]}));
            records.observe(&json!({ "role": "tool", "content": [
                { "type": "tool-result", "toolCallId": id, "result": "raw", "experimental_content": [
                    { "type": "text", "text": result }, { "type": "image", "data": "AA==" }
                ]}
            ]}));
        }
        records
    }

    fn call(kind: u32, body: &[u8], id: &str) -> Vec<u8> {
        message(&[bytes(kind, body), text(57, id)])
    }

    fn described(step: &[u8], records: &ToolRecords) -> SavedToolCall {
        describe(
            &Message::parse(step).unwrap(),
            records,
            &mut TodoBoard::default(),
        )
    }

    #[test]
    fn model_tools_take_the_names_and_keys_of_a_live_session() {
        for (kind, tool, arguments, name, input) in [
            (
                1,
                "Shell",
                json!({ "command": "ls" }),
                "Bash",
                json!({ "command": "ls" }),
            ),
            (
                12,
                "StrReplace",
                json!({ "path": "a.rs", "old_string": "a", "new_string": "b" }),
                "Edit",
                json!({ "file_path": "a.rs", "old_string": "a", "new_string": "b" }),
            ),
            (
                12,
                "Write",
                json!({ "path": "a.rs", "contents": "x" }),
                "Write",
                json!({ "file_path": "a.rs", "content": "x" }),
            ),
            (
                12,
                "ApplyPatch",
                json!("*** Begin"),
                "ApplyPatch",
                json!({ "patch_text": "*** Begin" }),
            ),
            (
                4,
                "Glob",
                json!({ "glob_pattern": "*.rs", "target_directory": "/r" }),
                "Glob",
                json!({ "pattern": "*.rs", "path": "/r" }),
            ),
            (
                5,
                "rg",
                json!({ "pattern": "x" }),
                "Search",
                json!({ "pattern": "x" }),
            ),
            (
                18,
                "WebSearch",
                json!({ "search_term": "x" }),
                "WebSearch",
                json!({ "query": "x" }),
            ),
            (
                19,
                "Task",
                json!({ "prompt": "go" }),
                "Agent",
                json!({ "prompt": "go" }),
            ),
            (
                42,
                "AwaitShell",
                json!({ "shell_id": 1 }),
                "AwaitShell",
                json!({ "shell_id": 1 }),
            ),
        ] {
            let records = records(&[("t1", tool, arguments, "done")]);
            assert_eq!(
                described(&call(kind, &[], "t1"), &records),
                SavedToolCall {
                    id: Some("t1".into()),
                    name: name.into(),
                    input,
                    result: Some("done".into()),
                },
                "{tool}"
            );
        }
    }

    #[test]
    fn mcp_calls_are_named_by_the_step_whatever_the_model_called_them() {
        let step = call(
            15,
            &message(&[bytes(
                1,
                &message(&[text(4, "probe-server"), text(5, "echo")]),
            )]),
            "t1",
        );
        for (tool, arguments) in [
            ("mcp_probe-server_echo", json!({ "text": "hi" })),
            (
                "CallDynamicTool",
                json!({ "namespace": "probe-server", "toolName": "echo", "arguments": { "text": "hi" } }),
            ),
        ] {
            let call = described(&step, &records(&[("t1", tool, arguments, "hi")]));
            assert_eq!(call.name, "mcp__probe-server__echo");
            assert_eq!(
                call.input,
                json!({ "server": "probe-server", "tool": "echo", "arguments": { "text": "hi" } })
            );
        }
    }

    #[test]
    fn cursors_own_tools_come_out_of_the_dynamic_wrapper() {
        let arguments = json!({
            "namespace": "cursor", "toolName": "Task", "arguments": { "prompt": "go" }
        });
        let records = records(&[("t1", "CallDynamicTool", arguments, "done")]);
        let call = described(&call(19, &[], "t1"), &records);
        assert_eq!(call.name, "Agent");
        assert_eq!(call.input, json!({ "prompt": "go" }));
    }

    #[test]
    fn partial_todo_updates_become_the_whole_list() {
        let records = records(&[
            (
                "t1",
                "TodoWrite",
                json!({ "merge": false, "todos": [
                    { "id": "1", "content": "First", "status": "in_progress" },
                    { "id": "2", "content": "Second", "status": "pending" }
                ]}),
                "ok",
            ),
            (
                "t2",
                "TodoWrite",
                json!({ "merge": true, "todos": [{ "id": "1", "status": "completed" }] }),
                "ok",
            ),
        ]);
        let mut todos = TodoBoard::default();
        let mut list = |id: &str| {
            let step = call(9, &[], id);
            let call = describe(&Message::parse(&step).unwrap(), &records, &mut todos);
            assert_eq!(call.name, "TodoWrite");
            call.input["todos"]
                .as_array()
                .unwrap()
                .iter()
                .map(|todo| format!("{} {}", todo["content"], todo["status"]))
                .collect::<Vec<_>>()
        };
        assert_eq!(
            list("t1"),
            [r#""First" "in_progress""#, r#""Second" "pending""#]
        );
        assert_eq!(
            list("t2"),
            [r#""First" "completed""#, r#""Second" "pending""#]
        );
    }

    #[test]
    fn a_call_without_its_messages_keeps_what_the_step_says() {
        let shell = message(&[bytes(1, &message(&[text(1, "make")]))]);
        assert_eq!(
            described(&call(1, &shell, "gone"), &ToolRecords::default()),
            SavedToolCall {
                id: Some("gone".into()),
                name: "Bash".into(),
                input: json!({ "command": "make" }),
                result: None,
            }
        );
        assert_eq!(
            described(&call(999, &[], "gone"), &ToolRecords::default()).name,
            "tool"
        );
    }

    #[test]
    fn a_result_saved_again_shorter_keeps_its_first_text() {
        let mut records = records(&[("t1", "Read", json!({ "path": "a" }), "whole file")]);
        records.observe(&json!({ "role": "tool", "content": [
            { "type": "tool-result", "toolCallId": "t1", "result": "[cleared]" }
        ]}));
        assert_eq!(
            described(&call(8, &[], "t1"), &records).result.as_deref(),
            Some("whole file")
        );
    }
}
