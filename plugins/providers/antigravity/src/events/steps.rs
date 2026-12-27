//! agy's `update_steps` tool (1.5.16+) → CadencR's `TodoWrite` input, which
//! the composer's todo list and the sidebar's count read.
//!
//! Every call carries the whole list: `steps: [{title, status}]`, with status
//! `pending`, `in_progress`, `done`, `skipped` or `failed`.

use serde_json::{json, Map, Value};

pub(super) const TOOL_NAME: &str = "update_steps";

/// Add the `todos` CadencR reads beside the native `steps`.
pub(super) fn fill_todos(input: &mut Map<String, Value>) {
    let Some(steps) = input.get("steps").and_then(Value::as_array) else {
        return;
    };
    let todos = steps.iter().map(todo).collect();
    input.insert("todos".to_owned(), Value::Array(todos));
}

fn todo(step: &Value) -> Value {
    let title = step["title"].as_str().unwrap_or_default();
    // A skipped or failed step stays open: progress only counts finished work.
    let status = match step["status"].as_str() {
        Some("done") => "completed",
        Some("in_progress") => "in_progress",
        _ => "pending",
    };
    json!({"content": title, "status": status, "activeForm": title})
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::super::tools::normalize_update;

    /// Frames as `agy 1.6.3` sends them.
    #[test]
    fn update_steps_becomes_the_todo_list() {
        for kind in ["tool_call", "tool_call_update"] {
            let steps = json!([
                {"status":"done","title":"Read"},
                {"status":"in_progress","title":"Count"},
                {"status":"pending","title":"Report"},
                {"status":"skipped","title":"Publish"},
                {"status":"failed","title":"Notify"}
            ]);
            let mut call = json!({
                "sessionUpdate":kind,"toolCallId":"s","name":"update_steps","kind":"other",
                "title":"Run update_steps","status":"in_progress",
                "args":{"steps":steps},"rawInput":{"steps":steps}
            });
            normalize_update(&mut call, &[]);
            assert_eq!(call["name"], "TodoWrite");
            assert_eq!(call["rawInput"]["steps"], steps);
            let todos = call["rawInput"]["todos"].as_array().unwrap();
            let statuses: Vec<_> = todos.iter().map(|todo| &todo["status"]).collect();
            assert_eq!(
                statuses,
                ["completed", "in_progress", "pending", "pending", "pending"]
            );
            assert_eq!(todos[1]["content"], "Count");
            assert_eq!(todos[1]["activeForm"], "Count");
        }
    }
}
