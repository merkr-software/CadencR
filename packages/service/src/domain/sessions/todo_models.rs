//! The agent's todo list as the sidebar reads it.

use serde::Serialize;
use serde_json::Value;
use utoipa::ToSchema;

/// How many of the agent's todos are done, out of the whole list.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ToSchema)]
pub struct TodoProgress {
    pub done: i64,
    pub total: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum TodoStatus {
    /// Also what a status the agent made up reads as.
    Pending,
    InProgress,
    Completed,
}

/// One line of the agent's todo list.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct TodoEntry {
    pub content: String,
    /// How the agent words it while it works on it ("Running the tests").
    pub active_form: Option<String>,
    pub status: TodoStatus,
}

impl TodoEntry {
    /// From an item as the agent's tools wrote it, whatever is missing.
    pub fn from_tool_item(item: &Value) -> Self {
        let text = |key: &str| {
            item.get(key)
                .and_then(Value::as_str)
                .filter(|text| !text.trim().is_empty())
                .map(str::to_owned)
        };
        Self {
            content: text("content").unwrap_or_default(),
            active_form: text("activeForm"),
            status: match item.get("status").and_then(Value::as_str) {
                Some("completed") => TodoStatus::Completed,
                Some("in_progress") => TodoStatus::InProgress,
                _ => TodoStatus::Pending,
            },
        }
    }
}

/// What a sidebar row's details add to its summary.
#[derive(Debug, Serialize, ToSchema)]
pub struct FeatureRowDetailsResponse {
    /// The last text the agent wrote, thinking and tool calls left out: plain
    /// text, longer than the row's preview.
    pub agent_message: Option<String>,
    /// The start of the last message the user wrote, as they typed it.
    pub user_message: Option<String>,
    /// The todo list its agents touched last; empty when they never wrote one.
    pub todos: Vec<TodoEntry>,
}
