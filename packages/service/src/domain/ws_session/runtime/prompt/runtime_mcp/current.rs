use super::attach::{
    attach_cadencr_browser_mcp, attach_cadencr_orchestration_mcps, attach_cadencr_project_mcp,
    attach_cadencr_workspace_mcp,
};
use crate::domain::agents::adapter::RuntimeSpawnConfig;
use std::collections::HashMap;

pub(in crate::domain::ws_session::runtime::prompt) fn attach_current_cadencr_browser_mcp(
    config: &mut RuntimeSpawnConfig,
    db_path: &str,
    feature_id: i64,
    browser_env: Option<HashMap<String, String>>,
) -> Result<(), String> {
    let command = current_service_command()?;
    attach_cadencr_browser_mcp(config, db_path, feature_id, &command, browser_env)
}

pub(in crate::domain::ws_session::runtime::prompt) fn attach_current_cadencr_orchestration_mcps(
    config: &mut RuntimeSpawnConfig,
    db_path: &str,
    feature_id: i64,
    source_session_id: i64,
    browser_env: Option<HashMap<String, String>>,
    service_url: &str,
    control_token: &str,
) -> Result<(), String> {
    let command = current_service_command()?;
    attach_cadencr_orchestration_mcps()
        .config(config)
        .db_path(db_path)
        .feature_id(feature_id)
        .source_session_id(source_session_id)
        .command(&command)
        .maybe_browser_env(browser_env)
        .service_url(service_url)
        .control_token(control_token)
        .call()
}

pub(in crate::domain::ws_session::runtime::prompt) fn attach_current_cadencr_project_mcp(
    config: &mut RuntimeSpawnConfig,
    db_path: &str,
    feature_id: i64,
    source_session_id: i64,
    service_url: &str,
    control_token: &str,
) -> Result<(), String> {
    let command = current_service_command()?;
    attach_cadencr_project_mcp(
        config,
        db_path,
        feature_id,
        source_session_id,
        &command,
        service_url,
        control_token,
    )
}

pub(in crate::domain::ws_session::runtime::prompt) fn attach_current_cadencr_workspace_mcp(
    config: &mut RuntimeSpawnConfig,
    db_path: &str,
    feature_id: i64,
    source_session_id: i64,
    service_url: &str,
    control_token: &str,
) -> Result<(), String> {
    let command = current_service_command()?;
    attach_cadencr_workspace_mcp(
        config,
        db_path,
        feature_id,
        source_session_id,
        &command,
        service_url,
        control_token,
    )
}

fn current_service_command() -> Result<String, String> {
    let current_exe = std::env::current_exe()
        .map_err(|error| format!("Could not resolve Cadencr service executable: {error}"))?;
    Ok(current_exe.to_string_lossy().into_owned())
}
