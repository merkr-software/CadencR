//! The arguments of `project_spawn_session`: what the MCP tool relays to the
//! service, and the branch modes the service accepts on this machine.

use serde_json::{json, Value};

/// Decode only agent-supplied fields. Invalid scalars become null. Keep
/// nested branch and follow values intact for the service's typed decoder.
pub(super) fn spawn_arguments(args: &Value) -> Vec<(&'static str, Value)> {
    let text = |key: &str| json!(args.get(key).and_then(Value::as_str));
    let flag = |key: &str| json!(args.get(key).and_then(Value::as_bool));
    vec![
        ("title", text("title")),
        ("initial_message", text("initial_message")),
        (
            "branch",
            args.get("branch").cloned().unwrap_or_else(|| json!({})),
        ),
        ("provider", text("provider")),
        ("model", text("model")),
        ("thinking_level", text("thinking_level")),
        ("permission_mode", text("permission_mode")),
        ("codex_permission_mode", text("codex_permission_mode")),
        ("read_only", flag("read_only")),
        ("source_note", text("source_note")),
        ("follow", args["follow"].clone()),
        ("link_to_current_session", flag("link_to_current_session")),
        ("await_result", flag("await_result")),
        (
            "target_project_id",
            json!(args.get("project_id").and_then(Value::as_i64)),
        ),
        ("target_project_path", text("project_path")),
        ("node", text("node")),
    ]
}

/// Peer handoff handles pushed_branch first, then reuses the local modes
/// and their legacy aliases for every other branch.
pub(super) fn local_branch_mode(
    mode: Option<&str>,
    has_reuse_branch: bool,
) -> Result<&'static str, String> {
    match mode.unwrap_or("none") {
        "none" | "skip" => Ok("skip"),
        "new" | "new_project_branch" | "new_worktree" => Ok("new"),
        "reuse" | "reuse_worktree" => {
            if !has_reuse_branch {
                return Err("branch.reuse_branch is required for reuse_worktree".into());
            }
            Ok("reuse")
        }
        "pushed_branch" => {
            Err("pushed_branch places a session on another machine: pass node".into())
        }
        other => Err(format!("unsupported branch mode '{other}'")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn decoded(args: Value) -> Value {
        spawn_arguments(&args)
            .into_iter()
            .map(|(key, value)| (key.to_owned(), value))
            .collect()
    }

    #[test]
    fn only_typed_scalars_and_verbatim_nested_arguments_reach_the_service() {
        let request = decoded(json!({
            "source_feature_id": 3, "source_session_id": 5, "user_initiated": true,
            "profile": "private", "start_archived": true,
            "title": 4, "initial_message": "  first\n", "provider": false,
            "model": ["invalid"], "thinking_level": "high", "permission_mode": "inherit",
            "codex_permission_mode": "default", "source_note": "note", "follow": {"merge": 0},
            "branch": null, "await_result": "true", "link_to_current_session": false,
            "project_id": 3.5, "project_path": "/repo", "node": "another"
        }));
        assert_eq!(
            request,
            json!({
                "title": null, "initial_message": "  first\n", "branch": null, "provider": null,
                "model": null, "thinking_level": "high", "permission_mode": "inherit",
                "codex_permission_mode": "default", "read_only": null, "source_note": "note", "follow": {"merge": 0},
                "link_to_current_session": false, "await_result": null, "target_project_id": null,
                "target_project_path": "/repo", "node": "another"
            })
        );
    }

    #[test]
    fn branch_defaults_aliases_and_local_errors_are_stable() {
        let request = decoded(json!({}));
        assert_eq!(request["branch"], json!({}));
        assert_eq!(local_branch_mode(None, false).unwrap(), "skip");
        for (alias, expected) in [
            ("none", "skip"),
            ("skip", "skip"),
            ("new", "new"),
            ("new_project_branch", "new"),
            ("new_worktree", "new"),
            ("reuse", "reuse"),
            ("reuse_worktree", "reuse"),
        ] {
            assert_eq!(local_branch_mode(Some(alias), true).unwrap(), expected);
        }
        for (mode, expected) in [
            (
                "reuse",
                "branch.reuse_branch is required for reuse_worktree",
            ),
            (
                "reuse_worktree",
                "branch.reuse_branch is required for reuse_worktree",
            ),
            (
                "pushed_branch",
                "pushed_branch places a session on another machine: pass node",
            ),
            (" new ", "unsupported branch mode ' new '"),
        ] {
            assert_eq!(local_branch_mode(Some(mode), false).unwrap_err(), expected);
        }
    }
}
