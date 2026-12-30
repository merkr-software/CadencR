//! Non-shell tool-call guardrail evaluators (file reads/writes/deletes,
//! web/todo/subagent tools, and MCP attachment checks).

use serde_json::{Map, Value};

use crate::access::AccessMode;
use crate::events::mcp::is_cadencr_mcp_tool;

use super::paths::{
    evaluate_delete_target, evaluate_write_target, is_sensitive_read_target, resolve_tool_target,
    EvalVerdict, PathContext,
};

pub(super) fn evaluate_file_write(
    access: AccessMode,
    paths_ctx: &PathContext<'_>,
    call: &Map<String, Value>,
) -> EvalVerdict {
    let paths = extract_file_paths(call);
    if paths.is_empty() {
        return EvalVerdict::AskUser;
    }
    let mut ask_user = false;
    for path in paths {
        let target = resolve_tool_target(path, &paths_ctx.workspace_root, paths_ctx.env);
        if let Some(denied) =
            evaluate_write_target(&target, path, true, access, paths_ctx).fold(&mut ask_user)
        {
            return denied;
        }
    }
    EvalVerdict::from_ask(ask_user)
}

pub(super) fn evaluate_file_delete(
    access: AccessMode,
    paths_ctx: &PathContext<'_>,
    call: &Map<String, Value>,
) -> EvalVerdict {
    let paths = extract_file_paths(call);
    if paths.is_empty() {
        return EvalVerdict::AskUser;
    }
    let mut ask_user = false;
    for path in paths {
        let target = resolve_tool_target(path, &paths_ctx.workspace_root, paths_ctx.env);
        if let Some(denied) =
            evaluate_delete_target(&target, path, access, paths_ctx, false).fold(&mut ask_user)
        {
            return denied;
        }
    }
    EvalVerdict::from_ask(ask_user)
}

pub(super) fn evaluate_file_read(
    access: AccessMode,
    paths_ctx: &PathContext<'_>,
    call: &Map<String, Value>,
) -> EvalVerdict {
    if has_mutating_kind(call) {
        return EvalVerdict::AskUser;
    }
    if access != AccessMode::AutoReview {
        return EvalVerdict::Allow;
    }
    let paths = extract_file_paths(call);
    if paths.is_empty() {
        return EvalVerdict::AskUser;
    }
    for path in paths {
        let target = resolve_tool_target(path, &paths_ctx.workspace_root, paths_ctx.env);
        if target.unresolved || is_sensitive_read_target(&target, paths_ctx) {
            return EvalVerdict::AskUser;
        }
    }
    EvalVerdict::Allow
}

pub(super) fn evaluate_known_non_fs_tool(
    tool_name: &str,
    call: &Map<String, Value>,
) -> EvalVerdict {
    if has_mutating_kind(call) {
        return EvalVerdict::AskUser;
    }
    let Some(input) = call.get("rawInput").and_then(Value::as_object) else {
        return EvalVerdict::AskUser;
    };
    let valid = match tool_name {
        "WebSearch" => ["query", "Query"].iter().any(|k| {
            input
                .get(*k)
                .and_then(Value::as_str)
                .is_some_and(|s| !s.trim().is_empty())
        }),
        "WebFetch" => input
            .get("url")
            .and_then(Value::as_str)
            .is_some_and(|s| !s.trim().is_empty()),
        "TodoWrite" => input.get("todos").is_some_and(Value::is_array),
        "Agent" => input
            .get("prompt")
            .and_then(Value::as_str)
            .is_some_and(|s| !s.trim().is_empty()),
        _ => false,
    };
    EvalVerdict::from_ask(!valid)
}

pub(super) fn evaluate_mcp(
    access: AccessMode,
    call: &Map<String, Value>,
    name: &str,
    verified_mcp: Option<&str>,
) -> EvalVerdict {
    if has_mutating_kind(call) {
        return EvalVerdict::AskUser;
    }
    if access == AccessMode::AutoReview {
        let Some(canonical) = verified_mcp else {
            return EvalVerdict::AskUser;
        };
        if is_cadencr_mcp_tool(canonical, call.get("rawInput")) {
            return EvalVerdict::AskUser;
        }
        return EvalVerdict::Allow;
    }
    EvalVerdict::from_ask(!(verified_mcp.is_some() || is_canonical_mcp_name(name)))
}

fn has_mutating_kind(call: &Map<String, Value>) -> bool {
    matches!(
        call.get("kind").and_then(Value::as_str),
        Some("execute" | "edit" | "delete")
    )
}

fn is_canonical_mcp_name(name: &str) -> bool {
    let Some(rest) = name.strip_prefix("mcp__") else {
        return false;
    };
    let Some((server, tool)) = rest.split_once("__") else {
        return false;
    };
    !server.is_empty() && !tool.is_empty() && (server, tool) != ("mcp", "tool")
}

fn extract_file_paths(call: &Map<String, Value>) -> Vec<&str> {
    let mut paths = Vec::new();
    if let Some(input) = call.get("rawInput").and_then(Value::as_object) {
        for key in ["file_path", "filePath", "path"] {
            if let Some(value) = input
                .get(key)
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
            {
                if !paths.contains(&value) {
                    paths.push(value);
                }
            }
        }
    }
    if let Some(locations) = call.get("locations").and_then(Value::as_array) {
        for loc in locations {
            if let Some(value) = loc
                .get("path")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
            {
                if !paths.contains(&value) {
                    paths.push(value);
                }
            }
        }
    }
    paths
}
