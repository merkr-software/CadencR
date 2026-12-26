//! Input of the bulk session reads, shared by the project and workspace
//! servers.

use serde_json::{json, Value};

use crate::domain::mcp::tools::helpers::MAX_SESSION_IDS;

pub(super) fn session_ids_property() -> Value {
    json!({
        "type": "array",
        "items": { "type": "number" },
        "description": format!("Up to {MAX_SESSION_IDS} session ids.")
    })
}

pub(super) fn schema() -> Value {
    json!({
        "type": "object",
        "properties": { "session_ids": session_ids_property() },
        "required": ["session_ids"]
    })
}
