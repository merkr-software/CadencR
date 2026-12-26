//! What each tool of the three servers does to the world, as MCP annotations.
//!
//! A client that reads no annotation must assume the worst (destructive, open
//! world) and may ask for an approval before every call, a local read included.
//! The hints must stay honest: a client can skip that approval because of them.
//! A tool belongs to exactly one list below, which a test checks.

use rmcp::model::{Tool, ToolAnnotations};
use serde_json::Value;

/// Read CadencR's own data and change nothing: its database, settings and live
/// state, on this machine or, with `node`, on another of the user's machines.
/// The audit rows the service keeps do not count as a change.
const CADENCR_READS: &[&str] = &[
    "project_list_sessions",
    "project_read_session",
    "project_read_session_tail",
    "project_get_session_status",
    "project_read_session_outcomes",
    "project_get_worktree_status",
    "project_find_related_sessions",
    "project_compare_sessions",
    "project_list_pending_gates",
    "project_list_schedules",
    "project_get_settings",
    "project_get_ui_catalog",
    "project_visual_read",
    "workspace_list_projects",
    "workspace_list_conversations",
    "workspace_read_session",
    "workspace_read_sessions",
    "workspace_read_session_outcomes",
    "workspace_session_graph",
    "workspace_recent_activity",
    "workspace_get_settings",
];

/// Change nothing either, but report what the outside world says: the page of
/// a Browser tab, or the model catalogs the provider CLIs fetch.
const OUTSIDE_READS: &[&str] = &[
    "project_list_agent_providers",
    "browser_list_tabs",
    "browser_get_console",
    "browser_get_network",
];

/// Only add something: a visual, a review finding, a new version of one (the older ones stay), or
/// a question to the user.
const ADDITIONS: &[&str] = &[
    "project_ask_ui",
    "project_report_review_findings",
    "project_visual_create",
    "project_visual_edit",
];

/// Everything else acts on other conversations, the repository, the settings
/// or a web page. They say only that they are not reads and keep MCP's
/// cautious defaults for the rest, so a client applies its approval policy.
/// The last three change nothing in the page's data, but a client may run reads
/// of one turn in parallel and these need their turn: a screenshot must not be
/// taken before the wait it follows ends, an element screenshot scrolls the
/// page, and a snapshot replaces the refs of the one before.
const ACTIONS: &[&str] = &[
    "project_link_sessions",
    "project_spawn_session",
    "project_send_session_message",
    "project_respond_gate",
    "project_create_schedule",
    "project_update_schedule",
    "project_delete_schedule",
    "project_archive_session",
    "project_merge_session",
    "project_set_goal",
    "project_update_settings",
    "workspace_send_session_message",
    "workspace_update_session",
    "workspace_archive_session",
    "workspace_unarchive_session",
    "workspace_update_settings",
    "browser_open_url",
    "browser_open_external_url",
    "browser_click",
    "browser_fill",
    "browser_hover",
    "browser_type",
    "browser_keypress",
    "browser_evaluate",
    "browser_select_element_context",
    "browser_wait_for",
    "browser_get_snapshot",
    "browser_screenshot",
];

/// A catalog entry with its annotations.
pub(super) fn annotated_tool(name: &'static str, description: &'static str, schema: Value) -> Tool {
    let schema: serde_json::Map<String, Value> =
        serde_json::from_value(schema).expect("schema must be an object");
    let mut tool = Tool::new(name, description, schema);
    tool.annotations = annotations(name);
    tool
}

/// `None` for a tool in no list: MCP's cautious defaults apply.
fn annotations(name: &str) -> Option<ToolAnnotations> {
    let read_only = ToolAnnotations::new().read_only(true);
    let not_read_only = ToolAnnotations::new().read_only(false);
    if CADENCR_READS.contains(&name) {
        Some(read_only.open_world(false))
    } else if OUTSIDE_READS.contains(&name) {
        Some(read_only.open_world(true))
    } else if ADDITIONS.contains(&name) {
        Some(not_read_only.destructive(false).open_world(false))
    } else if ACTIONS.contains(&name) {
        Some(not_read_only)
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::mcp::control_grant::McpControlServer;
    use crate::domain::mcp::read_audit::is_read_tool;

    fn catalog() -> Vec<Tool> {
        [
            super::super::browser::tools(),
            super::super::project_schema::tools(),
            super::super::workspace::tools(),
        ]
        .concat()
    }

    /// A new tool must be put in a list on purpose, and a removed one taken out.
    #[test]
    fn every_tool_of_the_three_catalogs_is_classified_exactly_once() {
        let mut classified = [CADENCR_READS, OUTSIDE_READS, ADDITIONS, ACTIONS].concat();
        let catalog = catalog();
        let mut advertised: Vec<&str> = catalog.iter().map(|tool| tool.name.as_ref()).collect();
        classified.sort_unstable();
        advertised.sort_unstable();
        assert_eq!(advertised, classified);
    }

    #[test]
    fn every_tool_audited_as_a_read_is_read_only() {
        let mut audited = 0;
        for tool in catalog() {
            let name = tool.name.as_ref();
            if [McpControlServer::Project, McpControlServer::Workspace]
                .into_iter()
                .any(|server| is_read_tool(server, name))
            {
                audited += 1;
                let hints = tool.annotations.expect(name);
                assert_eq!(hints.read_only_hint, Some(true), "{name}");
            }
        }
        assert!(audited > 0);
    }
}
