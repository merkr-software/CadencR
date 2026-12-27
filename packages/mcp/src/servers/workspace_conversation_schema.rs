//! The workspace tools that see and change conversations as the sidebar does.

use serde_json::{json, Value};

pub(super) fn description(name: &str) -> Option<&'static str> {
    Some(match name {
        "workspace_list_conversations" => "List a project's conversations as its sidebar shows them, latest activity first: title, label, archived, pending gate (question, or permission, which includes a plan to approve), last message time, worktree, recorded branch, and the session to pass to other tools (null if never started). Also returns every label used in the project: follow the user's existing ones.",
        "workspace_update_session" => "Rename a conversation of any project and/or set its sidebar label, like the user does; allowed while its agent works. Automatic naming no longer replaces a title set here.",
        "workspace_archive_session" => super::project_archive_schema::WORKSPACE_DESCRIPTION,
        "workspace_unarchive_session" => "Bring an archived conversation of any project back to the sidebar's active list and abandon its unfinished cleanup. Its schedules stay paused, and a removed worktree or branch is not restored.",
        _ => return None,
    })
}

pub(super) fn schema(name: &str) -> Option<Value> {
    Some(match name {
        "workspace_list_conversations" => json!({
            "type": "object",
            "properties": {
                "project_id": { "type": "number", "description": "Project id from workspace_list_projects. Default: your project." },
                "include_archived": { "type": "boolean", "default": false, "description": "Also list archived conversations." },
                "active_since": { "type": "string", "description": "Only conversations with a message since this ISO 8601 date or time (UTC without an offset)." },
                "limit": { "type": "number" },
                "cursor": {
                    "type": "object",
                    "properties": {
                        "before_activity_at": { "type": "string" },
                        "before_conversation_id": { "type": "number" }
                    }
                }
            }
        }),
        "workspace_update_session" => json!({
            "type": "object",
            "properties": {
                "session_id": session_id("Session id of the conversation, in any project."),
                "title": { "type": "string", "description": "New title. Omit to keep it." },
                "label": { "type": ["string", "null"], "description": "Any text; null or blank clears it. Omit to keep it." }
            },
            "required": ["session_id"]
        }),
        "workspace_archive_session" => {
            super::project_archive_schema::schema("Session id in any project, not your own.")
        }
        "workspace_unarchive_session" => json!({
            "type": "object",
            "properties": {
                "session_id": session_id("Session id of the archived conversation, in any project.")
            },
            "required": ["session_id"]
        }),
        _ => return None,
    })
}

fn session_id(description: &str) -> Value {
    json!({ "type": "number", "description": description })
}
