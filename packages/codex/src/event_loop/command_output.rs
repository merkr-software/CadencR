//! Command output Codex streams as deltas, attached to the command's
//! completed item when Codex leaves it out.

use std::collections::HashMap;

pub(super) fn enrich_command_output(
    method: &str,
    params: &mut serde_json::Value,
    command_outputs: &mut HashMap<String, String>,
) {
    match method {
        "item/commandExecution/outputDelta" | "command/exec/outputDelta" => {
            let Some(item_id) = params.get("itemId").and_then(serde_json::Value::as_str) else {
                return;
            };
            let delta = params
                .get("delta")
                .or_else(|| params.get("message"))
                .and_then(serde_json::Value::as_str)
                .unwrap_or("");
            let output = command_outputs.entry(item_id.to_string()).or_default();
            // Keep the completion fallback, but do not clone the growing output
            // into every delta: that makes large command streams quadratic.
            output.push_str(delta);
        }
        "item/completed" => enrich_completed_command(params, command_outputs),
        _ => {}
    }
}

fn enrich_completed_command(
    params: &mut serde_json::Value,
    command_outputs: &mut HashMap<String, String>,
) {
    let Some(item) = params
        .get_mut("item")
        .and_then(serde_json::Value::as_object_mut)
    else {
        return;
    };
    if item.get("type").and_then(serde_json::Value::as_str) != Some("commandExecution") {
        return;
    }
    let Some(item_id) = item
        .get("id")
        .and_then(serde_json::Value::as_str)
        .map(ToOwned::to_owned)
    else {
        return;
    };
    if !item.contains_key("aggregatedOutput") {
        if let Some(output) = command_outputs.get(&item_id) {
            item.insert(
                "aggregatedOutput".to_string(),
                serde_json::Value::String(output.clone()),
            );
        }
    }
    command_outputs.remove(&item_id);
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use serde_json::json;

    use super::enrich_command_output;

    #[test]
    fn command_output_deltas_are_attached_to_completed_command() {
        let mut outputs = HashMap::new();
        let mut first = json!({ "itemId": "cmd_1", "delta": "hello " });
        let mut second = json!({ "itemId": "cmd_1", "delta": "world" });
        enrich_command_output(
            "item/commandExecution/outputDelta",
            &mut first,
            &mut outputs,
        );
        enrich_command_output(
            "item/commandExecution/outputDelta",
            &mut second,
            &mut outputs,
        );

        assert!(first.get("aggregatedOutput").is_none());
        assert!(second.get("aggregatedOutput").is_none());

        let mut completed = json!({
            "item": {
                "type": "commandExecution",
                "id": "cmd_1",
                "command": "echo hello"
            }
        });
        enrich_command_output("item/completed", &mut completed, &mut outputs);

        assert_eq!(completed["item"]["aggregatedOutput"], json!("hello world"));
        assert!(outputs.is_empty());
    }
}
