//! Cursor todos → Cadencr's TodoWrite shape and standard ACP `plan` updates.
//!
//! Cursor sends either the todos it changed, merged by `id`, or a list that
//! replaces the previous one (`merge: false`). Only `cursor/update_todos`, sent
//! once the native `updateTodos` call completes, says which: the connector
//! keeps each session's full list from it, so every update the host sees is
//! the whole list in canonical statuses.

use serde_json::{json, Map, Value};

/// One session's todo list as Cursor last described it, in first-seen order.
#[derive(Debug, Default)]
pub struct TodoBoard(Vec<Value>);

impl TodoBoard {
    /// Apply Cursor's `todos` and return `params` with `todos` replaced by the
    /// full list. They are merged by `id` (todos without one are appended),
    /// unless `merge: false` starts a new list.
    pub fn apply(&mut self, params: &Value) -> Value {
        let starts_list = params.get("merge") == Some(&Value::Bool(false));
        self.update(params, starts_list)
    }

    fn update(&mut self, params: &Value, starts_list: bool) -> Value {
        let mut merged = params.clone();
        let Some(todos) = params.get("todos").and_then(Value::as_array) else {
            return merged;
        };
        if starts_list {
            self.0.clear();
        }
        for todo in todos {
            let id = todo.get("id").and_then(Value::as_str);
            let known = id.and_then(|id| {
                self.0
                    .iter_mut()
                    .find(|kept| kept.get("id").and_then(Value::as_str) == Some(id))
            });
            match known {
                Some(kept) => merge_todo(kept, todo),
                None => self.0.push(todo.clone()),
            }
        }
        merged["todos"] = Value::Array(self.0.clone());
        merged
    }

    /// Rewrite a native `TodoWrite` call that `session/load` replays to the
    /// full list in Cadencr's TodoWrite shape, which restores the list later
    /// merges build on. A replayed call has no `merge` flag: see
    /// [`created_together`].
    pub fn replay_tool_input(&mut self, update: &mut Map<String, Value>) {
        for key in ["rawInput", "toolInput"] {
            let Some(input) = update.get_mut(key) else {
                continue;
            };
            if input.get("todos").is_some_and(Value::is_array) {
                let merged = self.update(input, created_together(input));
                input["todos"] = Value::Array(normalized_todos(&merged));
            }
        }
    }
}

/// A model's own call may name only what changes, such as the status.
fn merge_todo(kept: &mut Value, todo: &Value) {
    match (kept.as_object_mut(), todo.as_object()) {
        (Some(kept), Some(changes)) => kept.extend(changes.clone()),
        _ => *kept = todo.clone(),
    }
}

/// Whether every todo of a native call was created by that call (`createdAt`
/// equals `updatedAt`), as in a new list: a merge updates older todos, which
/// keep their creation time.
fn created_together(input: &Value) -> bool {
    let todos = input.get("todos").and_then(Value::as_array);
    todos.is_some_and(|todos| {
        !todos.is_empty()
            && todos.iter().all(|todo| {
                let created = todo.get("createdAt");
                created.is_some() && created == todo.get("updatedAt")
            })
    })
}

/// Cadencr's TodoWrite-shaped todos (`content`, `status`, `activeForm`),
/// carried by `cursor/create_plan` input.
pub fn normalized_todos(params: &Value) -> Vec<Value> {
    todo_items(params)
        .map(|(todo, content, raw_status)| {
            json!({
                "content": content,
                "status": canonical_status(raw_status),
                "activeForm": content,
                "cursorTodoId": todo.get("id"),
                "cursorStatus": raw_status,
            })
        })
        .collect()
}

/// The `plan` update (`entries: [{content, priority, status}]`). Cursor's ids
/// and raw statuses ride along in each entry's `_meta`.
pub fn plan_update(params: &Value) -> Value {
    let entries: Vec<Value> = todo_items(params)
        .map(|(todo, content, raw_status)| {
            json!({
                "content": content,
                "priority": "medium",
                "status": canonical_status(raw_status),
                "_meta": { "cursorTodoId": todo.get("id"), "cursorStatus": raw_status },
            })
        })
        .collect();
    json!({ "sessionUpdate": "plan", "entries": entries })
}

fn todo_items(params: &Value) -> impl Iterator<Item = (&Value, &str, &str)> {
    params
        .get("todos")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .map(|todo| {
            let content = todo.get("content").and_then(Value::as_str).unwrap_or("");
            let status = todo
                .get("status")
                .and_then(Value::as_str)
                .unwrap_or("pending");
            (todo, content, status)
        })
}

/// Keep cancelled distinct from completed so progress counts do not treat
/// abandoned todos as done; unknown statuses read as pending. Accepts both
/// `completed` and the native tool's `TODO_STATUS_COMPLETED`.
fn canonical_status(raw: &str) -> &'static str {
    let status = raw.strip_prefix("TODO_STATUS_").unwrap_or(raw);
    if status.eq_ignore_ascii_case("in_progress") {
        "in_progress"
    } else if status.eq_ignore_ascii_case("completed") {
        "completed"
    } else {
        "pending"
    }
}

#[cfg(test)]
mod tests {
    use super::{normalized_todos, plan_update, TodoBoard};
    use serde_json::{json, Value};

    #[test]
    fn replayed_calls_merge_into_the_full_list_with_canonical_statuses() {
        let mut board = TodoBoard::default();
        let first = json!({
            "rawInput": { "_toolName": "updateTodos", "todos": [
                { "id": "a", "content": "Create", "status": "TODO_STATUS_IN_PROGRESS",
                  "createdAt": "1", "updatedAt": "1" },
                { "id": "b", "content": "Verify", "status": "TODO_STATUS_PENDING",
                  "createdAt": "1", "updatedAt": "1" }
            ] }
        });
        let mut update = first.as_object().unwrap().clone();
        board.replay_tool_input(&mut update);
        assert_eq!(update["rawInput"]["todos"][0]["status"], "in_progress");
        assert_eq!(update["rawInput"]["_toolName"], "updateTodos");

        // Cursor sends only the todo it changed.
        let later = json!({
            "rawInput": { "todos": [
                { "id": "a", "content": "Create", "status": "TODO_STATUS_COMPLETED",
                  "createdAt": "1", "updatedAt": "2" }
            ] }
        });
        let mut update = later.as_object().unwrap().clone();
        board.replay_tool_input(&mut update);
        let todos = update["rawInput"]["todos"].as_array().unwrap();
        let statuses: Vec<&Value> = todos.iter().map(|todo| &todo["status"]).collect();
        assert_eq!(statuses, [&json!("completed"), &json!("pending")]);
        assert_eq!(todos[0]["cursorStatus"], "TODO_STATUS_COMPLETED");
        assert_eq!(todos[1]["content"], "Verify");

        let next_list = json!({
            "rawInput": { "todos": [
                { "id": "c", "content": "Ship", "status": "TODO_STATUS_PENDING",
                  "createdAt": "3", "updatedAt": "3" }
            ] }
        });
        let mut update = next_list.as_object().unwrap().clone();
        board.replay_tool_input(&mut update);
        let todos = update["rawInput"]["todos"].as_array().unwrap();
        assert_eq!(todos.len(), 1);
        assert_eq!(todos[0]["content"], "Ship");
    }

    #[test]
    fn a_new_list_replaces_the_previous_one() {
        let mut board = TodoBoard::default();
        board.apply(&json!({ "merge": false, "todos": [
            { "id": "alpha", "content": "Alpha", "status": "completed" },
            { "id": "beta", "content": "Beta", "status": "completed" }
        ] }));
        let merged = board.apply(&json!({ "merge": true, "todos": [
            { "id": "gamma", "content": "Gamma", "status": "pending" }
        ] }));
        assert_eq!(merged["todos"].as_array().unwrap().len(), 3);
        let replaced = board.apply(&json!({ "merge": false, "todos": [
            { "id": "delta", "content": "Delta", "status": "pending" }
        ] }));
        let todos = replaced["todos"].as_array().unwrap();
        assert_eq!(todos.len(), 1);
        assert_eq!(todos[0]["id"], "delta");
    }

    #[test]
    fn plan_updates_carry_the_merged_list() {
        let mut board = TodoBoard::default();
        board.apply(&json!({ "todos": [
            { "id": "1", "content": "One", "status": "completed" },
            { "id": "2", "content": "Two", "status": "in_progress" }
        ] }));
        let update = plan_update(&board.apply(&json!({ "todos": [
            { "id": "2", "content": "Two", "status": "completed" }
        ] })));
        let entries = update["entries"].as_array().unwrap();
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[1]["status"], "completed");
    }

    #[test]
    fn todos_become_a_standard_plan_update() {
        let params = json!({
            "toolCallId": "todo-1",
            "todos": [
                { "id": "1", "content": "Ship", "status": "in_progress" },
                { "id": "2", "content": "Drop", "status": "cancelled" },
                { "id": "3", "content": "Done", "status": "completed" }
            ]
        });
        let update = plan_update(&params);
        assert_eq!(update["sessionUpdate"], "plan");
        assert_eq!(update["entries"][0]["status"], "in_progress");
        assert_eq!(update["entries"][1]["status"], "pending");
        assert_eq!(update["entries"][1]["_meta"]["cursorStatus"], "cancelled");
        assert_eq!(update["entries"][2]["priority"], "medium");
        let todos = normalized_todos(&params);
        assert_eq!(todos[0]["activeForm"], "Ship");
        assert_eq!(todos[1]["cursorTodoId"], "2");
        assert!(plan_update(&json!({}))["entries"]
            .as_array()
            .unwrap()
            .is_empty());
    }
}
