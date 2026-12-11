//! Tools that name a session of this machine by id, or one on another
//! machine of the mesh by `node` + its cross-machine uuid.

use serde_json::{json, Value};

/// `schema` with `node` and `uuid_key` added, and `id_key` no longer
/// required: one or the other names the session.
pub(super) fn on_any_machine(mut schema: Value, id_key: &str, uuid_key: &str) -> Value {
    schema["properties"]["node"] = json!({
        "type": "string",
        "description": "Another machine's id, with the session's uuid instead of its id."
    });
    schema["properties"][uuid_key] = json!({
        "type": "string",
        "description": uuid_description(uuid_key)
    });
    if let Some(required) = schema.get_mut("required").and_then(Value::as_array_mut) {
        required.retain(|key| key != id_key);
    }
    schema
}

fn uuid_description(uuid_key: &str) -> &'static str {
    if uuid_key == "target_session_uuid" {
        "Target's cross-machine uuid, with node (delivery: steer only)."
    } else {
        "Its uuid (a gate's from-session-uuid), with node."
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_uuid_stands_in_for_the_id() {
        let schema = json!({
            "type": "object",
            "properties": { "session_id": { "type": "number" }, "message": { "type": "string" } },
            "required": ["session_id", "message"]
        });
        let schema = on_any_machine(schema, "session_id", "session_uuid");
        assert_eq!(schema["required"], json!(["message"]));
        assert_eq!(schema["properties"]["node"]["type"], "string");
        assert_eq!(schema["properties"]["session_uuid"]["type"], "string");
        assert!(schema["properties"]["session_uuid"]["description"]
            .as_str()
            .is_some_and(|text| text.contains("with node")));
    }
}
