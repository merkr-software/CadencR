//! Permission-request guardrails for Antigravity's synthetic `access` modes.
//!
//! Operates on normalized ACP `session/request_permission` payloads (after
//! question detection and `events::tools::normalize_permission`). Never touches
//! `Default` mode, interactive questions, or plan approvals.

mod command;
mod cwd;
mod destructive;
mod exposure;
mod interpreters;
mod names;
mod paths;
mod pipeline;
mod scripts;
mod shell;
mod tools;
mod wrappers;

use std::path::Path;

use serde_json::{json, Value};

use crate::access::AccessMode;
use crate::events::mcp::LAZY_MCP_TOOL_NAME;
use crate::events::tools::consistent_call_name;

use self::command::evaluate_shell_command;
pub(crate) use self::paths::{lexical_normalize, resolve_physical_path, PathEnv};
use self::paths::{resolve_tool_target, EvalVerdict, PathContext};
use self::tools::{
    evaluate_file_delete, evaluate_file_read, evaluate_file_write, evaluate_known_non_fs_tool,
    evaluate_mcp,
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
    #[cfg(test)]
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

    pub(crate) fn for_session_cached(
        access: AccessMode,
        session_mode: Option<&'a str>,
        workspace_root: &Path,
        canonical_workspace_root: Option<&Path>,
        env: &'a PathEnv,
    ) -> Self {
        Self {
            access,
            session_mode,
            paths: PathContext::from_cached(workspace_root, canonical_workspace_root, env),
        }
    }
}

/// Evaluate a normalized `session/request_permission` params object.
///
/// `verified_mcp` carries the result of `events::mcp::approval_name` computed
/// before tool normalization against the session's attached MCP server
/// inventory and native foreign-server check.
pub(crate) fn evaluate(
    ctx: &GuardrailContext<'_>,
    params: &Value,
    ordinary_once: bool,
    verified_mcp: Option<&str>,
) -> Verdict {
    if ctx.access == AccessMode::Default {
        return Verdict::AskUser;
    }
    let Some(call) = params.get("toolCall").and_then(Value::as_object) else {
        return Verdict::AskUser;
    };
    let Some(tool_name) = consistent_call_name(call) else {
        return Verdict::AskUser;
    };
    if is_interactive_call(call, tool_name) {
        return Verdict::AskUser;
    }

    let decision = match tool_name {
        "Bash" => evaluate_bash(ctx, call),
        "Edit" | "Write" | "MultiEdit" => evaluate_file_write(ctx.access, &ctx.paths, call),
        "Delete" => evaluate_file_delete(ctx.access, &ctx.paths, call),
        "Read" | "LS" | "Grep" | "Glob" => evaluate_file_read(ctx.access, &ctx.paths, call),
        "WebSearch" | "WebFetch" | "TodoWrite" | "Agent" => {
            evaluate_known_non_fs_tool(tool_name, call)
        }
        name if name.starts_with("mcp_") || name == LAZY_MCP_TOOL_NAME => {
            evaluate_mcp(ctx.access, call, name, verified_mcp)
        }
        // Fail closed on unknown or newly introduced tool schemas in both modes.
        _ => EvalVerdict::AskUser,
    };

    match decision {
        EvalVerdict::Deny(reason) => Verdict::Deny(reason),
        EvalVerdict::AskUser => Verdict::AskUser,
        EvalVerdict::Allow => {
            if ctx.access == AccessMode::AutoReview {
                if !ordinary_once {
                    return Verdict::AskUser;
                }
                if ctx.session_mode == Some("plan") && is_mutating_tool(tool_name) {
                    return Verdict::AskUser;
                }
            }
            match unique_option_id_for_kind(params, "allow_once") {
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
    // Only ever select a uniquely identified `reject_once`; never fall back to
    // `reject_always` or an ambiguous option ID.
    let outcome = match unique_option_id_for_kind(params, "reject_once") {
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

fn is_interactive_call(call: &serde_json::Map<String, Value>, tool_name: &str) -> bool {
    if call
        .get("toolCallId")
        .and_then(Value::as_str)
        .is_some_and(|id| id.starts_with("interaction_"))
    {
        return true;
    }
    if matches!(
        call.get("kind").and_then(Value::as_str),
        Some("question" | "plan" | "ask")
    ) {
        return true;
    }
    matches!(
        tool_name,
        "AskUserQuestion"
            | "ExitPlanMode"
            | "ask_question"
            | "request_user_input"
            | "exit_plan_mode"
            | "present_plan"
            | "enter_plan_mode"
            | "notify_user"
    )
}

fn evaluate_bash(ctx: &GuardrailContext<'_>, call: &serde_json::Map<String, Value>) -> EvalVerdict {
    let input = call.get("rawInput").and_then(Value::as_object);
    let command = input
        .and_then(|map| map.get("command").and_then(Value::as_str))
        .map(str::trim)
        .filter(|text| !text.is_empty());
    let Some(command) = command else {
        // Never fall back to human-readable `title` or fail open on missing command.
        return EvalVerdict::AskUser;
    };
    let (initial_cwd, initial_unknown) = match input
        .and_then(|map| map.get("cwd").and_then(Value::as_str))
        .filter(|dir| !dir.is_empty())
    {
        Some(dir) => {
            let target = resolve_tool_target(dir, &ctx.paths.workspace_root, ctx.paths.env);
            match target.physical_follow.or(target.path) {
                Some(path) => (path, target.unresolved),
                None => (ctx.paths.workspace_root.clone(), true),
            }
        }
        None => (ctx.paths.workspace_root.clone(), false),
    };
    evaluate_shell_command(
        command,
        ctx.access,
        &initial_cwd,
        initial_unknown,
        &ctx.paths,
    )
}

fn is_mutating_tool(tool_name: &str) -> bool {
    !matches!(
        tool_name,
        "Read" | "LS" | "Grep" | "Glob" | "WebSearch" | "WebFetch" | "TodoWrite"
    )
}

fn unique_option_id_for_kind<'a>(params: &'a Value, kind: &str) -> Option<&'a str> {
    let options = params.get("options")?.as_array()?;
    let mut matching = options
        .iter()
        .filter(|opt| opt.get("kind").and_then(Value::as_str) == Some(kind));
    let first = matching.next()?.get("optionId")?.as_str()?;
    let unique_id = options
        .iter()
        .filter(|opt| opt.get("optionId").and_then(Value::as_str) == Some(first))
        .count()
        == 1;
    (!first.is_empty() && matching.next().is_none() && unique_id).then_some(first)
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
            evaluate(&default_ctx, &bash_params("gh pr list"), true, None),
            Verdict::AskUser
        );
        assert_eq!(
            evaluate(&default_ctx, &bash_params("sudo id"), true, None),
            Verdict::AskUser
        );

        for mode in [AccessMode::AutoReview, AccessMode::FullAccess] {
            let c = ctx(mode, Some("auto"), &env);
            for tool in [
                "AskUserQuestion",
                "ExitPlanMode",
                "ask_question",
                "request_user_input",
                "exit_plan_mode",
                "present_plan",
                "notify_user",
            ] {
                let params = json!({
                    "toolCall": { "name": tool },
                    "options": [{ "optionId": "ok", "kind": "allow_once" }]
                });
                assert_eq!(
                    evaluate(&c, &params, true, None),
                    Verdict::AskUser,
                    "{tool}"
                );
            }
        }
    }

    #[test]
    fn unknown_missing_or_conflicting_tools_fail_closed_in_both_modes() {
        let env = test_env();
        for mode in [AccessMode::AutoReview, AccessMode::FullAccess] {
            let c = ctx(mode, Some("auto"), &env);
            for tool_call in [
                json!({ "name": "unknown_exec_tool", "kind": "execute", "rawInput": {} }),
                json!({ "name": "future_delete", "kind": "delete", "rawInput": { "path": "~" } }),
                json!({ "rawInput": { "command": "sudo id" } }),
                json!({ "name": "", "rawInput": {} }),
                json!({ "name": "Read", "toolName": "Bash", "rawInput": { "file_path": "a.rs" } }),
                json!({ "name": "Read", "kind": "execute", "rawInput": { "file_path": "a.rs" } }),
                json!({ "name": "WebFetch", "rawInput": {} }),
            ] {
                let params = json!({
                    "toolCall": tool_call,
                    "options": [{ "optionId": "allow-1", "kind": "allow_once" }]
                });
                assert_eq!(
                    evaluate(&c, &params, true, None),
                    Verdict::AskUser,
                    "mode={mode:?} tool={tool_call}"
                );
            }
        }
    }

    #[test]
    fn plan_mode_allows_read_only_tools_escalates_mutations_and_blocks_sudo() {
        let env = test_env();
        let c = ctx(AccessMode::AutoReview, Some("plan"), &env);
        assert_eq!(
            evaluate(&c, &bash_params("git status"), true, None),
            Verdict::AskUser
        );
        assert!(matches!(
            evaluate(&c, &bash_params("sudo ls"), true, None),
            Verdict::Deny(_)
        ));

        let grep = json!({
            "toolCall": { "name": "Grep", "rawInput": { "path": "src" } },
            "options": [{ "optionId": "allow-1", "kind": "allow_once" }]
        });
        assert_eq!(
            evaluate(&c, &grep, true, None),
            Verdict::AllowOnce("allow-1".to_owned())
        );

        let ssh_grep = json!({
            "toolCall": { "name": "Grep", "rawInput": { "path": "~/.ssh" } },
            "options": [{ "optionId": "allow-1", "kind": "allow_once" }]
        });
        assert_eq!(evaluate(&c, &ssh_grep, true, None), Verdict::AskUser);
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
        assert_eq!(evaluate(&c, &outside_rm, true, None), Verdict::AskUser);

        let full = ctx(AccessMode::FullAccess, Some("auto"), &env);
        let no_cmd = json!({
            "toolCall": { "name": "Bash", "title": "Install jq", "rawInput": {} },
            "options": [{ "optionId": "allow-1", "kind": "allow_once" }]
        });
        assert_eq!(evaluate(&full, &no_cmd, true, None), Verdict::AskUser);

        // Literal `$` in rawInput.cwd is a valid workspace path, not shell expansion;
        // unresolved `~other` still hard-blocks `sudo` instead of degrading to AskUser.
        let dollar_cwd = json!({
            "toolCall": {
                "name": "Bash",
                "rawInput": { "command": "git status", "cwd": "/Users/alice/Projects/cadencr/routes/$id" }
            },
            "options": [{ "optionId": "allow-1", "kind": "allow_once" }]
        });
        assert_eq!(
            evaluate(&c, &dollar_cwd, true, None),
            Verdict::AllowOnce("allow-1".to_owned())
        );

        let unresolved_sudo = json!({
            "toolCall": {
                "name": "Bash",
                "rawInput": { "command": "sudo id", "cwd": "~otheruser/work" }
            },
            "options": [{ "optionId": "allow-1", "kind": "allow_once" }]
        });
        assert!(matches!(
            evaluate(&full, &unresolved_sudo, true, None),
            Verdict::Deny(_)
        ));
    }

    #[test]
    fn mcp_auto_review_requires_verified_attached_external_server() {
        let env = test_env();
        let c = ctx(AccessMode::AutoReview, Some("auto"), &env);
        let clickup = json!({
            "toolCall": { "name": "mcp__clickup__clickup_get_task", "kind": "other" },
            "options": [{ "optionId": "allow-1", "kind": "allow_once" }]
        });
        // Verified attached external server auto-approves.
        assert_eq!(
            evaluate(&c, &clickup, true, Some("mcp__clickup__clickup_get_task")),
            Verdict::AllowOnce("allow-1".to_owned())
        );
        // Unverified / unattached / unresolved external MCP forwards to host.
        assert_eq!(evaluate(&c, &clickup, true, None), Verdict::AskUser);
        let unresolved = json!({
            "toolCall": { "name": "mcp_rogue_tool", "kind": "other" },
            "options": [{ "optionId": "allow-1", "kind": "allow_once" }]
        });
        assert_eq!(evaluate(&c, &unresolved, true, None), Verdict::AskUser);

        // Verified CadencR MCP tools still forward to host trust checks.
        for name in [
            "mcp__cadencr-browser__browser_evaluate",
            "mcp__cadencr-project__project_spawn_session",
        ] {
            let params = json!({
                "toolCall": { "name": name, "kind": "other" },
                "options": [{ "optionId": "allow-1", "kind": "allow_once" }]
            });
            assert_eq!(evaluate(&c, &params, true, Some(name)), Verdict::AskUser);
        }
    }

    #[test]
    fn deny_response_validates_reject_once_uniqueness_and_checks_all_locations() {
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
            evaluate(&c, &multi_loc_edit, true, None),
            Verdict::Deny(_)
        ));
        let deny = deny_response(&json!("p1"), &multi_loc_edit, "db protected");
        assert_eq!(deny["result"]["outcome"], json!({ "outcome": "cancelled" }));
        assert!(deny["result"]["feedback"]
            .as_str()
            .unwrap()
            .contains("db protected"));

        // Duplicate optionId shared between allow_once and reject_once, or
        // multiple reject_once choices, must fall back to `cancelled`.
        for ambiguous in [
            json!({
                "options": [
                    { "optionId": "dup", "kind": "allow_once" },
                    { "optionId": "dup", "kind": "reject_once" }
                ]
            }),
            json!({
                "options": [
                    { "optionId": "r1", "kind": "reject_once" },
                    { "optionId": "r2", "kind": "reject_once" }
                ]
            }),
        ] {
            let reply = deny_response(&json!("p2"), &ambiguous, "blocked");
            assert_eq!(
                reply["result"]["outcome"],
                json!({ "outcome": "cancelled" }),
                "{ambiguous}"
            );
        }
    }
}
