use super::prompt_pending::PendingPromptContext;
use super::runtime_mcp::{
    attach_current_cadencr_browser_mcp, attach_current_cadencr_orchestration_mcps,
    attach_current_cadencr_project_mcp, attach_current_cadencr_workspace_mcp, McpSettings,
};
use crate::app_state::AppState;
use crate::domain::agents::adapter::RuntimeSpawnConfig;
use crate::domain::mcp::control_grant::{McpControlGrant, McpControlServer};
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
    app_state: &AppState,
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
    app_state: &AppState,
    feature_id: i64,
    session_id: i64,
    options: &mut RuntimeSpawnConfig,
    settings: McpSettings,
) -> Result<(), String> {
    let db_path = &app_state.db_path;
    let service_url = format!("http://127.0.0.1:{}", app_state.port);
    // One grant per subprocess, bound to this conversation, session and server.
    let grant = |server| {
        McpControlGrant {
            server,
            feature_id,
            session_id,
        }
        .mint(&app_state.mcp_control_secret)
    };
    let project_token = grant(McpControlServer::Project);
    let workspace_token = grant(McpControlServer::Workspace);
    match (settings.browser, settings.project) {
        (true, true) => attach_current_cadencr_orchestration_mcps(
            options,
            db_path,
            feature_id,
            session_id,
            app_state.browser_bridge_config()?,
            &service_url,
            &project_token,
        )?,
        (true, false) => attach_current_cadencr_browser_mcp(
            options,
            db_path,
            feature_id,
            app_state.browser_bridge_config()?,
        )?,
        (false, true) => attach_current_cadencr_project_mcp(
            options,
            db_path,
            feature_id,
            session_id,
            &service_url,
            &project_token,
        )?,
        (false, false) => {}
    }
    if settings.workspace {
        attach_current_cadencr_workspace_mcp(
            options,
            db_path,
            feature_id,
            session_id,
            &service_url,
            &workspace_token,
        )?;
    }
    Ok(())
}
