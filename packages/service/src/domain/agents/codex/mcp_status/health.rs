//! A Codex MCP server's status in Cadencr's terms, from one entry of
//! `mcpServerStatus/list`.

use std::collections::HashSet;

use codex_app_server_sdk_rs::CodexMcpServerStatus;

use crate::domain::agents::adapter::RuntimeMcpServerStatus;
use crate::domain::mcp::servers::cadencr_mcp_required_tools;

pub(in crate::domain::agents::codex) fn parse_mcp_server_statuses(
    response: &[CodexMcpServerStatus],
    expected_names: &[String],
) -> Vec<RuntimeMcpServerStatus> {
    let servers = response
        .iter()
        .map(McpServerHealth::from)
        .collect::<Vec<_>>();

    if expected_names.is_empty() {
        return servers
            .into_iter()
            .map(|server| RuntimeMcpServerStatus {
                status: server.status(),
                name: server.name,
            })
            .collect();
    }

    expected_names
        .iter()
        .map(|name| RuntimeMcpServerStatus {
            name: name.clone(),
            status: servers
                .iter()
                .find(|server| server.name == *name)
                .map_or_else(|| "unavailable".to_string(), McpServerHealth::status),
        })
        .collect()
}

pub(super) struct McpServerHealth {
    pub(super) name: String,
    pub(super) auth_ok: bool,
    pub(super) tools: HashSet<String>,
    /// The thread's connection to the server, when Codex reports one.
    runtime_status: Option<String>,
}

impl McpServerHealth {
    pub(super) fn from(status: &CodexMcpServerStatus) -> Self {
        let auth_ok = status.auth_status.as_deref() != Some("notLoggedIn");
        Self {
            name: status.name.clone(),
            auth_ok,
            tools: status.tool_names.iter().cloned().collect(),
            runtime_status: status.runtime_status.clone(),
        }
    }

    fn status(&self) -> String {
        if !self.runtime_failed()
            && self.auth_ok
            && cadencr_mcp_required_tools(&self.name)
                .iter()
                .all(|tool| self.tools.contains(*tool))
        {
            "connected".to_string()
        } else {
            "unavailable".to_string()
        }
    }
}

impl McpServerHealth {
    /// The thread's connection to the server ended or never came: its tools
    /// are not reachable, whatever the catalog says.
    fn runtime_failed(&self) -> bool {
        matches!(
            self.runtime_status.as_deref(),
            Some("failed" | "authenticationRequired" | "cancelled" | "disabled")
        )
    }
}

#[cfg(test)]
mod tests {
    use super::parse_mcp_server_statuses;
    use codex_app_server_sdk_rs::CodexMcpServerStatus;

    fn status(name: &str, auth_status: Option<&str>, tool_names: &[&str]) -> CodexMcpServerStatus {
        CodexMcpServerStatus {
            name: name.to_string(),
            auth_status: auth_status.map(ToOwned::to_owned),
            tool_names: tool_names.iter().map(|tool| (*tool).to_string()).collect(),
            runtime_status: None,
        }
    }

    #[test]
    fn mcp_statuses_do_not_assume_missing_servers_are_connected() {
        let expected = vec!["cadencr-browser".to_string(), "cadencr-extra".to_string()];
        let statuses = parse_mcp_server_statuses(
            &[status(
                "cadencr-browser",
                Some("unsupported"),
                &["browser_open_url"],
            )],
            &expected,
        );
        assert_eq!(statuses[0].status, "connected");
        assert_eq!(statuses[1].status, "unavailable");
    }

    #[test]
    fn mcp_statuses_return_ready_servers_when_no_expected_list_exists() {
        let statuses = parse_mcp_server_statuses(
            &[
                status(
                    "cadencr-browser",
                    Some("unsupported"),
                    &["browser_open_url"],
                ),
                status("custom", None, &[]),
            ],
            &[],
        );

        assert_eq!(statuses.len(), 2);
        assert_eq!(statuses[0].name, "cadencr-browser");
        assert_eq!(statuses[0].status, "connected");
        assert_eq!(statuses[1].name, "custom");
        assert_eq!(statuses[1].status, "connected");
    }

    #[test]
    fn mcp_statuses_mark_expected_servers_unavailable_for_malformed_response() {
        let expected = vec!["cadencr-browser".to_string()];
        let statuses = parse_mcp_server_statuses(&[], &expected);

        assert_eq!(statuses.len(), 1);
        assert_eq!(statuses[0].name, "cadencr-browser");
        assert_eq!(statuses[0].status, "unavailable");
    }

    #[test]
    fn mcp_statuses_do_not_require_workspace_tools_for_browser() {
        let expected = vec!["cadencr-browser".to_string()];
        let statuses = parse_mcp_server_statuses(
            &[status("cadencr-browser", Some("unsupported"), &[])],
            &expected,
        );

        assert_eq!(statuses[0].status, "connected");
    }

    #[test]
    fn project_mcp_is_unavailable_when_spawn_or_link_is_missing() {
        let expected = vec!["cadencr-project".to_string()];
        let missing_spawn = parse_mcp_server_statuses(
            &[status(
                "cadencr-project",
                Some("unsupported"),
                &["project_link_sessions"],
            )],
            &expected,
        );
        let complete = parse_mcp_server_statuses(
            &[status(
                "cadencr-project",
                Some("unsupported"),
                &["project_spawn_session", "project_link_sessions"],
            )],
            &expected,
        );
        let missing_link = parse_mcp_server_statuses(
            &[status(
                "cadencr-project",
                Some("unsupported"),
                &["project_spawn_session"],
            )],
            &expected,
        );

        assert_eq!(missing_spawn[0].status, "unavailable");
        assert_eq!(missing_link[0].status, "unavailable");
        assert_eq!(complete[0].status, "connected");
    }

    #[test]
    fn a_failed_thread_connection_is_unavailable_whatever_its_catalog() {
        let expected = vec!["cadencr-browser".to_string(), "cadencr-project".to_string()];
        let tools = ["project_spawn_session", "project_link_sessions"];
        let listed = |runtime: Option<&str>| {
            [
                CodexMcpServerStatus {
                    runtime_status: runtime.map(ToOwned::to_owned),
                    ..status("cadencr-browser", Some("unsupported"), &[])
                },
                CodexMcpServerStatus {
                    runtime_status: runtime.map(ToOwned::to_owned),
                    ..status("cadencr-project", Some("unsupported"), &tools)
                },
            ]
        };
        for runtime in [None, Some("connected"), Some("starting")] {
            let statuses = parse_mcp_server_statuses(&listed(runtime), &expected);
            assert!(
                statuses.iter().all(|s| s.status == "connected"),
                "{runtime:?}"
            );
        }
        for runtime in ["failed", "authenticationRequired", "cancelled", "disabled"] {
            let statuses = parse_mcp_server_statuses(&listed(Some(runtime)), &expected);
            assert!(
                statuses.iter().all(|s| s.status == "unavailable"),
                "{runtime}"
            );
        }
    }
}
