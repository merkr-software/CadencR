//! OpenCode adapter on top of the generic ACP transport.
//!
//! Owns OpenCode-specific spawn (`opencode acp --cwd <cwd>`), the question
//! sidecar (used by OpenCode's interactive `question` tool), and the
//! `OpenCodeAcpAdapter` that plugs OpenCode quirks into the otherwise
//! provider-neutral `acp::runtime` layer.

mod adapter;
mod adapter_normalize;
mod browser_trust;
mod events_subagent_synthesis;
mod events_tool_call_question;
mod instructions;
mod mcp_status;
mod permission_reply;
pub(in crate::domain::agents) mod port;
mod prompt_usage;
mod question_sidecar;
mod resolved_mcp;
mod session_location;
mod task_completion;
mod tool_result_flatten;
// Workarounds for ACP-wire limitations in upstream OpenCode. Anything
// that talks to the embedded HTTP backend on `--port` to make up for an
// ACP-wire gap lives here; see `upstream_workaround/mod.rs` for the
// removal criteria. Distinct from the removed legacy OpenCode long-lived transport;
// do not remove this workaround directory just because the old transport is gone.
mod upstream_workaround;
/// OpenCode 2.x: stdio-only ACP and its translated extensions.
mod v2;

use std::ffi::{OsStr, OsString};
use std::path::Path;
use std::sync::Arc;

use opencode_sdk_rs::{OpenCodeClient, OpenCodeGeneration};
use serde_json::Value;

use super::runtime_error::map_sdk_error;
use crate::domain::agents::acp::runtime::{spawn_acp_runtime_session, AcpRuntimeSpawnArgs};
use crate::domain::agents::acp::{
    AcpClient, AcpClientInfo, AcpProcessTreePolicy, AcpSpawnOptions, AcpStderrPolicy,
};
use crate::domain::agents::adapter::{AgentRuntimeSession, RuntimeError, RuntimeSpawnConfig};

use self::adapter::OpenCodeAcpAdapter;
use self::instructions::apply_instruction_config;
use self::port::reserve_local_port;
use self::question_sidecar::QuestionSidecar;

/// ACP's answer to the runtime layer's "is this session finished?" probe.
///
/// The removed long-lived transport answered by walking OpenCode's persisted
/// message log for a terminal stop reason. For ACP the runtime is the
/// `opencode acp` subprocess that *we* own, and a finished agent turn is
/// not the same as a finished session: the subprocess stays alive across
/// turns so follow-up prompts share an ACP `sessionId` and the agent keeps
/// conversation memory. Real subprocess exit is signalled separately
/// through `AcpEvent::ProcessExited`, which the event loop converts into
/// an `Err` on the runtime channel and the WS stream reader breaks on
/// that path. So the answer here is unconditionally `false`.
pub(super) async fn session_finished(_runtime_session_id: &str) -> bool {
    false
}

pub(in crate::domain::agents::opencode) fn acp_command(
    binary: &Path,
    cwd: &OsStr,
    port: u16,
    session: Option<&cli_discovery::ChildSession>,
) -> tokio::process::Command {
    cli_discovery::login_shell_session_command(
        binary.as_os_str(),
        [
            OsString::from("acp"),
            OsString::from("--cwd"),
            cwd.to_os_string(),
            OsString::from("--hostname"),
            OsString::from("127.0.0.1"),
            OsString::from("--port"),
            OsString::from(port.to_string()),
        ],
        session,
    )
}

/// A short-lived `opencode acp` for a probe that only needs ACP, for either
/// CLI line.
pub(in crate::domain::agents::opencode) struct AcpProbe {
    pub(in crate::domain::agents::opencode) client: AcpClient,
    /// 1.x only: the embedded HTTP backend, which can remove the probe's
    /// session. 2.x keeps its server private.
    http: Option<OpenCodeClient>,
}

impl AcpProbe {
    /// Remove `session_id`, opened in `cwd` by this probe and never prompted,
    /// while the probe still runs. A 2.x probe has no removal path: its
    /// session stays, which is why the probe is skipped while the catalog is
    /// current.
    pub(in crate::domain::agents::opencode) async fn discard_session(
        &self,
        session_id: &str,
        cwd: &str,
    ) -> Result<(), RuntimeError> {
        match &self.http {
            Some(http) => discard_unprompted(http, session_id, cwd).await,
            None => Ok(()),
        }
    }
}

/// Remove a session opened in `cwd` and never prompted from OpenCode 1.x's
/// history: `session/new` writes it to the database at once, so it would
/// otherwise list as an empty "New session".
pub(in crate::domain::agents::opencode) async fn discard_unprompted(
    http: &OpenCodeClient,
    session_id: &str,
    cwd: &str,
) -> Result<(), RuntimeError> {
    http.delete_session(session_id, Some(cwd))
        .await
        .map_err(|error| RuntimeError::new(format!("OpenCode kept session {session_id}: {error}")))
}

pub(in crate::domain::agents::opencode) async fn spawn_acp_probe(
    cwd: &OsStr,
) -> Result<AcpProbe, RuntimeError> {
    let installation = opencode_sdk_rs::resolve_installation()
        .await
        .map_err(map_sdk_error)?;
    if installation.generation == OpenCodeGeneration::V1 {
        let (client, port) = spawn_headless_acp(cwd).await?;
        return Ok(AcpProbe {
            client,
            http: Some(OpenCodeClient::new(port)),
        });
    }
    let client = AcpClient::spawn(
        AcpSpawnOptions::builder()
            .command(v2::acp_command(&installation.path, Path::new(cwd), None))
            .client_info(AcpClientInfo::default())
            .build(),
    )
    .await
    .map_err(|error| RuntimeError::new(error.to_string()))?;
    Ok(AcpProbe { client, http: None })
}

/// A short-lived 1.x `opencode acp` whose HTTP backend listens on the
/// returned port.
pub(in crate::domain::agents::opencode) async fn spawn_headless_acp(
    cwd: &OsStr,
) -> Result<(AcpClient, u16), RuntimeError> {
    let port_reservation = reserve_local_port()?;
    let port = port_reservation.port();
    let binary = opencode_sdk_rs::process::resolve_binary()
        .await
        .map_err(map_sdk_error)?;
    let mut command = acp_command(&binary, cwd, port, None);
    command.env("OPENCODE_ENABLE_QUESTION_TOOL", "0");

    let client = AcpClient::spawn(
        AcpSpawnOptions::builder()
            .command(command)
            .client_info(AcpClientInfo::default())
            .spawn_guard(Box::new(port_reservation))
            .build(),
    )
    .await
    .map_err(|error| RuntimeError::new(error.to_string()))?;
    Ok((client, port))
}

/// Entry point invoked by `OpenCodeAdapter::spawn`. ACP is the only
/// supported OpenCode transport.
pub(super) async fn spawn_acp_session(
    content: Value,
    config: RuntimeSpawnConfig,
) -> Result<Box<dyn AgentRuntimeSession>, RuntimeError> {
    let installation = opencode_sdk_rs::resolve_installation()
        .await
        .map_err(map_sdk_error)?;
    match installation.generation {
        OpenCodeGeneration::V1 => spawn_v1_session(installation.path, content, config).await,
        OpenCodeGeneration::V2 => v2::spawn_session(installation.path, content, config).await,
    }
}

/// Start a session idle for its first prompt (see `AgentRuntimeAdapter::prewarm`).
/// 1.x only: its embedded server removes the session if it is never prompted
/// (`discard_unprompted_session`). 2.x keeps its server private and no removal
/// path was verified, so it would leave an empty session in the history.
pub(super) async fn prewarm_acp_session(
    config: RuntimeSpawnConfig,
) -> Option<Result<Box<dyn AgentRuntimeSession>, RuntimeError>> {
    let installation = match opencode_sdk_rs::resolve_installation().await {
        Ok(installation) => installation,
        Err(error) => return Some(Err(map_sdk_error(error))),
    };
    match installation.generation {
        OpenCodeGeneration::V1 => {
            Some(spawn_v1_session(installation.path, Value::Null, config).await)
        }
        OpenCodeGeneration::V2 => None,
    }
}

async fn spawn_v1_session(
    binary: std::path::PathBuf,
    content: Value,
    mut config: RuntimeSpawnConfig,
) -> Result<Box<dyn AgentRuntimeSession>, RuntimeError> {
    let reserved_question_port = reserve_local_port()?;
    let question_port = reserved_question_port.port();
    let instructions_dir = apply_instruction_config(&mut config, false)?;
    let child_session = crate::domain::agents::process_sessions::for_runtime(&config);
    let mut command = acp_command(
        &binary,
        config.cwd.as_os_str(),
        question_port,
        child_session.as_ref(),
    );
    // Opt into OpenCode's interactive `question` tool. Disabled by default
    // in ACP mode (PR opencode#11379) because some clients can't render
    // multi-option prompts. Cadencr DOES — we route the tool_call through
    // the OpenCode adapter's question hook and reply through the same ACP
    // sidecar's scoped question endpoint. Caller env wins.
    let caller_overrides_question_tool = config
        .env
        .as_ref()
        .map(|env| env.contains_key("OPENCODE_ENABLE_QUESTION_TOOL"))
        .unwrap_or(false);
    // A naming turn only answers: it never asks the user anything.
    let naming = config.is_auto_name();
    if !caller_overrides_question_tool {
        command.env(
            "OPENCODE_ENABLE_QUESTION_TOOL",
            if naming { "0" } else { "1" },
        );
    }
    if let Some(env) = config.env.as_ref() {
        for (key, value) in env {
            command.env(key, value);
        }
    }
    let question_sidecar =
        QuestionSidecar::new(question_port, &config.cwd).with_instructions_dir(instructions_dir);
    let context_window = match config.model.as_deref() {
        Some(model) => {
            crate::domain::agents::providers::opencode::context_window_for_model(model).await
        }
        None => None,
    };
    // `question_port` is also the OpenCode HTTP backend's port — the same
    // server hosts both the question sidecar endpoints and polling endpoints. See
    // `opencode/src/cli/cmd/acp.ts` upstream: `Server.listen({hostname,port})`
    // is bound to the same `--hostname --port` flags Cadencr passes.
    let hooks = Arc::new(
        OpenCodeAcpAdapter::new(question_sidecar, question_port, &config.cwd).for_naming(naming),
    );
    spawn_acp_runtime_session(AcpRuntimeSpawnArgs {
        command,
        child_session,
        spawn_guard: Some(Box::new(reserved_question_port)),
        client_info: AcpClientInfo::default(),
        stderr_policy: AcpStderrPolicy::Log,
        process_tree_policy: AcpProcessTreePolicy::Inherit,
        config,
        initial_content: content,
        context_window,
        hooks,
        wire_transform: None,
    })
    .await
}
