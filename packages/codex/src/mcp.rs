use std::collections::HashMap;

use crate::{host::McpApproval, trusted_mcp, McpServerOptions};
use cadencr_agent_api::adapter::RuntimeMcpServerConfig;
use serde_json::{json, Value};

/// What the host decides about the MCP servers it adds to a thread.
pub(super) struct McpHostPolicy {
    pub(super) options: fn(&str) -> McpServerOptions,
    pub(super) trust: McpApproval,
    /// See [`trusted_mcp::is_automatic`].
    pub(super) automatic: bool,
}

#[cfg(test)]
impl McpHostPolicy {
    pub(super) fn untrusted(options: fn(&str) -> McpServerOptions) -> Self {
        Self {
            options,
            trust: std::sync::Arc::new(|_, _, _| false),
            automatic: false,
        }
    }
}

pub(super) fn thread_config(
    policy: &McpHostPolicy,
    mcp_servers: Option<&HashMap<String, RuntimeMcpServerConfig>>,
    developer_instructions: Option<String>,
) -> Value {
    let mut config = serde_json::Map::new();
    if let Some(instructions) = developer_instructions.filter(|value| !value.trim().is_empty()) {
        let trimmed = instructions.trim();
        let value = if trimmed.len() == instructions.len() {
            instructions
        } else {
            trimmed.to_string()
        };
        config.insert("developer_instructions".to_string(), Value::String(value));
    }
    if let Some(servers) = mcp_servers.filter(|servers| !servers.is_empty()) {
        let mut values = serde_json::Map::new();
        for (name, server_config) in servers {
            values.insert(
                name.clone(),
                mcp_server_value(policy, name, server_config.clone()),
            );
        }
        config.insert("mcp_servers".to_string(), Value::Object(values));
    }
    config_or_null(config)
}

fn config_or_null(config: serde_json::Map<String, Value>) -> Value {
    if config.is_empty() {
        Value::Null
    } else {
        Value::Object(config)
    }
}

pub(super) fn mcp_server_names(config: &Value) -> Vec<String> {
    config
        .get("mcp_servers")
        .and_then(Value::as_object)
        .map(|servers| servers.keys().cloned().collect())
        .unwrap_or_default()
}

fn mcp_server_value(policy: &McpHostPolicy, name: &str, config: RuntimeMcpServerConfig) -> Value {
    let options = (policy.options)(name);
    match config {
        RuntimeMcpServerConfig::Stdio { command, args, env } => {
            let mut env = env.unwrap_or_default();
            if options.approval_elicitation {
                env.insert(
                    "CADENCR_MCP_APPROVAL_MODE".to_string(),
                    "elicitation".to_string(),
                );
            }
            let mut value = json!({
                "command": command,
                "args": args.unwrap_or_default(),
                "env": env,
            });
            // Codex bounds every MCP call by default, far below a tool that
            // waits on the user (`project_ask_ui`).
            if let Some(timeout) = options.tool_timeout {
                value["tool_timeout_sec"] = json!(timeout.as_secs_f64());
            }
            if let Some(tools) = trusted_mcp::approved_tools(
                &policy.trust,
                policy.automatic,
                name,
                options.tool_names,
            ) {
                value["tools"] = tools;
            }
            value
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{thread_config, McpHostPolicy};
    use cadencr_agent_api::adapter::RuntimeMcpServerConfig;
    use serde_json::json;
    use std::collections::HashMap;

    #[test]
    fn thread_config_injects_developer_instructions_without_mcp_servers() {
        let config = thread_config(
            &McpHostPolicy::untrusted(|_| Default::default()),
            None,
            Some("Use Markdown".to_string()),
        );

        assert_eq!(config["developer_instructions"], json!("Use Markdown"));
        assert!(config.get("mcp_servers").is_none());
    }

    #[test]
    fn thread_config_merges_developer_instructions_with_mcp_servers() {
        let mut servers = HashMap::new();
        servers.insert(
            "cadencr-browser".to_string(),
            RuntimeMcpServerConfig::Stdio {
                command: "svc".to_string(),
                args: None,
                env: None,
            },
        );

        let config = thread_config(
            &McpHostPolicy::untrusted(|_| Default::default()),
            Some(&servers),
            Some("Use Markdown".to_string()),
        );

        assert_eq!(config["developer_instructions"], json!("Use Markdown"));
        assert_eq!(
            config["mcp_servers"]["cadencr-browser"]["command"],
            json!("svc")
        );
    }

    #[test]
    fn only_the_servers_selected_by_the_host_get_overrides() {
        let config = thread_config(
            &McpHostPolicy::untrusted(|name| super::McpServerOptions {
                tool_timeout: (name == "interactive").then(|| std::time::Duration::from_secs(1860)),
                approval_elicitation: name == "approval",
                tool_names: &["ask"],
            }),
            Some(&HashMap::from(["interactive", "approval", "custom"].map(
                |name| {
                    (
                        name.to_string(),
                        RuntimeMcpServerConfig::Stdio {
                            command: "server".to_string(),
                            args: None,
                            env: None,
                        },
                    )
                },
            ))),
            None,
        );
        let servers = &config["mcp_servers"];
        assert_eq!(servers["interactive"]["tool_timeout_sec"], 1860.0);
        assert!(servers["interactive"]["env"]["CADENCR_MCP_APPROVAL_MODE"].is_null());
        assert_eq!(
            servers["approval"]["env"]["CADENCR_MCP_APPROVAL_MODE"],
            "elicitation"
        );
        assert!(servers["custom"].get("tool_timeout_sec").is_none());
        assert!(servers["custom"].get("tools").is_none());
        assert!(servers["custom"]["env"]["CADENCR_MCP_APPROVAL_MODE"].is_null());
    }
}
