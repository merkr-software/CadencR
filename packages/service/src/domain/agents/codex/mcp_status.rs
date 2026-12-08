use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use codex_app_server_sdk_rs::{AppServerEvent, CodexAppServerClient, CodexMcpServerStatus};
use serde_json::Value;
use tokio::sync::{broadcast, mpsc, RwLock};

mod health;

pub(super) use self::health::parse_mcp_server_statuses;
use self::health::McpServerHealth;
use super::timeouts::with_probe_timeout;
use crate::domain::agents::adapter::{
    RuntimeError, RuntimeEvent, RuntimeEventKind, RuntimeEventMetadata, RuntimeMcpServerStatus,
};
use crate::domain::mcp::servers::cadencr_mcp_required_tools;
use crate::shared::discard::IgnoreClosed;

const MCP_STARTUP_TIMEOUT: Duration = Duration::from_secs(3);
/// A server whose status is still being read.
const PENDING: &str = "pending";

/// `expected_names`, each pending until [`list_in_background`] reads it.
pub(super) fn pending_statuses(expected_names: &[String]) -> Vec<RuntimeMcpServerStatus> {
    uniform_statuses(expected_names, PENDING)
}

fn uniform_statuses(names: &[String], status: &str) -> Vec<RuntimeMcpServerStatus> {
    names
        .iter()
        .map(|name| RuntimeMcpServerStatus {
            name: name.clone(),
            status: status.to_string(),
        })
        .collect()
}

/// Read the servers' statuses without holding the session's start:
/// `mcpServerStatus/list` answers once every server started (seconds for
/// npx-launched ones), then the startup statuses are awaited. The statuses
/// replace the pending ones in `servers`, unless a refresh replaced them
/// first, and `updates` announces them to the session's viewers.
#[bon::builder]
pub(super) fn list_in_background(
    client: CodexAppServerClient,
    /// The servers are the thread's: its `thread/start` config adds them.
    thread_id: String,
    mut startup_events: broadcast::Receiver<AppServerEvent>,
    expected_names: Vec<String>,
    servers: Arc<RwLock<Vec<RuntimeMcpServerStatus>>>,
    updates: mpsc::WeakUnboundedSender<Result<RuntimeEvent, RuntimeError>>,
) {
    tokio::spawn(async move {
        let listed =
            mcp_server_statuses(&client, &thread_id, &mut startup_events, &expected_names).await;
        if !replace_pending(&servers, listed).await {
            return;
        }
        if let Some(updates) = updates.upgrade() {
            let changed = RuntimeEvent::new(
                RuntimeEventMetadata::default(),
                RuntimeEventKind::McpServersChanged,
            );
            updates.send(Ok(changed)).ignore_closed();
        }
    });
}

/// Put `listed` in `servers` while they are all still pending: a refresh
/// after a turn may have read newer ones meanwhile.
async fn replace_pending(
    servers: &RwLock<Vec<RuntimeMcpServerStatus>>,
    listed: Vec<RuntimeMcpServerStatus>,
) -> bool {
    let mut current = servers.write().await;
    if !current.iter().all(|server| server.status == PENDING) {
        return false;
    }
    *current = listed;
    true
}

async fn mcp_server_statuses(
    client: &CodexAppServerClient,
    thread_id: &str,
    startup_events: &mut broadcast::Receiver<AppServerEvent>,
    expected_names: &[String],
) -> Vec<RuntimeMcpServerStatus> {
    let (listed, startup_pending) = match with_probe_timeout(
        "Codex mcpServerStatus/list",
        client.available_mcp_servers(Some(thread_id)),
    )
    .await
    {
        Ok(response) => {
            let startup_pending = startup_pending_expected_names(&response, expected_names);
            (
                parse_mcp_server_statuses(&response, expected_names),
                startup_pending,
            )
        }
        Err(error) => {
            tracing::warn!(%error, "failed to read Codex MCP server statuses");
            (
                uniform_statuses(expected_names, "unknown"),
                expected_names.to_vec(),
            )
        }
    };
    if expected_names.is_empty() || startup_pending.is_empty() {
        return listed;
    }

    let startup_statuses = wait_for_startup_statuses(startup_events, &startup_pending).await;
    merge_startup_statuses(listed, &startup_statuses)
}

async fn wait_for_startup_statuses(
    startup_events: &mut broadcast::Receiver<AppServerEvent>,
    expected_names: &[String],
) -> HashMap<String, String> {
    let mut statuses = HashMap::new();
    let wait = async {
        while !startup_statuses_are_terminal(&statuses, expected_names) {
            match startup_events.recv().await {
                Ok(AppServerEvent::Notification { method, params })
                    if method == "mcpServer/startupStatus/updated" =>
                {
                    if let Some((name, status)) = startup_status(&params) {
                        if expected_names.contains(&name) {
                            statuses.insert(name, status);
                        }
                    }
                }
                Ok(_) | Err(broadcast::error::RecvError::Lagged(_)) => {}
                Err(broadcast::error::RecvError::Closed) => break,
            }
        }
    };
    #[expect(
        clippy::let_underscore_must_use,
        reason = "bounded wait: the statuses collected before the deadline are the answer"
    )]
    let _ = tokio::time::timeout(MCP_STARTUP_TIMEOUT, wait).await;
    statuses
}

fn startup_status(params: &Value) -> Option<(String, String)> {
    Some((
        params.get("name")?.as_str()?.to_string(),
        params.get("status")?.as_str()?.to_string(),
    ))
}

fn startup_statuses_are_terminal(
    statuses: &HashMap<String, String>,
    expected_names: &[String],
) -> bool {
    expected_names.iter().all(|name| {
        statuses
            .get(name)
            .is_some_and(|status| matches!(status.as_str(), "ready" | "failed" | "error"))
    })
}

fn startup_pending_expected_names(
    response: &[CodexMcpServerStatus],
    expected_names: &[String],
) -> Vec<String> {
    expected_names
        .iter()
        .filter(|name| {
            response
                .iter()
                .find(|status| status.name == **name)
                .is_none_or(|status| {
                    let health = McpServerHealth::from(status);
                    health.auth_ok
                        && health.tools.is_empty()
                        && !cadencr_mcp_required_tools(name).is_empty()
                })
        })
        .cloned()
        .collect()
}

fn merge_startup_statuses(
    mut listed: Vec<RuntimeMcpServerStatus>,
    startup_statuses: &HashMap<String, String>,
) -> Vec<RuntimeMcpServerStatus> {
    for status in &mut listed {
        if let Some(startup_status) = startup_statuses.get(&status.name) {
            if startup_status == "ready" {
                status.status = "connected".to_string();
            } else if matches!(startup_status.as_str(), "failed" | "error") {
                status.status = "unavailable".to_string();
            }
        }
    }
    listed
}

#[cfg(test)]
mod tests {
    use super::{
        merge_startup_statuses, parse_mcp_server_statuses, pending_statuses, replace_pending,
        startup_pending_expected_names,
    };
    use codex_app_server_sdk_rs::CodexMcpServerStatus;
    use std::collections::HashMap;

    fn status(name: &str, auth_status: Option<&str>, tool_names: &[&str]) -> CodexMcpServerStatus {
        CodexMcpServerStatus {
            name: name.to_string(),
            auth_status: auth_status.map(ToOwned::to_owned),
            tool_names: tool_names.iter().map(|tool| (*tool).to_string()).collect(),
            runtime_status: None,
        }
    }

    #[test]
    fn startup_ready_status_overrides_empty_status_list_for_expected_server() {
        let expected = vec!["cadencr-browser".to_string()];
        let listed = parse_mcp_server_statuses(&[], &expected);
        let statuses = merge_startup_statuses(
            listed,
            &HashMap::from([("cadencr-browser".to_string(), "ready".to_string())]),
        );

        assert_eq!(statuses.len(), 1);
        assert_eq!(statuses[0].name, "cadencr-browser");
        assert_eq!(statuses[0].status, "connected");
    }

    #[test]
    fn startup_wait_skips_listed_servers_with_partial_tool_catalogs() {
        let expected = vec!["cadencr-project".to_string()];
        let partial = [status(
            "cadencr-project",
            Some("unsupported"),
            &["project_link_sessions"],
        )];
        let empty = [status("cadencr-project", Some("unsupported"), &[])];

        assert!(startup_pending_expected_names(&partial, &expected).is_empty());
        assert_eq!(startup_pending_expected_names(&empty, &expected), expected);
    }

    #[tokio::test]
    async fn listed_statuses_replace_only_pending_ones() {
        let names = vec!["cadencr-browser".to_string()];
        let servers = tokio::sync::RwLock::new(pending_statuses(&names));
        let listed = parse_mcp_server_statuses(&[], &names);
        assert!(replace_pending(&servers, listed.clone()).await);
        assert_eq!(servers.read().await[0].status, "unavailable");

        // A refresh after a turn read newer statuses: the late list is dropped.
        let mut refreshed = listed;
        refreshed[0].status = "connected".to_string();
        let servers = tokio::sync::RwLock::new(refreshed);
        assert!(!replace_pending(&servers, pending_statuses(&names)).await);
        assert_eq!(servers.read().await[0].status, "connected");
    }
}
