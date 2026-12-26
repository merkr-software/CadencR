//! The files a tool call writes, read from its canonical name and input.
//!
//! Adapters normalize tool names and most input keys, but a patch, a plain
//! edit and an ACP deletion still name their files differently. This is the
//! one place that knows those shapes, so no caller parses a payload.

use serde_json::Value;

/// Every canonical tool name whose call writes, removes or moves files. Wider
/// than [`super::is_file_change_tool_name`], which says which calls carry a
/// diff the transcript draws.
pub const FILE_WRITING_TOOL_NAMES: [&str; 8] = [
    "Write",
    "Edit",
    "MultiEdit",
    "NotebookEdit",
    "ApplyPatch",
    "apply_patch",
    "Delete",
    "Move",
];

const PATCH_KEYS: [&str; 4] = ["patch_text", "patchText", "patch", "input"];
const PATH_KEYS: [&str; 5] = [
    "file_path",
    "filePath",
    "notebook_path",
    "path",
    "target_file",
];
const MOVE_FROM_KEYS: [&str; 6] = [
    "source",
    "source_path",
    "sourcePath",
    "from",
    "old_path",
    "oldPath",
];
const MOVE_TO_KEYS: [&str; 6] = [
    "destination",
    "destination_path",
    "destinationPath",
    "to",
    "new_path",
    "newPath",
];

/// A file a tool call wrote, spelled as the call spelled it: absolute, or
/// relative to the agent's directory.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WrittenPath {
    pub path: String,
    /// The call removed the file, or moved it away from `path`.
    pub removed: bool,
}

impl WrittenPath {
    fn written(path: impl Into<String>) -> Self {
        Self {
            path: path.into(),
            removed: false,
        }
    }

    fn removed(path: impl Into<String>) -> Self {
        Self {
            path: path.into(),
            removed: true,
        }
    }
}

/// The files a call of `tool_name` with `input` writes, in the call's order.
/// Empty for a tool that writes none, an input that names none, and a call its
/// runtime reports as failed or declined.
pub fn written_paths(tool_name: &str, input: &Value) -> Vec<WrittenPath> {
    if !FILE_WRITING_TOOL_NAMES.contains(&tool_name) || was_not_applied(input) {
        return Vec::new();
    }
    match tool_name {
        "ApplyPatch" | "apply_patch" => match text(input, &PATCH_KEYS) {
            Some(patch) => patched_paths(patch),
            None => named_paths(input).map(WrittenPath::written).collect(),
        },
        "Delete" => named_paths(input).map(WrittenPath::removed).collect(),
        "Move" => moved_paths(input),
        _ => named_paths(input).map(WrittenPath::written).collect(),
    }
}

/// Some runtimes keep the call's outcome in its input instead of reporting an
/// error result.
fn was_not_applied(input: &Value) -> bool {
    matches!(
        input.get("status").and_then(Value::as_str),
        Some("failed" | "declined")
    )
}

fn text<'a>(input: &'a Value, keys: &[&str]) -> Option<&'a str> {
    keys.iter()
        .filter_map(|key| input.get(key).and_then(Value::as_str))
        .find(|value| !value.trim().is_empty())
}

/// The path the input names, else the locations an ACP agent attached.
fn named_paths(input: &Value) -> impl Iterator<Item = &str> {
    let named = text(input, &PATH_KEYS);
    let locations = named.is_none().then(|| locations(input));
    named.into_iter().chain(locations.into_iter().flatten())
}

fn locations(input: &Value) -> impl Iterator<Item = &str> {
    input
        .get("locations")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|location| location.get("path").and_then(Value::as_str))
        .filter(|path| !path.trim().is_empty())
}

/// ACP lists the source first, and copies it to `path`.
fn moved_paths(input: &Value) -> Vec<WrittenPath> {
    let mut listed = locations(input);
    let first = listed.next();
    let from = text(input, &MOVE_FROM_KEYS)
        .or_else(|| text(input, &PATH_KEYS))
        .or(first);
    let to = text(input, &MOVE_TO_KEYS).or_else(|| listed.next());
    from.map(WrittenPath::removed)
        .into_iter()
        .chain(to.map(WrittenPath::written))
        .collect()
}

/// The files named by the headers of an `*** Begin Patch` text. Content lines
/// carry a `+`, `-` or space prefix, so none can pass for a header.
fn patched_paths(patch: &str) -> Vec<WrittenPath> {
    let mut paths: Vec<WrittenPath> = Vec::new();
    for line in patch.lines() {
        if line == "*** End Patch" {
            break;
        }
        if let Some(path) = line
            .strip_prefix("*** Add File: ")
            .or_else(|| line.strip_prefix("*** Update File: "))
        {
            paths.push(WrittenPath::written(path));
        } else if let Some(path) = line.strip_prefix("*** Delete File: ") {
            paths.push(WrittenPath::removed(path));
        } else if let Some(path) = line.strip_prefix("*** Move to: ") {
            if let Some(source) = paths.last_mut() {
                source.removed = true;
            }
            paths.push(WrittenPath::written(path));
        }
    }
    paths
}

#[cfg(test)]
mod tests {
    use super::{written_paths, WrittenPath};
    use serde_json::{json, Value};

    /// `path` for a written file, `-path` for a removed one.
    fn paths(tool: &str, input: Value) -> Vec<String> {
        written_paths(tool, &input)
            .into_iter()
            .map(|WrittenPath { path, removed }| if removed { format!("-{path}") } else { path })
            .collect()
    }

    #[test]
    fn every_edit_tool_names_its_file() {
        for (tool, input) in [
            ("Write", json!({ "file_path": "/r/a.rs", "content": "x" })),
            (
                "Edit",
                json!({ "file_path": "/r/a.rs", "old_string": "a", "new_string": "b" }),
            ),
            ("MultiEdit", json!({ "file_path": "/r/a.rs", "edits": [] })),
            ("NotebookEdit", json!({ "notebook_path": "/r/a.rs" })),
            ("Edit", json!({ "path": "/r/a.rs" })),
            ("ApplyPatch", json!({ "file_path": "/r/a.rs" })),
            ("Edit", json!({ "locations": [{ "path": "/r/a.rs" }] })),
        ] {
            assert_eq!(paths(tool, input.clone()), ["/r/a.rs"], "{tool} {input}");
        }
        assert_eq!(paths("Delete", json!({ "path": "a.rs" })), ["-a.rs"]);
    }

    #[test]
    fn a_patch_names_each_file_and_both_sides_of_a_move() {
        let patch = "*** Begin Patch\n*** Add File: new.rs\n+*** Delete File: quoted.rs\n\
                     *** Update File: old.rs\n*** Move to: moved.rs\n@@\n-a\n+b\n\
                     *** Update File: kept.rs\n@@\n-a\n+b\n*** Delete File: gone.rs\n*** End Patch";
        for (tool, key) in [("ApplyPatch", "patch_text"), ("apply_patch", "input")] {
            assert_eq!(
                paths(tool, json!({ key: patch })),
                ["new.rs", "-old.rs", "moved.rs", "kept.rs", "-gone.rs"]
            );
        }
    }

    #[test]
    fn a_move_reports_both_sides_whatever_names_them() {
        for input in [
            json!({ "source": "a", "destination": "b" }),
            json!({ "path": "a", "new_path": "b" }),
            json!({ "locations": [{ "path": "a" }, { "path": "b" }] }),
            json!({ "path": "a", "locations": [{ "path": "a" }, { "path": "b" }] }),
        ] {
            assert_eq!(paths("Move", input.clone()), ["-a", "b"], "{input}");
        }
    }

    #[test]
    fn a_call_that_wrote_nothing_names_nothing() {
        let patch = "*** Begin Patch\n*** Add File: a\n+x\n*** End Patch";
        for status in ["failed", "declined"] {
            let input = json!({ "patch_text": patch, "status": status });
            assert!(paths("ApplyPatch", input).is_empty(), "{status}");
        }
        assert!(paths("Read", json!({ "file_path": "a" })).is_empty());
        assert!(paths("Write", json!({})).is_empty());
        assert!(paths("Write", Value::Null).is_empty());
    }
}
