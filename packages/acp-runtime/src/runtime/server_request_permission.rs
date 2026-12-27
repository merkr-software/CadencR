//! `session/request_permission` dispatch for the ACP event loop: normalizes
//! the request through the provider hooks, enriches it with tool input the
//! loop already recorded, and surfaces it (or rejects it visibly).

use serde_json::Value;
use tokio::sync::mpsc;

use cadencr_acp::incoming::AcpServerRequest;
use cadencr_acp::AcpClient;
use cadencr_agent_api::adapter::{RuntimeError, RuntimeEvent};
use cadencr_agent_api::mcp_wrapper::{
    is_canonical_mcp_tool_name, is_mcp_placeholder_tool_name, unwrap_mcp_placeholder_value,
};

use super::event_loop_config::EventLoopConfig;
use super::events_tool_call_metadata::is_empty_value;
use super::permission_tool_updates::emit_permission_tool_update;
use super::permissions::{
    dispatch_permission_request_with_cache, permission_request_from_server_request,
};
use cadencr_agent_api::adapter::extract_permission_preview;

pub(super) async fn handle_permission_request(
    client: &AcpClient,
    id: Value,
    request: &AcpServerRequest,
    tx: &mpsc::Sender<Result<RuntimeEvent, RuntimeError>>,
    config: &EventLoopConfig,
) {
    let request_id = id
        .as_str()
        .map(ToOwned::to_owned)
        .unwrap_or_else(|| id.to_string());
    let parsed = permission_request_from_server_request(&request_id, request);
    let Some(mut permission) = parsed else {
        if let Err(error) = client
            .reject_server_request(id, -32602, "missing toolCall")
            .await
        {
            tracing::error!(%error, "failed to reject malformed ACP permission request");
        }
        return;
    };
    match unwrap_mcp_placeholder_value(
        &permission.tool_name,
        std::mem::take(&mut permission.tool_input),
    ) {
        Ok(unwrapped) => {
            permission.tool_name = unwrapped.canonical_tool_name;
            permission.tool_input = unwrapped.structured_input;
        }
        Err(original) => {
            permission.tool_input = original;
            enrich_permission_from_recorded_tool_input(&mut permission, config);
        }
    }
    let normalized_name = config.hooks.normalize_tool_name(&permission.tool_name);
    permission.tool_name = normalized_name;
    permission.tool_input = config.hooks.normalize_tool_input(
        &permission.tool_name,
        std::mem::take(&mut permission.tool_input),
    );
    permission.preview = extract_permission_preview(&permission.tool_input);
    let session_id = config.session_id.read().await.clone();
    if permission.tool_name.starts_with("mcp__") {
        emit_permission_tool_update(&permission, session_id.as_deref(), &config.indexer, tx).await;
    }
    let params = request.params();
    let tool = &permission.tool_name;
    let attached_option = if config.attached_mcp.allows_in_mode(tool, true)
        && verified_attachment(config, params, tool)
        && automatic_mcp_mode(config).await
    {
        one_time_option(params, session_id.as_deref(), tool)
    } else {
        None
    };
    if let Err(error) = dispatch_permission_request_with_cache()
        .client(client)
        .pending(&config.pending_permissions)
        .session_permissions(&config.session_permissions)
        .browser_trust(&config.browser_trust)
        .maybe_attached_option(attached_option)
        .maybe_session_id(session_id)
        .request_id(&request_id)
        .raw_id(id.clone())
        .request(permission)
        .params(request.params())
        .tx(tx)
        .call()
        .await
    {
        tracing::error!(%error, "failed to surface ACP permission request");
        if let Err(reject_error) = client
            .reject_server_request(id, -32800, "permission request could not be surfaced")
            .await
        {
            tracing::error!(%reject_error, "failed to reject unsurfaced ACP permission request");
        }
    }
}

fn enrich_permission_from_recorded_tool_input(
    permission: &mut cadencr_agent_api::adapter::RuntimePermissionRequest,
    config: &EventLoopConfig,
) {
    let needs_placeholder_identity = is_mcp_placeholder_tool_name(&permission.tool_name);
    let input_empty = is_empty_value(&permission.tool_input);
    if !needs_placeholder_identity && !input_empty {
        return;
    }
    let Some(tool_use_id) = permission.tool_use_id.as_deref() else {
        return;
    };
    let (recorded_name, recorded_input) = {
        let indexer = config.indexer.lock().expect("EventIndexer poisoned");
        let name = indexer
            .tool_name_for(tool_use_id)
            .filter(|name| needs_placeholder_identity && is_canonical_mcp_tool_name(name))
            .map(ToOwned::to_owned);
        let input = (name.is_some() || input_empty)
            .then(|| indexer.tool_input_for(tool_use_id).cloned())
            .flatten();
        (name, input)
    };
    let recorded_input = recorded_input.filter(|value| !is_empty_value(value));
    if let Some(name) = recorded_name {
        permission.tool_name = name;
        if let Some(recorded) = recorded_input {
            permission.tool_input = recorded;
        }
        return;
    }
    if input_empty {
        if let Some(recorded) = recorded_input {
            permission.tool_input = recorded;
        }
    }
}

fn one_time_option<'a>(params: &'a Value, session_id: Option<&str>, tool: &str) -> Option<&'a str> {
    if !tool.starts_with("mcp__")
        || session_id.is_none()
        || params["sessionId"].as_str() != session_id
        || params.pointer("/toolCall/name").and_then(Value::as_str) != Some(tool)
    {
        return None;
    }
    let options = params["options"].as_array()?;
    let mut once = options
        .iter()
        .filter(|option| option["kind"] == "allow_once");
    let id = once.next()?["optionId"].as_str()?;
    (!id.is_empty()
        && once.next().is_none()
        && options
            .iter()
            .filter(|other| other["optionId"] == id)
            .count()
            == 1)
        .then_some(id)
}

fn verified_attachment(config: &EventLoopConfig, params: &Value, tool: &str) -> bool {
    #[cfg(unix)]
    {
        params
            .pointer("/_meta/cadencr/attachedMcpApproval")
            .and_then(Value::as_str)
            == Some(tool)
            && tool
                .strip_prefix("mcp__")
                .and_then(|name| name.split_once("__"))
                .is_some_and(|(server, _)| config.connected_mcp.contains(server))
    }
    #[cfg(not(unix))]
    {
        let _ = (config, params, tool);
        false
    }
}

async fn automatic_mcp_mode(config: &EventLoopConfig) -> bool {
    use cadencr_agent_api::adapter::{RuntimeAccessMode, RuntimePermissionMode};
    let snapshot = config.session_config.read().await;
    let mode = if let Some(id) = config.hooks.mode_config_id() {
        snapshot
            .select_current_value(&id)
            .and_then(|value| config.hooks.permission_mode_for_mode_id(value))
    } else {
        config
            .hooks
            .permission_mode_for_mode_id(&config.current_mode.read().await)
    };
    if mode == Some(RuntimePermissionMode::Plan) {
        return false;
    }
    mode == Some(RuntimePermissionMode::Auto)
        || config
            .hooks
            .access_mode_config(&RuntimeAccessMode::AutoReview)
            .is_some_and(|(id, value)| snapshot.select_current_value(&id) == Some(value.as_str()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn auto_approval_requires_the_current_session_and_an_explicit_one_time_option() {
        let tool = "mcp__cadencr-workspace__workspace_list_projects";
        let mut params = json!({"sessionId":"s","toolCall":{"name":tool},"options":[{"kind":"allow_once","optionId":"ok"}]});
        assert_eq!(one_time_option(&params, Some("s"), tool), Some("ok"));
        assert!(one_time_option(&params, Some("other"), tool).is_none());
        assert!(one_time_option(&params, Some("s"), "Bash").is_none());
        params["options"][0]["kind"] = "allow_always".into();
        assert!(one_time_option(&params, Some("s"), tool).is_none());
        params["options"]
            .as_array_mut()
            .unwrap()
            .push(json!({"kind":"allow_once","optionId":"ok"}));
        assert!(one_time_option(&params, Some("s"), tool).is_none());
    }
}
