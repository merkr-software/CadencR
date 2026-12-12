use serde_json::{json, Value};

pub(super) const DESCRIPTION: &str = "Archive another conversation of this project, with the options of CadencR's Archive dialog: it leaves the sidebar's active list and stays restorable. Not your own, nor one whose agent is working or waiting on a gate. Cleanup options apply to that conversation only (not archived relatives), run after the archive, and report each step as done, skipped, pending (browser tabs wait for the desktop app, the branch for its worktree), blocked, or failed. A blocked worktree (uncommitted changes) or branch (unmerged) is removed only by retrying with its force flag. The user can finish a recorded cleanup from CadencR. Tell the user what you archived and removed.";

pub(super) fn schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "session_id": { "type": "number", "description": "Session id in this project, not your own." },
            "include_parent": { "type": "boolean", "default": false, "description": "Also archive the conversation that spawned or handed off to it (refused if that is yours)." },
            "include_descendants": { "type": "boolean", "default": false, "description": "Also archive what it spawned or handed off to, recursively." },
            "kill_terminals": { "type": "boolean", "default": false, "description": "Kill its terminal shells." },
            "close_browser_tabs": { "type": "boolean", "default": false, "description": "Close its CadencR browser tabs." },
            "remove_worktree": { "type": "boolean", "default": false, "description": "Remove its worktree, keeping the branch (skipped in the main checkout)." },
            "remove_branch": { "type": "boolean", "default": false, "description": "Delete its feature branch (its worktree is removed first). Unmerged needs force_remove_branch; default and target branches are never deleted." },
            "force_remove_worktree": { "type": "boolean", "default": false, "description": "Remove the worktree and lose its uncommitted/untracked changes. Only after a blocked attempt and checking they aren't needed. The project's destroy commands still run first; if they fail, the worktree is kept." },
            "force_remove_branch": { "type": "boolean", "default": false, "description": "Delete the branch and lose its unmerged commits. Only after a blocked attempt and checking they aren't needed (e.g. a squash-merged PR)." }
        },
        "required": ["session_id"]
    })
}

#[cfg(test)]
mod tests {
    #[test]
    fn project_archive_session_mirrors_the_archive_dialog_options() {
        let tool = super::super::project_schema::tools()
            .into_iter()
            .find(|tool| tool.name == "project_archive_session")
            .expect("project_archive_session tool");
        let schema = serde_json::to_value(&tool.input_schema).expect("schema json");

        assert_eq!(schema["required"], serde_json::json!(["session_id"]));
        for option in [
            "include_parent",
            "include_descendants",
            "kill_terminals",
            "close_browser_tabs",
            "remove_worktree",
            "remove_branch",
            "force_remove_worktree",
            "force_remove_branch",
        ] {
            assert_eq!(schema["properties"][option]["type"], "boolean", "{option}");
            assert_eq!(schema["properties"][option]["default"], false, "{option}");
        }
    }
}
