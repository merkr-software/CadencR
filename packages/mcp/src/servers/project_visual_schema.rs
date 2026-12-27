//! The visual tools: show a versioned HTML visual in the conversation, change
//! it with small replacements, read it back. Follow-up change requests arrive
//! as plain messages without the `/cadencr:visualize` text, so each
//! description carries the rule on its own: create once, then edit.

use serde_json::{json, Value};

use cadencr_conversations::visual_artifacts::{MAX_EDITS, MAX_HTML_BYTES, MAX_TITLE_CHARS};

pub(super) const VISUAL_TOOL_NAMES: [&str; 3] = [
    "project_visual_create",
    "project_visual_edit",
    "project_visual_read",
];

pub(super) fn description(name: &str) -> &'static str {
    match name {
        "project_visual_create" => "Show the user an HTML visual inline in this conversation, where this call appears (sandboxed, offline, with CadencR's visual kit and theme). Create it once: for any change, call project_visual_edit; never re-create it or paste its HTML. Then say in a sentence or two what it shows.",
        "project_visual_edit" => "Make every requested change to a visual from project_visual_create: old_text/new_text replacements applied in order to base_version (from your last create or edit). Send the smallest unique replacements; never re-create the visual or paste its HTML. Any failure saves nothing. After compaction, or unsure of the HTML, call project_visual_read.",
        "project_visual_read" => "Return a visual's title, HTML (latest unless `version`) and latest_version.",
        _ => "Show an HTML visual.",
    }
}

pub(super) fn schema(name: &str) -> Value {
    let visual_id = json!({ "type": "integer", "description": "From project_visual_create." });
    match name {
        "project_visual_create" => json!({
            "type": "object",
            "properties": {
                "title": { "type": "string", "description": format!("At most {MAX_TITLE_CHARS} characters.") },
                "html": {
                    "type": "string",
                    "description": format!("HTML fragment, at most {} KiB, all inline.", MAX_HTML_BYTES / 1024)
                }
            },
            "required": ["title", "html"]
        }),
        "project_visual_edit" => json!({
            "type": "object",
            "properties": {
                "visual_id": visual_id,
                "base_version": { "type": "integer", "description": "Version the edits apply to." },
                "edits": {
                    "type": "array",
                    "description": format!("1 to {MAX_EDITS}, applied in order."),
                    "items": {
                        "type": "object",
                        "properties": {
                            "old_text": { "type": "string", "description": "Exact text, occurring once." },
                            "new_text": { "type": "string" }
                        },
                        "required": ["old_text", "new_text"]
                    }
                },
                "title": { "type": "string", "description": "New title; omit to keep." }
            },
            "required": ["visual_id", "base_version", "edits"]
        }),
        "project_visual_read" => json!({
            "type": "object",
            "properties": {
                "visual_id": visual_id,
                "version": { "type": "integer", "description": "Omit for the latest." }
            },
            "required": ["visual_id"]
        }),
        _ => json!({ "type": "object", "properties": {} }),
    }
}

#[cfg(test)]
mod tests {
    use super::{description, schema, VISUAL_TOOL_NAMES};

    #[test]
    fn each_description_carries_the_create_once_then_edit_rule() {
        let create = description("project_visual_create");
        for needle in [
            "Create it once",
            "for any change, call project_visual_edit",
            "never re-create it or paste its HTML",
            "a sentence or two",
        ] {
            assert!(create.contains(needle), "create: {needle}");
        }
        let edit = description("project_visual_edit");
        for needle in [
            "every requested change",
            "smallest unique replacements",
            "never re-create the visual or paste its HTML",
            "base_version",
            "Any failure saves nothing",
            "project_visual_read",
            "compaction",
        ] {
            assert!(edit.contains(needle), "edit: {needle}");
        }
        assert!(description("project_visual_read").contains("latest_version"));
    }

    #[test]
    fn schemas_require_the_contract_arguments() {
        let required = |name: &str| schema(name)["required"].clone();
        assert_eq!(
            required("project_visual_create"),
            serde_json::json!(["title", "html"])
        );
        assert_eq!(
            required("project_visual_edit"),
            serde_json::json!(["visual_id", "base_version", "edits"])
        );
        assert_eq!(
            required("project_visual_read"),
            serde_json::json!(["visual_id"])
        );
        let edits = &schema("project_visual_edit")["properties"]["edits"];
        assert_eq!(edits["type"], "array");
        let old_text = edits["items"]["properties"]["old_text"]["description"]
            .as_str()
            .unwrap();
        assert!(old_text.contains("occurring once"), "{old_text}");
        assert_eq!(
            edits["items"]["required"],
            serde_json::json!(["old_text", "new_text"])
        );
        for name in VISUAL_TOOL_NAMES {
            assert!(!description(name).is_empty(), "{name}");
        }
    }
}
