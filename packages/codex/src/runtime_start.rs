//! Starting a Codex session: its app-server, then its thread. A spawn opens
//! the thread at once; a prewarm leaves it for the first input, since opening
//! it sends Codex's own warmup request to the model (see `session/thread.rs`).

use std::time::SystemTime;

use codex_app_server_sdk_rs::{CodexAppServerClient, CodexModel};
use serde_json::Value;

use super::mcp::mcp_server_names;
use super::runtime_error::map_sdk_error;
use super::session::{self, CodexSession, PendingThread, ThreadOpen};
use super::spawn_options::app_server_spawn_options;
use super::thread_params::{thread_resume_params, thread_start_params};
use super::{app_server_failure, launch, naming, native_config, profile_runtime, trusted_mcp};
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
    let mcp_config =
        launch::effective_thread_config(host.mcp_server_options, &config, &effective_config);
    let thread = PendingThread {
        open: match config.resume_session_id.as_deref() {
            Some(thread_id) => {
                ThreadOpen::Resume(thread_resume_params(thread_id, &config, &mcp_config))
            }
            None => ThreadOpen::Start(thread_start_params(&config, &mcp_config)),
        },
        // A naming thread lists its native servers only to disable them.
        mcp_server_names: if config.is_auto_name() {
            Vec::new()
        } else {
            mcp_server_names(&mcp_config)
        },
    };
    let mcp_trust = trusted_mcp::mcp_trust(host.mcp_approval, &config, &effective_config);
    let stderr_secrets = app_server_failure::secrets(config.env.as_ref());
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
        },
    )
}
