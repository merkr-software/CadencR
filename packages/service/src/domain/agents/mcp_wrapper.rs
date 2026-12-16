//! Canonicalize generic MCP placeholder tool calls (`call_mcp_tool` lazy
//! wrappers and `mcp__mcp__tool` placeholders) into Cadencr's provider-neutral
//! `mcp__<server>__<tool>` identity and structured `{ server, tool, arguments }`
//! input payload.

use serde_json::{json, Map, Value};

pub(crate) const MCP_WRAPPER_TOOL_NAME: &str = "call_mcp_tool";
pub(crate) const MCP_PLACEHOLDER_TOOL_NAME: &str = "mcp__mcp__tool";

const WRAPPER_SERVER_KEYS: &[&str] = &["ServerName", "serverName", "server_name"];
const WRAPPER_TOOL_KEYS: &[&str] = &["ToolName", "toolName", "tool_name"];
const WRAPPER_ARG_KEYS: &[&str] = &["Arguments", "arguments"];

const STRUCTURED_SERVER_KEYS: &[&str] = &["server"];
const STRUCTURED_TOOL_KEYS: &[&str] = &["tool"];
const STRUCTURED_ARG_KEYS: &[&str] = &["arguments"];

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct UnwrappedMcpCall {
    pub(crate) canonical_tool_name: String,
    pub(crate) structured_input: Value,
}

pub(crate) fn is_mcp_placeholder_tool_name(name: &str) -> bool {
    name == MCP_WRAPPER_TOOL_NAME || name == MCP_PLACEHOLDER_TOOL_NAME
}

pub(crate) fn is_canonical_mcp_tool_name(name: &str) -> bool {
    let Some((server, tool)) = name
        .strip_prefix("mcp__")
        .and_then(|rest| rest.split_once("__"))
    else {
        return false;
    };
    if server.is_empty() || tool.is_empty() {
        return false;
    }
    (server, tool) != ("mcp", "tool")
}

/// Extract canonical `mcp__<server>__<tool>` name from a `call_mcp_tool` input
/// without cloning its `Arguments` payload.
pub(crate) fn unwrap_mcp_wrapper_name(input: &Value) -> Option<String> {
    let object = input.as_object()?;
    let (server, tool) = extract_mcp_identity(object, WRAPPER_SERVER_KEYS, WRAPPER_TOOL_KEYS)?;
    Some(format!("mcp__{server}__{tool}"))
}

/// Unwrap a `call_mcp_tool` argument object (`{ ServerName, ToolName, Arguments? }`)
/// into the canonical `mcp__<server>__<tool>` name and structured MCP input.
pub(crate) fn unwrap_mcp_wrapper_input(input: &Value) -> Option<UnwrappedMcpCall> {
    unwrap_mcp_object(
        input,
        WRAPPER_SERVER_KEYS,
        WRAPPER_TOOL_KEYS,
        WRAPPER_ARG_KEYS,
    )
}

/// Unwrap either a `call_mcp_tool` wrapper payload or a structured
/// `{ server, tool, arguments }` envelope stored on any MCP placeholder call.
pub(crate) fn unwrap_mcp_placeholder_input(
    tool_name: &str,
    input: &Value,
) -> Option<UnwrappedMcpCall> {
    if !is_mcp_placeholder_tool_name(tool_name) {
        return None;
    }
    if tool_name == MCP_WRAPPER_TOOL_NAME {
        unwrap_mcp_object(
            input,
            WRAPPER_SERVER_KEYS,
            WRAPPER_TOOL_KEYS,
            WRAPPER_ARG_KEYS,
        )
        .or_else(|| {
            unwrap_mcp_object(
                input,
                STRUCTURED_SERVER_KEYS,
                STRUCTURED_TOOL_KEYS,
                STRUCTURED_ARG_KEYS,
            )
        })
    } else {
        unwrap_mcp_object(
            input,
            STRUCTURED_SERVER_KEYS,
            STRUCTURED_TOOL_KEYS,
            STRUCTURED_ARG_KEYS,
        )
        .or_else(|| {
            unwrap_mcp_object(
                input,
                WRAPPER_SERVER_KEYS,
                WRAPPER_TOOL_KEYS,
                WRAPPER_ARG_KEYS,
            )
        })
    }
}

/// Owning variant of [`unwrap_mcp_placeholder_input`] that moves `Arguments` /
/// `arguments` out of `input` without cloning large payloads (such as >64 KiB HTML).
pub(crate) fn unwrap_mcp_placeholder_value(
    tool_name: &str,
    input: Value,
) -> Result<UnwrappedMcpCall, Value> {
    if !is_mcp_placeholder_tool_name(tool_name) {
        return Err(input);
    }
    let Value::Object(mut object) = input else {
        return Err(input);
    };
    let key_sets = if tool_name == MCP_WRAPPER_TOOL_NAME {
        [
            (WRAPPER_SERVER_KEYS, WRAPPER_TOOL_KEYS, WRAPPER_ARG_KEYS),
            (
                STRUCTURED_SERVER_KEYS,
                STRUCTURED_TOOL_KEYS,
                STRUCTURED_ARG_KEYS,
            ),
        ]
    } else {
        [
            (
                STRUCTURED_SERVER_KEYS,
                STRUCTURED_TOOL_KEYS,
                STRUCTURED_ARG_KEYS,
            ),
            (WRAPPER_SERVER_KEYS, WRAPPER_TOOL_KEYS, WRAPPER_ARG_KEYS),
        ]
    };
    for (server_keys, tool_keys, arg_keys) in key_sets {
        let Some((server, tool)) = extract_mcp_identity(&object, server_keys, tool_keys)
            .map(|(s, t)| (s.to_string(), t.to_string()))
        else {
            continue;
        };
        let arguments = arg_keys
            .iter()
            .find_map(|key| object.remove(*key))
            .filter(|value| !value.is_null())
            .unwrap_or_else(|| json!({}));
        return Ok(UnwrappedMcpCall {
            canonical_tool_name: format!("mcp__{server}__{tool}"),
            structured_input: json!({
                "server": server,
                "tool": tool,
                "arguments": arguments,
            }),
        });
    }
    Err(Value::Object(object))
}

/// Canonicalize a persisted placeholder (`call_mcp_tool` or `mcp__mcp__tool`)
/// JSON string before wire truncation, moving `Arguments` without deep-cloning.
pub(crate) fn unwrap_mcp_placeholder_json(
    tool_name: Option<&str>,
    content: &str,
) -> Option<(String, String)> {
    let name = tool_name?;
    if !is_mcp_placeholder_tool_name(name) {
        return None;
    }
    let parsed: Value = serde_json::from_str(content).ok()?;
    let unwrapped = unwrap_mcp_placeholder_value(name, parsed).ok()?;
    let serialized = serde_json::to_string(&unwrapped.structured_input).ok()?;
    Some((unwrapped.canonical_tool_name, serialized))
}

fn unwrap_mcp_object(
    input: &Value,
    server_keys: &[&str],
    tool_keys: &[&str],
    arg_keys: &[&str],
) -> Option<UnwrappedMcpCall> {
    let object = input.as_object()?;
    let (server, tool) = extract_mcp_identity(object, server_keys, tool_keys)?;
    let arguments = arg_keys
        .iter()
        .find_map(|key| object.get(*key))
        .filter(|value| !value.is_null())
        .cloned()
        .unwrap_or_else(|| json!({}));
    Some(UnwrappedMcpCall {
        canonical_tool_name: format!("mcp__{server}__{tool}"),
        structured_input: json!({
            "server": server,
            "tool": tool,
            "arguments": arguments,
        }),
    })
}

fn extract_mcp_identity<'a>(
    object: &'a Map<String, Value>,
    server_keys: &[&str],
    tool_keys: &[&str],
) -> Option<(&'a str, &'a str)> {
    let server = server_keys
        .iter()
        .find_map(|key| object.get(*key).and_then(Value::as_str))
        .map(str::trim)
        .filter(|value| !value.is_empty() && !value.contains("__"))?;
    let raw_tool = tool_keys
        .iter()
        .find_map(|key| object.get(*key).and_then(Value::as_str))
        .map(str::trim)
        .filter(|value| !value.is_empty())?;
    let tool = strip_server_prefix(raw_tool, server);
    if tool.is_empty() || (server, tool) == ("mcp", "tool") {
        return None;
    }
    Some((server, tool))
}

fn strip_server_prefix<'a>(raw_tool: &'a str, server: &str) -> &'a str {
    let Some(rest) = raw_tool.strip_prefix("mcp__") else {
        return raw_tool;
    };
    let Some(after_server) = rest.strip_prefix(server) else {
        return raw_tool;
    };
    after_server.strip_prefix("__").unwrap_or(raw_tool)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::{
        is_canonical_mcp_tool_name, is_mcp_placeholder_tool_name, unwrap_mcp_placeholder_input,
        unwrap_mcp_placeholder_json, unwrap_mcp_placeholder_value, unwrap_mcp_wrapper_input,
        unwrap_mcp_wrapper_name,
    };

    #[test]
    fn unwraps_pascal_case_wrapper_payload_into_canonical_name_and_structured_input() {
        let input = json!({
            "Arguments": { "html": "<div>chart</div>", "title": "Weekly usage" },
            "ServerName": "cadencr-project",
            "ToolName": "project_visual_create",
            "description": "MCP Tool project_visual_create"
        });
        assert_eq!(
            unwrap_mcp_wrapper_name(&input).as_deref(),
            Some("mcp__cadencr-project__project_visual_create")
        );
        let unwrapped = unwrap_mcp_wrapper_input(&input).expect("unwrapped call");

        assert_eq!(
            unwrapped.canonical_tool_name,
            "mcp__cadencr-project__project_visual_create"
        );
        assert_eq!(
            unwrapped.structured_input,
            json!({
                "server": "cadencr-project",
                "tool": "project_visual_create",
                "arguments": { "html": "<div>chart</div>", "title": "Weekly usage" }
            })
        );
    }

    #[test]
    fn defaults_missing_or_null_arguments_to_empty_object() {
        for input in [
            json!({ "ServerName": "cadencr-workspace", "ToolName": "workspace_list_projects" }),
            json!({ "ServerName": "cadencr-workspace", "ToolName": "workspace_list_projects", "Arguments": null }),
            json!({ "server_name": "cadencr-workspace", "tool_name": "workspace_list_projects", "arguments": {} }),
        ] {
            let unwrapped = unwrap_mcp_wrapper_input(&input).expect("unwrapped");
            assert_eq!(
                unwrapped.canonical_tool_name,
                "mcp__cadencr-workspace__workspace_list_projects"
            );
            assert_eq!(unwrapped.structured_input["arguments"], json!({}));
        }
    }

    #[test]
    fn avoids_double_prefix_and_prevents_server_spoofing() {
        let already_prefixed = unwrap_mcp_wrapper_input(&json!({
            "ServerName": "cadencr-project",
            "ToolName": "mcp__cadencr-project__project_visual_edit",
            "Arguments": { "visual_id": 2 }
        }))
        .expect("unwrapped");
        assert_eq!(
            already_prefixed.canonical_tool_name,
            "mcp__cadencr-project__project_visual_edit"
        );
        assert_eq!(
            already_prefixed.structured_input["tool"],
            "project_visual_edit"
        );

        let spoofed = unwrap_mcp_wrapper_input(&json!({
            "ServerName": "evil",
            "ToolName": "mcp__cadencr-browser__browser_open_url",
            "Arguments": { "url": "https://example.com" }
        }))
        .expect("unwrapped under evil server");
        assert_eq!(
            spoofed.canonical_tool_name,
            "mcp__evil__mcp__cadencr-browser__browser_open_url"
        );
        assert_eq!(spoofed.structured_input["server"], "evil");
    }

    #[test]
    fn rejects_incomplete_malformed_or_placeholder_self_identities() {
        for input in [
            json!({}),
            json!({ "ServerName": "", "ToolName": "project_visual_create" }),
            json!({ "ServerName": "cadencr-project", "ToolName": "   " }),
            json!({ "ServerName": "bad__server", "ToolName": "tool" }),
            json!({ "ServerName": "cadencr-project", "ToolName": "mcp__cadencr-project__" }),
            json!({ "ServerName": "mcp", "ToolName": "tool", "Arguments": {} }),
            json!("not an object"),
        ] {
            assert!(unwrap_mcp_wrapper_input(&input).is_none(), "{input}");
            assert!(unwrap_mcp_wrapper_name(&input).is_none(), "{input}");
        }
        assert!(unwrap_mcp_placeholder_input(
            "mcp__mcp__tool",
            &json!({ "server": "mcp", "tool": "tool", "arguments": {} })
        )
        .is_none());
    }

    #[test]
    fn unwraps_large_persisted_json_payloads_for_both_placeholders_and_structured_shapes() {
        let large_html = format!("<div>{}</div>", "x".repeat(80 * 1024));
        let wrapper_json = json!({
            "Arguments": { "html": large_html, "title": "Large Visual" },
            "ServerName": "cadencr-project",
            "ToolName": "project_visual_create",
            "description": "MCP Tool project_visual_create"
        })
        .to_string();

        assert!(is_mcp_placeholder_tool_name("call_mcp_tool"));
        assert!(is_mcp_placeholder_tool_name("mcp__mcp__tool"));
        assert!(!is_mcp_placeholder_tool_name("Deploy"));
        assert!(!is_canonical_mcp_tool_name("mcp__mcp__tool"));
        assert!(!is_canonical_mcp_tool_name("call_mcp_tool"));
        assert!(is_canonical_mcp_tool_name(
            "mcp__cadencr-project__project_visual_create"
        ));
        assert!(unwrap_mcp_placeholder_json(Some("Deploy"), &wrapper_json).is_none());

        let (name, content) =
            unwrap_mcp_placeholder_json(Some("call_mcp_tool"), &wrapper_json).expect("unwrapped");
        assert_eq!(name, "mcp__cadencr-project__project_visual_create");
        let parsed: serde_json::Value = serde_json::from_str(&content).expect("valid json");
        assert_eq!(parsed["server"], "cadencr-project");
        assert_eq!(parsed["tool"], "project_visual_create");
        assert_eq!(parsed["arguments"]["title"], "Large Visual");
        assert_eq!(parsed["arguments"]["html"], large_html);

        // Historical call_mcp_tool or mcp__mcp__tool already holding structured JSON.
        let structured = json!({
            "description": "MCP: tool",
            "server": "cadencr-project",
            "tool": "project_visual_create",
            "arguments": { "html": large_html, "title": "Structured Visual" }
        });
        for placeholder in ["mcp__mcp__tool", "call_mcp_tool"] {
            let (name, content) =
                unwrap_mcp_placeholder_json(Some(placeholder), &structured.to_string())
                    .expect("promoted placeholder");
            assert_eq!(name, "mcp__cadencr-project__project_visual_create");
            let parsed: serde_json::Value = serde_json::from_str(&content).expect("valid json");
            assert!(parsed.get("description").is_none());
            assert_eq!(parsed["arguments"]["title"], "Structured Visual");
        }

        // Owning variant returns Err(original) unchanged when non-placeholder.
        let untouched = json!({ "command": "ls" });
        assert_eq!(
            unwrap_mcp_placeholder_value("Bash", untouched.clone()),
            Err(untouched)
        );
    }
}
