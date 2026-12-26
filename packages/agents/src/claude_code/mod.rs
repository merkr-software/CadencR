//! Host integrations for the standalone Claude Code runtime.

pub(crate) mod auth_status;
mod cli_processes;
pub mod config_dir;
pub mod custom_models;
pub mod extensions;
mod profile_adapter;
pub mod profiles;
pub(crate) mod relocation;
pub mod routes;
pub mod updates;

pub use super::process_sessions::new as child_session;
pub use cli_processes::CliProcesses;
pub use config_dir::{
    for_env as config_dir_for_env, for_profile as config_dir_for_profile, transcripts_dir,
    user_file_for_env,
};
pub use profile_adapter::{profile_env, ClaudeProfiles};

/// Persisted provider id used by imports and host-owned profiles.
pub const PROVIDER_ID: &str = "claude_code";

#[cfg(test)]
mod permission_tests {
    use crate::assembly::claude_code::HOST;
    use crate::builtin_mcp;
    use cadencr_claude_code::ClaudeCanUseToolAdapter;
    use serde_json::json;

    struct DenyPermission;

    #[async_trait::async_trait]
    impl crate::adapter::RuntimeToolPermissionHandler for DenyPermission {
        async fn can_use_tool(
            &self,
            request: crate::adapter::RuntimeToolPermissionRequest,
        ) -> crate::adapter::RuntimeToolPermissionResult {
            crate::adapter::RuntimeToolPermissionResult::Deny {
                message: "asked the user".into(),
                interrupt: None,
                tool_use_id: Some(request.tool_use_id),
            }
        }
    }

    async fn browser_tool_decision(
        mcp_servers: Option<
            &std::collections::HashMap<String, crate::adapter::RuntimeMcpServerConfig>,
        >,
    ) -> claude_agent_sdk_rs::PermissionResult {
        let adapter = ClaudeCanUseToolAdapter::shared(
            std::sync::Arc::new(DenyPermission),
            (HOST.mcp_approval)(mcp_servers),
            Default::default(),
        );
        adapter
            .can_use_tool(claude_agent_sdk_rs::PermissionRequest {
                tool_name: "mcp__cadencr-browser__browser_open_url".into(),
                input: json!({ "url": "http://localhost:1420" }),
                tool_use_id: "tool-browser".into(),
                agent_id: None,
                suggestions: None,
                blocked_path: None,
                decision_reason: None,
            })
            .await
    }

    #[tokio::test]
    async fn auto_mode_change_controls_project_approvals_in_the_same_callback() {
        let injected = builtin_mcp::trusted::test_support::injected_servers(&["project"]);
        let automatic = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let callback = ClaudeCanUseToolAdapter::shared(
            std::sync::Arc::new(DenyPermission),
            (HOST.mcp_approval)(Some(&injected)),
            automatic.clone(),
        );
        for (enabled, tool, child, blocked, reason, allowed) in [
            (false, "project_list_sessions", None, None, None, false),
            (true, "project_list_sessions", None, None, None, true),
            (
                true,
                "project_list_sessions",
                Some("child"),
                None,
                None,
                false,
            ),
            (
                true,
                "project_list_sessions",
                None,
                Some("/protected"),
                None,
                false,
            ),
            (
                true,
                "project_list_sessions",
                None,
                None,
                Some("review"),
                false,
            ),
            (true, "project_respond_gate", None, None, None, false),
            (false, "project_list_sessions", None, None, None, false),
        ] {
            automatic.store(enabled, std::sync::atomic::Ordering::Release);
            let result = callback
                .can_use_tool(claude_agent_sdk_rs::PermissionRequest {
                    tool_name: format!("mcp__cadencr-project__{tool}"),
                    input: json!({}),
                    tool_use_id: "call".into(),
                    agent_id: child.map(str::to_owned),
                    suggestions: None,
                    blocked_path: blocked.map(str::to_owned),
                    decision_reason: reason.map(str::to_owned),
                })
                .await;
            match result {
                claude_agent_sdk_rs::PermissionResult::Allow {
                    updated_permissions,
                    ..
                } => {
                    assert!(allowed, "unexpected automatic approval of {tool}");
                    assert!(updated_permissions.is_none());
                }
                claude_agent_sdk_rs::PermissionResult::Deny { .. } => {
                    assert!(!allowed, "unexpected refusal of {tool}");
                }
            }
        }
    }

    #[tokio::test]
    async fn browser_tools_skip_the_prompt_only_when_cadencr_attached_its_server() {
        let injected = builtin_mcp::trusted::test_support::injected_browser_servers();
        assert!(matches!(
            browser_tool_decision(Some(&injected)).await,
            claude_agent_sdk_rs::PermissionResult::Allow { .. }
        ));
        // A `cadencr-browser` from `.mcp.json` or the user's config, while
        // Cadencr's browser MCP is off, goes through the normal prompt.
        assert!(matches!(
            browser_tool_decision(None).await,
            claude_agent_sdk_rs::PermissionResult::Deny { .. }
        ));
    }
}
