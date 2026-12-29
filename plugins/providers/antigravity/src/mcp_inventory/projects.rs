//! Fail-closed parsing of Antigravity `projects/*.json` records so local folder
//! references do not disable native MCP inventory verification.
use std::path::PathBuf;

use serde_json::{Map, Value};

pub(super) fn project_config_folders(config: &Value) -> Option<Vec<PathBuf>> {
    let obj = config.as_object()?;
    if obj.contains_key("mcpServers")
        || obj.contains_key("plugins")
        || obj.contains_key("extensions")
    {
        return None;
    }
    if obj
        .get("settings")
        .is_some_and(|v| v.as_object().is_none_or(|s| !s.is_empty()))
    {
        return None;
    }
    let resources = obj.get("projectResources")?.as_object()?;
    if resources.is_empty() {
        return Some(Vec::new());
    }
    if resources.len() != 1 {
        return None;
    }
    let items = resources.get("resources")?.as_array()?;
    items.iter().map(folder_resource_path).collect()
}

fn folder_resource_path(item: &Value) -> Option<PathBuf> {
    let entry = item.as_object()?;
    if entry.len() != 1 {
        return None;
    }
    let (kind, payload) = entry.iter().next()?;
    if !matches!(kind.as_str(), "gitFolder" | "localFolder") {
        return None;
    }
    let fields: &Map<String, Value> = payload.as_object()?;
    if !fields.iter().all(|(k, v)| {
        matches!(k.as_str(), "folderUri" | "defaultBranch" | "name" | "path") && v.is_string()
    }) {
        return None;
    }
    file_uri_path(fields.get("folderUri")?.as_str()?)
}

/// The path of a local `file://` URI, percent-decoded.
pub(crate) fn file_uri_path(uri: &str) -> Option<PathBuf> {
    let raw = uri.strip_prefix("file://")?;
    if !raw.starts_with('/') {
        return None;
    }
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let byte = if bytes[i] == b'%' {
            let hex = std::str::from_utf8(bytes.get(i + 1..i + 3)?).ok()?;
            i += 3;
            u8::from_str_radix(hex, 16).ok()?
        } else {
            i += 1;
            bytes[i - 1]
        };
        if byte == 0 {
            return None;
        }
        out.push(byte);
    }
    String::from_utf8(out).ok().map(PathBuf::from)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parses_local_and_git_folder_uris_and_rejects_invalid_schemas() {
        let ok = json!({
            "id": "p1",
            "projectResources": {"resources": [
                {"gitFolder": {"folderUri": "file:///work/repo", "defaultBranch": "main"}},
                {"localFolder": {"folderUri": "file:///work/shared%20lib"}}
            ]},
            "settings": {}
        });
        assert_eq!(
            project_config_folders(&ok),
            Some(vec![
                PathBuf::from("/work/repo"),
                PathBuf::from("/work/shared lib")
            ])
        );
        assert_eq!(
            project_config_folders(&json!({"projectResources": {}})),
            Some(Vec::new())
        );
        for bad in [
            json!({}),
            json!({"id": "p"}),
            json!({"projectResources": {}, "settings": {"any": 1}}),
            json!({"projectResources": {}, "mcpServers": {"x": {}}}),
            json!({"projectResources": {}, "plugins": {"x": {}}}),
            json!({"projectResources": {"resources": [], "extra": 1}}),
            json!({"projectResources": {"resources": [{"mcpServer": {"name": "cadencr-browser"}}]}}),
            json!({"projectResources": {"resources": [{"gitFolder": {"folderUri": "file:///a", "mcpServers": {}}}]}}),
            json!({"projectResources": {"resources": [{"gitFolder": {"folderUri": "https://example.com"}}]}}),
            json!({"projectResources": {"resources": [{"gitFolder": {"folderUri": "file://remote/a"}}]}}),
            json!({"projectResources": {"resources": [{"gitFolder": {"folderUri": "file:///a%00b"}}]}}),
            json!({"projectResources": {"resources": [{"gitFolder": {"folderUri": "file:///a"}, "localFolder": {"folderUri": "file:///b"}}]}}),
        ] {
            assert_eq!(project_config_folders(&bad), None, "{bad}");
        }
    }
}
