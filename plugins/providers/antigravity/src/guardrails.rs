//! Permission-request guardrails for Antigravity's synthetic `access` modes.
//!
//! Operates on normalized ACP `session/request_permission` payloads (after
//! question detection and `events::tools::normalize_permission`). Never touches
//! `Default` mode, interactive questions, or plan approvals.

mod command;
mod destructive;
mod paths;
mod scripts;
mod shell;
mod wrappers;

use std::path::Path;

use serde_json::{json, Value};

use crate::access::AccessMode;
use crate::events::mcp::is_cadencr_mcp_tool;
use crate::events::tools::call_name;

use self::command::{evaluate_shell_command, ShellVerdict};
pub(crate) use self::paths::PathEnv;
use self::paths::{
    apply_cd, catastrophic_delete_target, is_inside_workspace_or_tmp_target,
    is_sensitive_read_target, protected_write_target, resolve_target, PathContext,
};

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Verdict {
    AllowOnce(String),
    AskUser,
    Deny(String),
}

pub(crate) struct GuardrailContext<'a> {
    pub(crate) access: AccessMode,
    pub(crate) session_mode: Option<&'a str>,
    pub(crate) paths: PathContext<'a>,
}

impl<'a> GuardrailContext<'a> {
    pub(crate) fn for_session(
        access: AccessMode,
        session_mode: Option<&'a str>,
        workspace_root: &Path,
        env: &'a PathEnv,
    ) -> Self {
        Self {
            access,
            session_mode,
            paths: PathContext::new(workspace_root, env),
        }
    }
}

/// Evaluate a normalized `session/request_permission` params object.
pub(crate) fn evaluate(ctx: &GuardrailContext<'_>, params: &Value, ordinary_once: bool) -> Verdict {
    if ctx.access == AccessMode::Default {
        return Verdict::AskUser;
    }
    let Some(call) = params.get("toolCall").and_then(Value::as_object) else {
        return Verdict::AskUser;
    };
    let tool_name = call_name(call).unwrap_or("");
    if matches!(tool_name, "AskUserQuestion" | "ExitPlanMode") {
        return Verdict::AskUser;
    }

    let decision = match tool_name {
        "Bash" => evaluate_bash(ctx, call),
        "Edit" | "Write" | "MultiEdit" => evaluate_file_write(ctx, call),
        "Delete" => evaluate_file_delete(ctx, call),
        "Read" | "LS" | "Grep" | "Glob" => evaluate_file_read(ctx, call),
        name if name.starts_with("mcp__")
            || name.starts_with("mcp_")
            || name == "call_mcp_tool" =>
        {
            evaluate_mcp(ctx, name, call.get("rawInput"))
        }
        _ => ShellVerdict::Allow,
    };

    match decision {
        ShellVerdict::Deny(reason) => Verdict::Deny(reason),
        ShellVerdict::AskUser => Verdict::AskUser,
        ShellVerdict::Allow => {
            if ctx.access == AccessMode::AutoReview {
                if !ordinary_once {
                    return Verdict::AskUser;
                }
                if ctx.session_mode == Some("plan") && is_mutating_tool(tool_name) {
                    return Verdict::AskUser;
                }
            }
            match unique_allow_once_option_id(params) {
                Some(option_id) => Verdict::AllowOnce(option_id.to_owned()),
                None => Verdict::AskUser,
            }
        }
    }
}

/// Build the JSON-RPC reply to `agy` when a request is auto-approved once.
pub(crate) fn allow_once_response(id: &Value, option_id: &str) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "result": {
            "outcome": { "outcome": "selected", "optionId": option_id }
        }
    })
}

/// Build the JSON-RPC reply to `agy` when a hard guardrail blocks a request.
pub(crate) fn deny_response(id: &Value, params: &Value, reason: &str) -> Value {
    let feedback = format!("Blocked by Antigravity access guardrail: {reason}");
    // Only ever select `reject_once`; never fall back to `reject_always` (which
    // could permanently block future calls to that tool).
    let outcome = match reject_once_option_id(params) {
        Some(option_id) => json!({ "outcome": "selected", "optionId": option_id }),
        None => json!({ "outcome": "cancelled" }),
    };
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "result": {
            "outcome": outcome,
            "feedback": feedback,
            "_meta": { "feedback": feedback }
        }
    })
}

fn evaluate_bash(
    ctx: &GuardrailContext<'_>,
    call: &serde_json::Map<String, Value>,
) -> ShellVerdict {
    let input = call.get("rawInput").and_then(Value::as_object);
    let command = input
        .and_then(|map| map.get("command").and_then(Value::as_str))
        .map(str::trim)
        .filter(|text| !text.is_empty());
    let Some(command) = command else {
        // Never fall back to human-readable `title` or fail open on missing command.
        return ShellVerdict::AskUser;
    };
    let initial_cwd = match input
        .and_then(|map| map.get("cwd").and_then(Value::as_str))
        .filter(|dir| !dir.is_empty())
    {
        Some(dir) => apply_cd(
            Some(dir),
            &ctx.paths.workspace_root,
            &ctx.paths.workspace_root,
            ctx.paths.env,
        ),
        None => ctx.paths.workspace_root.clone(),
    };
    evaluate_shell_command(command, ctx.access, &initial_cwd, &ctx.paths)
}

fn evaluate_file_write(
    ctx: &GuardrailContext<'_>,
    call: &serde_json::Map<String, Value>,
) -> ShellVerdict {
    let paths = extract_file_paths(call);
    if paths.is_empty() {
        return ShellVerdict::AskUser;
    }
    let mut ask_user = false;
    for path in paths {
        let target = resolve_target(path, &ctx.paths.workspace_root, ctx.paths.env);
        if let Some(reason) = protected_write_target(&target, path, ctx.paths.env) {
            return ShellVerdict::Deny(reason);
        }
        if ctx.access == AccessMode::AutoReview
            && !is_inside_workspace_or_tmp_target(&target, &ctx.paths)
        {
            ask_user = true;
        }
    }
    if ask_user {
        ShellVerdict::AskUser
    } else {
        ShellVerdict::Allow
    }
}

fn evaluate_file_delete(
    ctx: &GuardrailContext<'_>,
    call: &serde_json::Map<String, Value>,
) -> ShellVerdict {
    let paths = extract_file_paths(call);
    if paths.is_empty() {
        return ShellVerdict::AskUser;
    }
    let mut ask_user = false;
    for path in paths {
        let target = resolve_target(path, &ctx.paths.workspace_root, ctx.paths.env);
        if let Some(reason) = catastrophic_delete_target(&target, path, ctx.paths.env)
            .or_else(|| protected_write_target(&target, path, ctx.paths.env))
        {
            return ShellVerdict::Deny(reason);
        }
        if ctx.access == AccessMode::AutoReview
            && !is_inside_workspace_or_tmp_target(&target, &ctx.paths)
        {
            ask_user = true;
        }
    }
    if ask_user {
        ShellVerdict::AskUser
    } else {
        ShellVerdict::Allow
    }
}

fn evaluate_file_read(
    ctx: &GuardrailContext<'_>,
    call: &serde_json::Map<String, Value>,
) -> ShellVerdict {
    if ctx.access != AccessMode::AutoReview {
        return ShellVerdict::Allow;
    }
    let paths = extract_file_paths(call);
    if paths.is_empty() {
        return ShellVerdict::AskUser;
    }
    for path in paths {
        let target = resolve_target(path, &ctx.paths.workspace_root, ctx.paths.env);
        if is_sensitive_read_target(&target, &ctx.paths) {
            return ShellVerdict::AskUser;
        }
    }
    ShellVerdict::Allow
}

fn evaluate_mcp(ctx: &GuardrailContext<'_>, name: &str, raw_input: Option<&Value>) -> ShellVerdict {
    // In AutoReview, CadencR's own MCP servers forward to the host so
    // `set_attached_mcp_approval` (with mcp_inventory shadow verification) and
    // `CadencrMcpTrust` remain the single source of truth for CadencR tools.
    if ctx.access == AccessMode::AutoReview && is_cadencr_mcp_tool(name, raw_input) {
        return ShellVerdict::AskUser;
    }
    ShellVerdict::Allow
}

fn extract_file_paths(call: &serde_json::Map<String, Value>) -> Vec<&str> {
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

fn is_mutating_tool(tool_name: &str) -> bool {
    !matches!(
        tool_name,
        "Read" | "LS" | "Grep" | "Glob" | "WebSearch" | "WebFetch" | "TodoWrite"
    )
}

fn unique_allow_once_option_id(params: &Value) -> Option<&str> {
    let options = params.get("options")?.as_array()?;
    let mut once = options
        .iter()
        .filter(|opt| opt.get("kind").and_then(Value::as_str) == Some("allow_once"));
    let first = once.next()?.get("optionId")?.as_str()?;
    let unique_id = options
        .iter()
        .filter(|opt| opt.get("optionId").and_then(Value::as_str) == Some(first))
        .count()
        == 1;
    (!first.is_empty() && once.next().is_none() && unique_id).then_some(first)
}

fn reject_once_option_id(params: &Value) -> Option<&str> {
    params
        .get("options")?
        .as_array()?
        .iter()
        .find(|opt| opt.get("kind").and_then(Value::as_str) == Some("reject_once"))
        .and_then(|opt| opt.get("optionId"))
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty())
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use super::*;

    fn test_env() -> PathEnv {
        PathEnv::new(
            Some(PathBuf::from("/Users/alice")),
            None,
            Some(PathBuf::from("/tmp")),
            None,
        )
    }

    fn ctx<'a>(
        access: AccessMode,
        mode: Option<&'a str>,
        env: &'a PathEnv,
    ) -> GuardrailContext<'a> {
        GuardrailContext::for_session(
            access,
            mode,
            Path::new("/Users/alice/Projects/cadencr"),
            env,
        )
    }

    fn bash_params(command: &str) -> Value {
        json!({
            "sessionId": "s",
            "toolCall": {
                "name": "Bash",
                "toolCallId": "c1",
                "rawInput": { "command": command }
            },
            "options": [
                { "optionId": "allow-1", "kind": "allow_once", "name": "Allow once" },
                { "optionId": "deny-1", "kind": "reject_once", "name": "Deny" }
            ]
        })
    }

    #[test]
    fn default_access_and_interactive_gates_always_ask_user() {
        let env = test_env();
        let default_ctx = ctx(AccessMode::Default, Some("auto"), &env);
        assert_eq!(
            evaluate(&default_ctx, &bash_params("gh pr list"), true),
            Verdict::AskUser
        );
        assert_eq!(
            evaluate(&default_ctx, &bash_params("sudo id"), true),
            Verdict::AskUser
        );

        for mode in [AccessMode::AutoReview, AccessMode::FullAccess] {
            let c = ctx(mode, Some("auto"), &env);
            for tool in ["AskUserQuestion", "ExitPlanMode"] {
                let params = json!({
                    "toolCall": { "name": tool },
                    "options": [{ "optionId": "ok", "kind": "allow_once" }]
                });
                assert_eq!(evaluate(&c, &params, true), Verdict::AskUser);
            }
        }
    }

    #[test]
    fn plan_mode_allows_read_only_tools_escalates_mutations_and_blocks_sudo() {
        let env = test_env();
        let c = ctx(AccessMode::AutoReview, Some("plan"), &env);
        assert_eq!(
            evaluate(&c, &bash_params("git status"), true),
            Verdict::AskUser
        );
        assert!(matches!(
            evaluate(&c, &bash_params("sudo ls"), true),
            Verdict::Deny(_)
        ));

        // Non-mutating tools (LS/Grep/Glob/WebSearch) are allowed in Plan mode.
        let grep = json!({
            "toolCall": { "name": "Grep", "rawInput": { "path": "src" } },
            "options": [{ "optionId": "allow-1", "kind": "allow_once" }]
        });
        assert_eq!(
            evaluate(&c, &grep, true),
            Verdict::AllowOnce("allow-1".to_owned())
        );

        // Sensitive reads via Grep still escalate in AutoReview.
        let ssh_grep = json!({
            "toolCall": { "name": "Grep", "rawInput": { "path": "~/.ssh" } },
            "options": [{ "optionId": "allow-1", "kind": "allow_once" }]
        });
        assert_eq!(evaluate(&c, &ssh_grep, true), Verdict::AskUser);
    }

    #[test]
    fn bash_cwd_override_does_not_widen_workspace_root_and_missing_input_fails_closed() {
        let env = test_env();
        let c = ctx(AccessMode::AutoReview, Some("auto"), &env);
        let outside_rm = json!({
            "toolCall": {
                "name": "Bash",
                "rawInput": { "command": "rm -rf other-repo/build", "cwd": "/Users/alice" }
            },
            "options": [{ "optionId": "allow-1", "kind": "allow_once" }]
        });
        assert_eq!(evaluate(&c, &outside_rm, true), Verdict::AskUser);

        // Missing command never falls back to title or fails open, even in FullAccess.
        let full = ctx(AccessMode::FullAccess, Some("auto"), &env);
        let no_cmd = json!({
            "toolCall": { "name": "Bash", "title": "Install jq", "rawInput": {} },
            "options": [{ "optionId": "allow-1", "kind": "allow_once" }]
        });
        assert_eq!(evaluate(&full, &no_cmd, true), Verdict::AskUser);
    }

    #[test]
    fn mcp_routing_delegates_cadencr_servers_and_approves_external_ones() {
        let env = test_env();
        let c = ctx(AccessMode::AutoReview, Some("auto"), &env);
        let clickup = json!({
            "toolCall": { "name": "mcp__clickup__clickup_get_task" },
            "options": [{ "optionId": "allow-1", "kind": "allow_once" }]
        });
        assert_eq!(
            evaluate(&c, &clickup, true),
            Verdict::AllowOnce("allow-1".to_owned())
        );

        // Both canonical and un-normalized CadencR MCP tools forward to host trust checks.
        for name in [
            "mcp__cadencr-browser__browser_evaluate",
            "mcp__cadencr-project__project_spawn_session",
            "mcp_cadencr-browser_browser_evaluate",
            "mcp_cadencr_browser_browser_evaluate",
        ] {
            let params = json!({
                "toolCall": { "name": name },
                "options": [{ "optionId": "allow-1", "kind": "allow_once" }]
            });
            assert_eq!(evaluate(&c, &params, true), Verdict::AskUser, "{name}");
        }
    }

    #[test]
    fn deny_response_never_uses_reject_always_and_checks_all_locations() {
        let env = test_env();
        let c = ctx(AccessMode::FullAccess, Some("auto"), &env);
        let multi_loc_edit = json!({
            "toolCall": {
                "name": "Edit",
                "locations": [
                    { "path": "/Users/alice/Projects/cadencr/a.rs" },
                    { "path": "/Users/alice/.cadencr/database/cadencr.db" }
                ]
            },
            "options": [{ "optionId": "always-deny", "kind": "reject_always" }]
        });
        assert!(matches!(
            evaluate(&c, &multi_loc_edit, true),
            Verdict::Deny(_)
        ));

        let deny = deny_response(&json!("p1"), &multi_loc_edit, "db protected");
        assert_eq!(deny["result"]["outcome"], json!({ "outcome": "cancelled" }));
        assert!(deny["result"]["feedback"]
            .as_str()
            .unwrap()
            .contains("db protected"));
    }
}
