//! The interactive UI tools: the `cadencr-ui` catalog on demand, and the
//! blocking ask that shows a widget and returns the user's answer.

use serde_json::{json, Value};

pub(super) fn description(name: &str) -> &'static str {
    match name {
        "project_get_ui_catalog" => "Return the `cadencr-ui` component catalog and spec format: native interactive UI CadencR renders in your replies (forms, decision pickers, triage checklists, sortable tables, small dashboards) whose answer comes back to you. Fetch it on demand, before writing a ```cadencr-ui block or calling project_ask_ui. No side effects.",
        "project_ask_ui" => "Show the user an interactive `cadencr-ui` widget and wait, inside this call, for their answer (up to 30 minutes). Returns {\"outcome\":\"submitted\",\"button\":…,\"values\":…} (`values` is the widget's whole state; `button` names the submit button pressed when there are several) or {\"outcome\":\"cancelled\",\"reason\":\"user\"|\"interrupted\"|\"timeout\"} (`user` also when the user sent a message instead, which you receive next). Use it when you need the answer before continuing this turn; otherwise write a ```cadencr-ui block in your reply and end the turn. Call project_get_ui_catalog first for the components and format. Only works inside a CadencR conversation, and only a person viewing this conversation in CadencR can answer: do not use it in a background or orchestrated child session nobody watches (the parent agent cannot answer it).",
        _ => "Show interactive UI to the user.",
    }
}

pub(super) fn schema(name: &str) -> Value {
    match name {
        "project_ask_ui" => json!({
            "type": "object",
            "properties": {
                "spec": {
                    "type": "object",
                    "description": "The json-render spec, exactly what a ```cadencr-ui block holds: { \"root\": \"<key>\", \"state\": { … }, \"elements\": { \"<key>\": { \"type\", \"props\", \"children\": [] } } }. At most 64 KiB serialized. Bind every answer into `state` with `$bindState`: the submission sends that state back as `values`. End it with a Button whose press runs `submit` (with `{ \"button\": \"<id>\" }` when there are several buttons, e.g. approve and reject)."
                },
                "title": {
                    "type": "string",
                    "description": "Optional short title of the question, at most 200 characters."
                }
            },
            "required": ["spec"]
        }),
        _ => json!({ "type": "object", "properties": {} }),
    }
}

#[cfg(test)]
mod tests {
    use super::{description, schema};

    #[test]
    fn ask_ui_requires_a_spec_and_documents_its_outcomes() {
        let ask = schema("project_ask_ui");
        assert_eq!(ask["required"], serde_json::json!(["spec"]));
        assert_eq!(ask["properties"]["spec"]["type"], "object");
        assert_eq!(ask["properties"]["title"]["type"], "string");
        let text = description("project_ask_ui");
        for needle in [
            "{\"outcome\":\"submitted\",\"button\":…,\"values\":…}",
            "\"cancelled\"",
            "interrupted",
            "project_get_ui_catalog",
            "only a person viewing this conversation in CadencR can answer",
            "the parent agent cannot answer it",
        ] {
            assert!(text.contains(needle), "{needle}");
        }
        let spec = ask["properties"]["spec"]["description"].as_str().unwrap();
        for needle in ["`submit`", "\"button\"", "$bindState", "`state`"] {
            assert!(spec.contains(needle), "{needle}");
        }
        for stale in ["`reply`", "includeState", "$template"] {
            assert!(!spec.contains(stale), "{stale}");
        }
    }

    #[test]
    fn the_catalog_tool_takes_no_input() {
        assert!(schema("project_get_ui_catalog")["properties"]
            .as_object()
            .unwrap()
            .is_empty());
        assert!(description("project_get_ui_catalog").contains("cadencr-ui"));
    }
}
