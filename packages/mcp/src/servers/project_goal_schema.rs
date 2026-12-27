//! `project_set_goal`: how an agent whose CLI gives it no goal tool sets one.

use rmcp::model::MetaObject;
use serde_json::{json, Value};

pub(super) const GOAL_TOOL: &str = "project_set_goal";

pub(super) const DESCRIPTION: &str = "Set this conversation's goal when the user asks for one (a todo list is not a goal) and you have no goal tool of your own. It starts when your turn ends and sends you back to work until a check finds it met: call it first, then end your turn. Call again to change it. Only the user can end one.";

/// Claude Code shows its agent the bare name of an MCP tool until it looks the
/// tool up. Asked for a goal, it then often starts working without one: this
/// keeps the description in sight. Other clients ignore it.
pub(super) fn always_loaded() -> MetaObject {
    let mut meta = MetaObject::new();
    meta.insert("anthropic/alwaysLoad".into(), json!(true));
    meta
}

pub(super) fn schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "objective": {
                "type": "string",
                "description": "What must be true once done, checkable from the conversation alone."
            }
        },
        "required": ["objective"]
    })
}
