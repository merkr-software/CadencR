use serde_json::Value;

pub fn extract_permission_preview(input: &Value) -> Option<String> {
    preview_from_object(input)
        .or_else(|| {
            input
                .get("always")
                .and_then(Value::as_array)
                .and_then(|items| items.iter().find_map(Value::as_str))
                .map(ToOwned::to_owned)
        })
        .or_else(|| {
            input
                .get("patterns")
                .and_then(Value::as_array)
                .and_then(|patterns| patterns.iter().find_map(Value::as_str))
                .map(ToOwned::to_owned)
        })
}

fn preview_from_object(input: &Value) -> Option<String> {
    preview_direct_value(input).or_else(|| {
        [
            "args",
            "arguments",
            "params",
            "metadata",
            "toolInput",
            "rawInput",
        ]
        .iter()
        .find_map(|key| input.get(*key).and_then(preview_from_object))
    })
}

fn preview_direct_value(input: &Value) -> Option<String> {
    [
        "command",
        "cmd",
        "script",
        "file_path",
        "filepath",
        "path",
        "filePath",
        "directory",
        "dir",
        "cwd",
        "target",
        "destination",
        "source",
        "url",
    ]
    .iter()
    .find_map(|key| preview_value(input.get(*key)))
}

fn preview_value(value: Option<&Value>) -> Option<String> {
    match value? {
        Value::String(text) if !text.is_empty() => Some(text.clone()),
        Value::Array(parts) => {
            let joined = parts
                .iter()
                .filter_map(Value::as_str)
                .collect::<Vec<_>>()
                .join(" ");
            (!joined.is_empty()).then_some(joined)
        }
        _ => None,
    }
}
