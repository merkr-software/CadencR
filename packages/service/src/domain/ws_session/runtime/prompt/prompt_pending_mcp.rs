use super::prompt_pending::PendingPromptContext;
use super::runtime_mcp::{
    attach_current_cadencr_browser_mcp, attach_current_cadencr_orchestration_mcps,
    attach_current_cadencr_project_mcp, attach_current_cadencr_workspace_mcp, McpSettings,
};
use crate::domain::agents::adapter::RuntimeSpawnConfig;
use crate::domain::conversations::state::ConversationsContext;
use crate::error::AppError;

pub(in crate::domain::ws_session) fn attach_cadencr_mcp(
    context: &mut PendingPromptContext,
) -> Result<(), AppError> {
    attach_cadencr_mcp_to(
        &context.app_state,
        context.feature_id,
        context.db_session_id,
        &mut context.options,
    )
}

/// Attach the enabled Cadencr MCP servers of one conversation's session to
/// `options`: the same servers, and grants, for a prompt and its prewarm.
pub(in crate::domain::ws_session) fn attach_cadencr_mcp_to(
    app_state: &ConversationsContext,
    feature_id: i64,
    session_id: i64,
    options: &mut RuntimeSpawnConfig,
) -> Result<(), AppError> {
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
