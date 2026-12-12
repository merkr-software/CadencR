use serde_json::{json, Value};

pub(super) fn schema(target_session_description: &str) -> Value {
    json!({
        "type": "object",
        "properties": {
            "target_session_id": {
                "type": "number",
                "description": target_session_description
            },
            "message": {
                "type": "string",
                "description": "Message to deliver."
            },
            "message_uuid": {
                "type": "string",
                "description": "Reuse one UUID to retry the same logical message."
            },
            "delivery": {
                "type": "string",
                "enum": ["steer_current_turn", "next_turn", "reject_if_active"],
                "default": "steer_current_turn",
                "description": "steer_current_turn injects into an active turn; next_turn is the only queueing mode; reject_if_active fails when busy."
            },
            "reply": {
                "type": "string",
                "enum": ["none", "on_turn_end"],
                "default": "none",
                "description": "With on_turn_end, receive one automatic <cadencr-reply> after background work and scheduled wakes settle. A new prompt or two-hour limit can close it with status=waiting and partial text. Wait for the reply and never poll."
            },
            "source_note": {
                "type": "string",
                "description": "Provenance note recorded with the message."
            },
            "link_to_current_session": {
                "type": "boolean",
                "description": "Create a messaged session link from your session (default true)."
            }
        },
        "required": ["target_session_id", "message"]
    })
}
