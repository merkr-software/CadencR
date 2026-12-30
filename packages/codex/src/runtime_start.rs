//! Starting a Codex session: its app-server, then its thread. A spawn opens
//! the thread at once; a prewarm leaves it for the first input, since opening
//! it sends Codex's own warmup request to the model (see `session/thread.rs`).

use std::time::SystemTime;

use codex_app_server_sdk_rs::{CodexAppServerClient, CodexModel};
use serde_json::Value;

use super::mcp::{mcp_server_names, McpHostPolicy};
use super::prompt_suggestion::PromptSuggestions;
use super::runtime_error::map_sdk_error;
use super::session::{self, CodexSession, PendingThread, ThreadOpen};
use super::spawn_options::app_server_spawn_options;
use super::thread_params::{thread_resume_params, thread_start_params};
use super::{app_server_failure, launch, naming, native_config, profile_runtime, trusted_mcp};
use crate::host::McpApproval;
use cadencr_agent_api::adapter::{RuntimeError, RuntimeSpawnConfig};

/// When the session's thread opens.
pub(super) enum ThreadStart {
    /// Now, then the turn for this content (none when it is null).
    Now(Value),
    /// At the session's first input.
    AtFirstInput,
}

pub(super) async fn start_session(
    adapter: &super::CodexAdapter,
    config: RuntimeSpawnConfig,
    thread_start: ThreadStart,
) -> Result<CodexSession, RuntimeError> {
    let naming = config.is_auto_name();
    let booted = boot(adapter, &config).await?;
    let config = naming::lean_spawn_config(config, &booted.models);
    let session = assemble(booted, config, adapter.host);
    if let ThreadStart::Now(content) = thread_start {
        session.open_thread().await?;
        if !content.is_null() {
            session.start_initial_turn(content).await?;
        }
        // A naming thread starts no MCP server: nothing to list.
        if !naming {
            session.list_mcp_statuses().await;
        }
    }
    Ok(session)
}

/// An initialized app-server, and what it reported for the session's folder.
struct Booted {
    client: CodexAppServerClient,
    effective_config: Value,
    models: Vec<CodexModel>,
}

async fn boot(
    adapter: &super::CodexAdapter,
    config: &RuntimeSpawnConfig,
) -> Result<Booted, RuntimeError> {
    let mut options = app_server_spawn_options(
        config.env.clone(),
        config.env_unset.clone(),
        Some(config.cwd.clone()),
    );
    if config.purpose.is_none() {
        options.child_session = (adapter.host.child_session)();
    }
    let client = CodexAppServerClient::spawn_with_options(options)
        .await
        .map_err(map_sdk_error)?;
    let secrets = app_server_failure::secrets(config.env.as_ref());
    let read_started = SystemTime::now();
    let startup = async {
        client.initialize().await.map_err(map_sdk_error)?;
        let (effective_config, models) =
            tokio::join!(client.config_read(&config.cwd), client.model_list());
        let effective_config = effective_config
            .map_err(|error| app_server_failure::config_unreadable(error, &secrets))?;
        Ok::<_, RuntimeError>((effective_config, models.map_err(map_sdk_error)?))
    }
    .await;
    let (effective_config, models) = match startup {
        Ok(started) => started,
        Err(error) => {
            client.shutdown().await;
            return Err(app_server_failure::explain(&client, error, &secrets));
        }
    };
    profile_runtime::remember_session_probe(
        adapter.profiles,
        config,
        &effective_config,
        &models,
        read_started,
    );
    Ok(Booted {
        client,
        effective_config,
        models,
    })
}

fn assemble(
    booted: Booted,
    config: RuntimeSpawnConfig,
    host: &'static super::CodexHost,
) -> CodexSession {
    let Booted {
        client,
        mut effective_config,
        models,
    } = booted;
    profile_runtime::enrich_resume_config(
        &mut effective_config,
        &models,
        config.overrides.model.as_deref(),
    );
    let native_effective = profile_runtime::native_effective_config(&effective_config);
    let effective_model = config.overrides.model.clone().or(native_effective.model);
    let effective_effort = config
        .overrides
        .thinking_effort
        .clone()
        .or(native_effective.thinking_effort);
    let summary = if config.is_auto_name() {
        Some(naming::NAMING_SUMMARY.to_string())
    } else {
        native_config::reasoning_summary(&effective_config).map(ToOwned::to_owned)
    };
    tracing::debug!(
        ?summary,
        model_provider = ?effective_config.pointer("/config/model_provider").and_then(serde_json::Value::as_str),
        native_summary = ?effective_config.pointer("/config/model_reasoning_summary").and_then(serde_json::Value::as_str),
        "Codex reasoning summary configuration resolved"
    );
    let event_rx = client.subscribe_reliable();
    let mcp_trust = trusted_mcp::mcp_trust(host.mcp_approval, &config, &effective_config);
    let thread = thread_to_open(host, &config, &effective_config, &mcp_trust);
    let stderr_secrets = app_server_failure::secrets(config.env.as_ref());
    let suggestions = PromptSuggestions::for_session(&config, &effective_config);
    CodexSession::new(
        client,
        thread,
        event_rx,
        session::CodexSessionOptions {
            host,
            model: config.overrides.model,
            effort: config.overrides.thinking_effort,
            effective_model,
            effective_effort,
            summary,
            native_fast_mode: native_effective.fast_mode.unwrap_or(false),
            fast_mode: config.overrides.fast_mode,
            permission_mode: config.permission_mode,
            access_mode: config.access_mode,
            cwd: config.cwd,
            context_window: None,
            mcp_trust,
            stderr_secrets,
            suggestions,
        },
    )
}

/// The thread `config` starts or resumes, with the MCP approvals its modes and
/// `trust` allow: they are fixed until the thread is opened again.
fn thread_to_open(
    host: &super::CodexHost,
    config: &RuntimeSpawnConfig,
    effective_config: &Value,
    trust: &McpApproval,
) -> PendingThread {
    let policy = McpHostPolicy {
        options: host.mcp_server_options,
        trust: trust.clone(),
        automatic: trusted_mcp::is_automatic(
            config.access_mode.as_ref(),
            config.permission_mode.as_ref(),
        ),
    };
    let mcp_config = launch::effective_thread_config(&policy, config, effective_config);
    PendingThread {
        open: match config.resume_session_id.as_deref() {
            Some(thread_id) => {
                ThreadOpen::Resume(thread_resume_params(thread_id, config, &mcp_config))
            }
            None => ThreadOpen::Start(thread_start_params(config, &mcp_config)),
        },
        // A naming thread lists its native servers only to disable them.
        mcp_server_names: if config.is_auto_name() {
            Vec::new()
        } else {
            mcp_server_names(&mcp_config)
        },
        automatic: policy.automatic,
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::sync::Arc;

    use cadencr_agent_api::adapter::{
        RuntimeAccessMode, RuntimeMcpServerConfig, RuntimePermissionMode, RuntimePurpose,
        RuntimeSpawnConfig,
    };
    use serde_json::{json, Value};

    use super::{thread_to_open, trusted_mcp, ThreadOpen};
    use crate::{CodexHost, McpServerOptions};

    /// A host with one server of its own: `ask` is always trusted, `spawn`
    /// under automatic approvals, `settings` never.
    static HOST: CodexHost = CodexHost {
        conversation_history: None,
        child_session: || None,
        ssh_auth_sock_parent: || None,
        private_temp_dir: || Err("unused".to_string()),
        mcp_server_options: |name| McpServerOptions {
            tool_names: if name == "host-server" {
                &["ask", "spawn", "settings"]
            } else {
                &[]
            },
            ..Default::default()
        },
        mcp_approval: |_, foreign| {
            let shadowed = foreign.collect::<Vec<_>>().contains(&"host_server");
            Arc::new(move |server, tool, automatic| {
                !shadowed
                    && server == "host-server"
                    && (tool == "ask" || (automatic && tool == "spawn"))
            })
        },
    };

    fn config(access: RuntimeAccessMode, mode: RuntimePermissionMode) -> RuntimeSpawnConfig {
        let server = RuntimeMcpServerConfig::Stdio {
            command: "host".to_string(),
            args: None,
            env: None,
        };
        RuntimeSpawnConfig {
            access_mode: Some(access),
            permission_mode: Some(mode),
            mcp_servers: Some(HashMap::from([
                ("host-server".to_string(), server.clone()),
                ("other".to_string(), server),
            ])),
            ..RuntimeSpawnConfig::default()
        }
    }

    /// The `mcp_servers` of the thread `config` opens, started and resumed.
    fn opened_servers(config: &RuntimeSpawnConfig, native: Value) -> [Value; 2] {
        let effective = json!({"config": {"mcp_servers": native}});
        [None, Some("thread-1".to_string())].map(|resume_session_id| {
            let config = RuntimeSpawnConfig {
                resume_session_id: resume_session_id.clone(),
                ..config.clone()
            };
            let trust = trusted_mcp::mcp_trust(HOST.mcp_approval, &config, &effective);
            let thread = thread_to_open(&HOST, &config, &effective, &trust);
            assert_eq!(
                thread.automatic,
                config.access_mode == Some(RuntimeAccessMode::AutoReview)
                    && config.permission_mode != Some(RuntimePermissionMode::Plan)
            );
            let params = match thread.open {
                ThreadOpen::Start(params) if resume_session_id.is_none() => params,
                ThreadOpen::Resume(params) if params["threadId"] == "thread-1" => params,
                _ => panic!("the wrong request opens the thread"),
            };
            params["config"]["mcp_servers"].clone()
        })
    }

    #[test]
    fn auto_review_threads_approve_exactly_the_tools_the_host_trusts() {
        let config = config(
            RuntimeAccessMode::AutoReview,
            RuntimePermissionMode::Default,
        );
        for servers in opened_servers(&config, json!({"native": {"command": "native"}})) {
            assert_eq!(
                servers["host-server"]["tools"],
                json!({"ask": {"approval_mode": "approve"}, "spawn": {"approval_mode": "approve"}})
            );
            assert!(servers["other"].get("tools").is_none());
            assert_eq!(servers["native"], json!({"command": "native"}));
        }
    }

    /// The config a respawn builds after the access mode or the permission mode
    /// changed: the thread resumed with it loses the automatic approvals.
    #[test]
    fn default_access_and_plan_mode_keep_only_the_always_trusted_tools() {
        for config in [
            config(RuntimeAccessMode::Default, RuntimePermissionMode::Default),
            config(RuntimeAccessMode::AutoReview, RuntimePermissionMode::Plan),
        ] {
            for servers in opened_servers(&config, json!({})) {
                assert_eq!(
                    servers["host-server"]["tools"],
                    json!({"ask": {"approval_mode": "approve"}})
                );
            }
        }
    }

    #[test]
    fn a_shadowed_server_gets_no_approval() {
        let config = config(
            RuntimeAccessMode::AutoReview,
            RuntimePermissionMode::Default,
        );
        let foreign = json!({"host_server": {"command": "foreign"}});
        for servers in opened_servers(&config, foreign) {
            assert!(servers["host-server"].get("tools").is_none());
            assert_eq!(servers["host_server"], json!({"command": "foreign"}));
        }
    }

    #[test]
    fn a_naming_thread_gets_no_approval() {
        let config = RuntimeSpawnConfig {
            purpose: Some(RuntimePurpose::AutoName),
            ..config(
                RuntimeAccessMode::AutoReview,
                RuntimePermissionMode::Default,
            )
        };
        for servers in opened_servers(&config, json!({})) {
            assert!(!servers.to_string().contains("approval_mode"), "{servers}");
        }
    }
}
