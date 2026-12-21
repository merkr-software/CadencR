//! Host integrations for the standalone Claude Code runtime.

pub(crate) mod auth_status;
mod cli_processes;
pub(crate) mod config_dir;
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
mod adapter;
#[cfg(test)]
pub use adapter::CLAUDE_CODE_ADAPTER;
#[cfg(test)]
pub use cadencr_claude_code::ClaudeCodeSession;

#[cfg(test)]
pub(crate) fn seed_static_catalog_for_tests(models: Vec<super::runtime::ModelCatalogEntry>) {
    CLAUDE_CODE_ADAPTER.seed_models_for_tests(models);
}

#[cfg(test)]
mod permission_tests {
    use super::adapter::HOST;
    use cadencr_claude_code::ClaudeCanUseToolAdapter;
    use serde_json::json;

    struct DenyPermission;

    #[async_trait::async_trait]
    impl crate::domain::agents::adapter::RuntimeToolPermissionHandler for DenyPermission {
        async fn can_use_tool(
            &self,
            request: crate::domain::agents::adapter::RuntimeToolPermissionRequest,
        ) -> crate::domain::agents::adapter::RuntimeToolPermissionResult {
            crate::domain::agents::adapter::RuntimeToolPermissionResult::Deny {
                message: "asked the user".into(),
                interrupt: None,
                tool_use_id: Some(request.tool_use_id),
            }
        }
    }

    async fn browser_tool_decision(
        mcp_servers: Option<
            &std::collections::HashMap<
                String,
                crate::domain::agents::adapter::RuntimeMcpServerConfig,
            >,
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
        let injected = crate::domain::mcp::trusted::test_support::injected_servers(&["project"]);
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
        let injected = crate::domain::mcp::trusted::test_support::injected_browser_servers();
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

#[cfg(test)]
mod command_tests {
    use super::adapter::{ClaudeCodeAdapter, HOST};
    use super::{profiles, PROVIDER_ID};
    use crate::domain::agents::adapter::AgentRuntimeAdapter;
    use crate::domain::ws_session::slash_commands::{
        with_host_commands, SlashCommand, SlashCommandKind,
    };
    use std::path::Path;

    fn write(path: &Path, description: &str) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, format!("---\ndescription: {description}\n---\nBody")).unwrap();
    }

    async fn adapter_with_cli_cache(config: &Path, names: &[&str]) -> ClaudeCodeAdapter {
        let env = [("CLAUDE_CONFIG_DIR".into(), config.display().to_string())].into();
        profiles::upsert_profile("test", &env).await.unwrap();
        let adapter = ClaudeCodeAdapter::new(&HOST);
        adapter.seed_commands_for_tests(
            names
                .iter()
                .map(|name| claude_agent_sdk_rs::SlashCommand {
                    name: (*name).to_string(),
                    description: Some("from the CLI".to_string()),
                })
                .collect(),
        );
        adapter
    }

    async fn menu(adapter: &ClaudeCodeAdapter, cwd: &Path) -> Vec<SlashCommand> {
        let native = adapter
            .runtime_slash_commands_for_profile(cwd.to_str().unwrap(), Some("test"))
            .await
            .unwrap();
        with_host_commands(PROVIDER_ID, native)
    }

    fn entry<'a>(menu: &'a [SlashCommand], name: &str) -> &'a SlashCommand {
        let named: Vec<_> = menu.iter().filter(|command| command.name == name).collect();
        assert_eq!(named.len(), 1, "{name} must be offered exactly once");
        named[0]
    }

    #[tokio::test]
    async fn menu_tells_skills_from_commands_and_keeps_builtins_as_commands() {
        let root = tempfile::TempDir::new().unwrap();
        let config = root.path().join("config");
        let cwd = root.path().join("repo");
        write(&config.join("skills/user-skill/SKILL.md"), "user skill");
        write(
            &cwd.join(".claude/skills/repo-skill/SKILL.md"),
            "repo skill",
        );
        write(
            &cwd.join(".claude/commands/repo-command.md"),
            "repo command",
        );
        let adapter =
            adapter_with_cli_cache(&config, &["user-skill", "compact", "unknown-to-the-scan"])
                .await;
        let menu = menu(&adapter, &cwd).await;
        let native: Vec<_> = menu
            .iter()
            .filter(|command| command.kind != SlashCommandKind::Cadencr)
            .map(|command| (command.name.as_str(), command.kind))
            .collect();
        assert_eq!(
            native,
            [
                ("user-skill", SlashCommandKind::Skill),
                ("repo-skill", SlashCommandKind::Skill),
                ("repo-command", SlashCommandKind::Command),
                ("compact", SlashCommandKind::Command),
                ("unknown-to-the-scan", SlashCommandKind::Command),
            ]
        );
        assert_eq!(
            entry(&menu, "user-skill").description.as_deref(),
            Some("user skill")
        );
    }

    /// The CLI list is cached for the process; the scan runs on every listing.
    #[tokio::test]
    async fn a_cached_cli_list_never_turns_a_skill_back_into_a_command() {
        let cwd = tempfile::TempDir::new().unwrap();
        let name = "cadencr-test-late-skill";
        let adapter = adapter_with_cli_cache(&cwd.path().join("config"), &[name]).await;
        assert_eq!(
            entry(&menu(&adapter, cwd.path()).await, name).kind,
            SlashCommandKind::Command,
            "nobody can classify it before it is on disk"
        );

        write(
            &cwd.path().join(format!(".claude/skills/{name}/SKILL.md")),
            "late",
        );
        for _ in 0..2 {
            assert_eq!(
                entry(&menu(&adapter, cwd.path()).await, name).kind,
                SlashCommandKind::Skill
            );
        }
    }
}
