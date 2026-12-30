use super::prompt_pending::PendingPromptContext;
use super::prompt_suggestions::prompt_suggestions_enabled;
use super::runtime_mcp::{
    attach_current_cadencr_browser_mcp, attach_current_cadencr_orchestration_mcps,
    attach_current_cadencr_project_mcp, attach_current_cadencr_workspace_mcp, McpSettings,
};
use crate::error::AppError;
use crate::state::ConversationsContext;
use cadencr_agents::adapter::RuntimeSpawnConfig;

/// Give the spawn of a prompt what the user's settings decide.
pub(in crate::ws_session) fn apply_spawn_settings(
    context: &mut PendingPromptContext,
) -> Result<(), AppError> {
    apply_spawn_settings_to(
        &context.app_state,
        context.feature_id,
        context.db_session_id,
        &mut context.options,
    )
}

/// Set on `options` what the user's settings decide for one conversation's
/// session, the same for a prompt and its prewarm: whether it suggests next
/// messages, and the enabled Cadencr MCP servers with their grants.
pub(in crate::ws_session) fn apply_spawn_settings_to(
    app_state: &ConversationsContext,
    feature_id: i64,
    session_id: i64,
    options: &mut RuntimeSpawnConfig,
) -> Result<(), AppError> {
    options.prompt_suggestions = prompt_suggestions_enabled()?;
    attach_enabled_mcps(
        app_state,
        feature_id,
        session_id,
        options,
        McpSettings::read()?,
    )
    .map_err(|error| {
        AppError::coded(
            axum::http::StatusCode::INTERNAL_SERVER_ERROR,
            "MCP_ATTACH_ERROR",
            error,
        )
    })
}

fn attach_enabled_mcps(
    app_state: &ConversationsContext,
    feature_id: i64,
    session_id: i64,
    options: &mut RuntimeSpawnConfig,
    settings: McpSettings,
) -> Result<(), String> {
    let db_path = &app_state.db_path;
    let access = app_state.host.mcp_access(feature_id, session_id);
    match (settings.browser, settings.project) {
        (true, true) => attach_current_cadencr_orchestration_mcps(
            options,
            db_path,
            feature_id,
            session_id,
            app_state.host.browser_access(feature_id)?,
            &access.service_url,
            &access.project_token,
        )?,
        (true, false) => attach_current_cadencr_browser_mcp(
            options,
            db_path,
            feature_id,
            app_state.host.browser_access(feature_id)?,
        )?,
        (false, true) => attach_current_cadencr_project_mcp(
            options,
            db_path,
            feature_id,
            session_id,
            &access.service_url,
            &access.project_token,
        )?,
        (false, false) => {}
    }
    if settings.workspace {
        attach_current_cadencr_workspace_mcp(
            options,
            db_path,
            feature_id,
            session_id,
            &access.service_url,
            &access.workspace_token,
        )?;
    }
    Ok(())
}
