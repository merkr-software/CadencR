//! The tools each built-in server exposes, in catalog order. The `mcp` domain
//! builds its schemas from these lists.

/// Opens an arbitrary external web URL. Unlike the other browser tools this one
/// is deliberately NOT auto-trusted, so it goes through each provider's normal
/// permission flow (see `is_auto_trusted_browser_tool`).
pub const BROWSER_OPEN_EXTERNAL_URL: &str = "browser_open_external_url";

pub const BROWSER_TOOL_NAMES: [&str; 15] = [
    "browser_list_tabs",
    "browser_open_url",
    BROWSER_OPEN_EXTERNAL_URL,
    "browser_get_console",
    "browser_get_network",
    "browser_get_snapshot",
    "browser_screenshot",
    "browser_click",
    "browser_fill",
    "browser_hover",
    "browser_type",
    "browser_keypress",
    "browser_wait_for",
    "browser_evaluate",
    "browser_select_element_context",
];

pub const PROJECT_TOOL_NAMES: [&str; 29] = [
    "project_list_sessions",
    "project_read_session",
    "project_read_session_tail",
    "project_get_session_status",
    "project_read_session_outcomes",
    "project_get_worktree_status",
    "project_find_related_sessions",
    "project_compare_sessions",
    "project_link_sessions",
    "project_list_agent_providers",
    "project_spawn_session",
    "project_send_session_message",
    "project_list_pending_gates",
    "project_respond_gate",
    "project_create_schedule",
    "project_list_schedules",
    "project_update_schedule",
    "project_delete_schedule",
    "project_archive_session",
    "project_merge_session",
    "project_get_settings",
    "project_update_settings",
    "project_get_ui_catalog",
    "project_ask_ui",
    "project_visual_create",
    "project_visual_edit",
    "project_visual_read",
    "project_report_review_findings",
    "project_set_goal",
];

pub const WORKSPACE_TOOL_NAMES: [&str; 13] = [
    "workspace_list_projects",
    "workspace_list_conversations",
    "workspace_read_session",
    "workspace_read_sessions",
    "workspace_read_session_outcomes",
    "workspace_session_graph",
    "workspace_recent_activity",
    "workspace_send_session_message",
    "workspace_update_session",
    "workspace_archive_session",
    "workspace_unarchive_session",
    "workspace_get_settings",
    "workspace_update_settings",
];

/// Browser tools that are auto-approved without prompting the user (Cadencr's
/// special trust for its own dev-server tooling). The external-URL opener is the
/// exclusions: external navigation and arbitrary JavaScript must follow the
/// provider's normal permission flow instead.
pub fn is_auto_trusted_browser_tool(tool: &str) -> bool {
    BROWSER_TOOL_NAMES.contains(&tool)
        && !matches!(tool, BROWSER_OPEN_EXTERNAL_URL | "browser_evaluate")
}

#[cfg(test)]
mod tests {
    use super::{is_auto_trusted_browser_tool, BROWSER_OPEN_EXTERNAL_URL, BROWSER_TOOL_NAMES};

    #[test]
    fn browser_tool_names_include_mvp_surface() {
        assert!(BROWSER_TOOL_NAMES.contains(&"browser_list_tabs"));
        assert!(BROWSER_TOOL_NAMES.contains(&"browser_click"));
        assert!(BROWSER_TOOL_NAMES.contains(&"browser_select_element_context"));
    }

    #[test]
    fn browser_tool_names_include_inspection_surface() {
        assert!(BROWSER_TOOL_NAMES.contains(&"browser_get_snapshot"));
        assert!(BROWSER_TOOL_NAMES.contains(&"browser_screenshot"));
        assert!(BROWSER_TOOL_NAMES.contains(&"browser_evaluate"));
    }

    #[test]
    fn browser_tool_names_include_interaction_surface() {
        assert!(BROWSER_TOOL_NAMES.contains(&"browser_fill"));
        assert!(BROWSER_TOOL_NAMES.contains(&"browser_hover"));
        assert!(BROWSER_TOOL_NAMES.contains(&"browser_wait_for"));
    }

    #[test]
    fn external_open_url_tool_is_exposed_but_not_auto_trusted() {
        // Exposed by the server, but excluded from the auto-trust set so it
        // follows each provider's normal permission flow.
        assert!(BROWSER_TOOL_NAMES.contains(&BROWSER_OPEN_EXTERNAL_URL));
        assert!(!is_auto_trusted_browser_tool(BROWSER_OPEN_EXTERNAL_URL));
        assert!(!is_auto_trusted_browser_tool("browser_evaluate"));
        assert!(is_auto_trusted_browser_tool("browser_open_url"));
        assert!(is_auto_trusted_browser_tool("browser_click"));
    }
}
