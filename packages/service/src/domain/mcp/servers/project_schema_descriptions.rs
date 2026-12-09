use crate::domain::agents::providers::{provider_alias_metadata, valid_provider_ids};
use crate::domain::mcp::settings_tool::SettingsTool;

pub(super) fn tool_description(name: &str) -> &'static str {
    match name {
        "project_list_sessions" => "List recent sessions in this project. Check it before spawning to avoid duplicate work.",
        "project_read_session" => "Read a session of this project, paginated and filtered.",
        "project_read_session_tail" => "Recovery/debug read after a cursor. Followed gates and awaited replies arrive automatically: never poll a child's tail.",
        "project_get_session_status" => "Recovery snapshot of one session's status. Followed events arrive automatically: never poll status to wait for a child.",
        "project_get_worktree_status" => "Worktree path, branch, and dirty-file ownership of sessions in this project.",
        "project_find_related_sessions" => "Search this project's session history for related work before spawning or editing.",
        "project_compare_sessions" => "Compare two sessions of this project and their worktree status.",
        "project_link_sessions" => "Record an explicit relationship between two sessions of this project.",
        "project_list_agent_providers" => "List canonical provider ids, models, and each model's thinking levels for project_spawn_session. A long catalog lists only its default model unless provider or query asks for more.",
        "project_spawn_session" => "Create a CadencR session, in your own project unless project_id or project_path selects another (see workspace_list_projects). With follow, the child's <cadencr-gate> and <cadencr-reply> events steer your current turn: do not poll status, tails, or pending gates.",
        "project_send_session_message" => "Send a provenance-tracked message to another session of this project. It steers the active target turn by default.",
        "project_list_pending_gates" => "Recovery only, after a missed or stale notification: list a linked child's pending gates. A live <cadencr-gate> already holds the request id, kind, options, and payload; never poll this tool.",
        "project_respond_gate" => "Answer a linked child's gate with the session id, request id, kind, and payload of its automatically delivered <cadencr-gate>.",
        "project_create_schedule"
        | "project_list_schedules"
        | "project_update_schedule"
        | "project_delete_schedule" => super::super::project_schedule_schema::description(name),
        "project_archive_session" => super::super::project_archive_schema::DESCRIPTION,
        "project_merge_session" => super::super::project_merge_schema::DESCRIPTION,
        "project_get_ui_catalog" | "project_ask_ui" => {
            super::super::project_ui_schema::description(name)
        }
        "project_get_settings" => {
            super::super::settings_schema::get_description(SettingsTool::Project)
        }
        "project_update_settings" => {
            super::super::settings_schema::update_description(SettingsTool::Project)
        }
        _ => "Coordinate CadencR sessions in the current project.",
    }
}

pub(super) fn property_description(tool_name: &str, property: &str) -> String {
    match (tool_name, property) {
        ("project_list_agent_providers", "provider") => "Provider id or alias: list only it, with its whole model catalog.".into(),
        ("project_list_agent_providers", "query") => "Case-insensitive text: list only models whose id or label contains it (long results are cut; add provider for all).".into(),
        ("project_spawn_session", "provider") => "Canonical provider id; common aliases are normalized.".into(),
        ("project_spawn_session", "project_id") => "Target project id from workspace_list_projects; omit for your own project.".into(),
        ("project_spawn_session", "project_path") => "Alternative to project_id: a registered project root path exactly as workspace_list_projects shows it. If both are given they must agree.".into(),
        ("project_spawn_session", "model") => model_description(),
        ("project_spawn_session", "thinking_level") => "One of the target provider/model pair's thinking_levels from project_list_agent_providers. Omitted: the last selection for that provider/model, else its default_thinking_level (a configuration profile keeps its own level).".into(),
        ("project_spawn_session", "follow") => "Reactive subscription; do not poll. Without follow, only gates are followed. A deliberate child stop is not a failure: completion stays armed for a later resumed result.".into(),
        ("project_spawn_session", "permission_mode") => "Omit for the provider default; \"inherit\" copies your own mode (same provider only).".into(),
        ("project_spawn_session", "link_to_current_session") => "Legacy alias of follow.gates, read only without follow.".into(),
        ("project_spawn_session", "await_result") => "Legacy alias of follow.completion, read only without follow.".into(),
        ("project_spawn_session", "title") => "Session title.".into(),
        ("project_spawn_session", "initial_message") => "First user message. Pass it as structured argument data; serialize complete arguments safely instead of interpolating this message into source code.".into(),
        ("project_spawn_session", "codex_permission_mode") => "Legacy access mode: default, autoReview, or fullAccess.".into(),
        ("project_spawn_session", "branch") => "Worktree/branch of the new session.".into(),
        ("project_respond_gate", "request_id") => "Request id from the <cadencr-gate>.".into(),
        ("project_respond_gate", "decision") => "Answer matching the gate kind: permission, plan, or question.".into(),
        (_, "session_id" | "target_session_id" | "left_session_id" | "right_session_id") => "Session id in this project.".into(),
        (_, "limit") => "Maximum rows/messages (clamped).".into(),
        (_, "cursor") => "The previous page's next_cursor, unchanged.".into(),
        (_, "query") => "Full-text search query.".into(),
        (_, "roles") => "Message roles to keep, e.g. user, assistant, tool.".into(),
        (_, "message_types") => "message_type values to keep, e.g. text, tool_call, tool_result.".into(),
        (_, "after_message_id") => "Messages after this id. Recovery/debug only for followed children; do not poll.".into(),
        (_, "before_message_id") => "Messages before this id.".into(),
        (_, "include_tool_details") => "Include full tool payloads (can be large).".into(),
        (_, "include_metadata") => "Include provenance metadata.".into(),
        (_, "snippet_chars") => "Maximum characters per result snippet.".into(),
        (_, "link_type") => "Relationship to record.".into(),
        (_, "note" | "source_note") => "Short provenance note: why this link or session exists.".into(),
        _ => format!("Input parameter `{property}` for {tool_name}."),
    }
}

fn model_description() -> String {
    let guidance = valid_provider_ids()
        .into_iter()
        .filter_map(|provider_id| provider_alias_metadata(&provider_id))
        .map(|metadata| format!("{}: {}", metadata.provider_id, metadata.model_guidance))
        .collect::<Vec<_>>()
        .join(" ");
    format!("Provider-specific model id. {guidance} Call project_list_agent_providers when unsure.")
}
