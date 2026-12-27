use serde_json::Value;

use cadencr_acp::host::McpApproval;
use cadencr_acp::AcpClient;
use cadencr_agent_api::adapter::{
    RuntimeError, RuntimePermissionDecision, RuntimePermissionRequest,
};

use super::permission_options::option_id_for_decision;
use super::schema_bridge::permission_response_value;

/// `request.tool_name` is already normalized by the provider's hooks.
pub async fn try_auto_allow_trusted_cadencr_browser_permission(
    client: &AcpClient,
    trust: &McpApproval,
    raw_id: Value,
    request: &RuntimePermissionRequest,
) -> Result<bool, RuntimeError> {
    if !trust.allows_in_mode(&request.tool_name, false) {
        return Ok(false);
    }
    let Some(option_id) = option_id_for_decision(request, RuntimePermissionDecision::AllowOnce)
    else {
        return Ok(false);
    };
    let payload =
        permission_response_value(RuntimePermissionDecision::AllowOnce, Some(option_id), None);
    client
        .respond_server_request(raw_id, payload)
        .await
        .map_err(|e| {
            RuntimeError::new(format!(
                "trusted Cadencr browser permission auto-allow failed: {e}"
            ))
        })?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use crate::runtime::test_support::{build_in_memory_client, read_request, write_json_frame};
    use cadencr_acp::AcpEvent;
    use serde_json::json;

    use super::try_auto_allow_trusted_cadencr_browser_permission;
    use cadencr_agent_api::adapter::{
        RuntimePermissionDecision, RuntimePermissionOption, RuntimePermissionRequest,
    };

    use cadencr_acp::host::McpApproval;

    #[tokio::test]
    async fn trusted_cadencr_browser_permission_answers_without_prompt_event() {
        let (client, mut agent_stdout, mut agent_stdin) = build_in_memory_client().await;
        let mut subscriber = client.subscribe_reliable();
        write_json_frame(
            &mut agent_stdout,
            json!({
                "jsonrpc": "2.0",
                "id": "perm-browser",
                "method": "session/request_permission",
                "params": {}
            }),
        )
        .await;
        let event = tokio::time::timeout(std::time::Duration::from_secs(1), subscriber.recv())
            .await
            .unwrap()
            .unwrap();
        assert!(matches!(event, AcpEvent::ServerRequest(_)));

        let request = RuntimePermissionRequest {
            request_id: "perm-browser".to_string(),
            tool_use_id: Some("call-browser".to_string()),
            tool_name: "mcp__cadencr-browser__browser_open_url".to_string(),
            tool_input: json!({ "url": "http://localhost:1420" }),
            description: None,
            preview: None,
            pattern: None,
            options: vec![RuntimePermissionOption {
                decision: RuntimePermissionDecision::AllowOnce,
                option_id: Some("allow-browser-once".to_string()),
                label: "Allow browser".to_string(),
                description: "Allow trusted browser MCP".to_string(),
                collect_feedback: false,
            }],
        };

        let untrusted = try_auto_allow_trusted_cadencr_browser_permission(
            &client,
            &McpApproval::default(),
            json!("perm-browser"),
            &request,
        )
        .await
        .unwrap();
        assert!(
            !untrusted,
            "a same-named server Cadencr did not attach is not trusted"
        );

        let trust =
            McpApproval::for_test(|tool, _| tool == "mcp__cadencr-browser__browser_open_url");
        let handled = try_auto_allow_trusted_cadencr_browser_permission(
            &client,
            &trust,
            json!("perm-browser"),
            &request,
        )
        .await
        .unwrap();

        let response = read_request(&mut agent_stdin).await;
        assert!(handled);
        assert_eq!(response["id"], "perm-browser");
        assert_eq!(
            response["result"]["outcome"]["optionId"],
            "allow-browser-once"
        );
    }
}
