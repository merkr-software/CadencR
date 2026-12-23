//! Codex's `update_plan` tool, whose `turn/plan/updated` events feed the
//! composer's todo list and the sidebar's count.
//!
//! Codex offers it only when `tools.update_plan.enabled` is true (off by
//! default since openai/codex#41744), so Cadencr turns it on per thread.
//! Versions without the setting always offer the tool and ignore the key.

use serde_json::{json, Value};

/// The thread config's `tools` override, or `None` when the user's own
/// configuration already decides. `config/read` types `config.tools` and drops
/// `update_plan` from it: only the raw `layers` tell.
pub(super) fn thread_tools(config_read: &Value) -> Option<Value> {
    let decided = config_read
        .get("layers")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|layer| layer.pointer("/config/tools/update_plan/enabled"))
        .any(Value::is_boolean);
    (!decided).then(|| json!({ "update_plan": { "enabled": true } }))
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::thread_tools;

    #[test]
    fn the_todo_tool_is_on_unless_a_config_layer_decides() {
        let on = json!({ "update_plan": { "enabled": true } });
        // As codex-cli 0.180.0 answers: `config.tools` never shows the setting.
        let read = |tools| {
            json!({
                "config": { "tools": { "web_search": null } },
                "layers": [
                    { "name": { "type": "user" }, "config": { "tools": tools } },
                    { "name": { "type": "system" }, "config": {} },
                ],
            })
        };
        assert_eq!(thread_tools(&json!({ "config": {} })), Some(on.clone()));
        assert_eq!(thread_tools(&read(json!(null))), Some(on.clone()));
        assert_eq!(thread_tools(&read(json!({ "web_search": true }))), Some(on));
        for enabled in [true, false] {
            let tools = json!({ "update_plan": { "enabled": enabled } });
            assert_eq!(thread_tools(&read(tools)), None, "{enabled}");
        }
    }
}
