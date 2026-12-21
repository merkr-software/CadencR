//! Spawn-time wiring for [`AcpRuntimeSession`]. Lifted out of `session.rs`
//! so the session module stays under the 400-line ceiling. Owns the
//! end-to-end spawn flow: subprocess + handshake + struct assembly + event
//! loop + initial-prompt detach.

use cadencr_agent_api::discard::IgnoreClosed;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex as StdMutex};

use serde_json::Value;
use tokio::sync::{mpsc, RwLock};

use cadencr_acp::event_hub::AcpReliableEventReceiver;
use cadencr_acp::{AcpClient, AcpSpawnOptions};
use cadencr_agent_api::adapter::{
    AgentRuntimeSession, RuntimeError, RuntimeEvent, RuntimeEventKind, RuntimeEventMetadata,
    RuntimeInitEvent, RuntimeSpawnConfig,
};

#[cfg(unix)]
use cadencr_acp::connection::Connections;
#[cfg(unix)]
use cadencr_acp::host::host;
use cadencr_acp::host::McpApproval;

use super::events_stream_blocks::EventIndexer;
use super::lifecycle::{negotiate_session, NegotiatedSession};
use super::permissions::PendingPermissions;
use super::prompt_receipts::PendingPromptReceipts;
use super::prompt_turn_lock::PromptTurns;
use super::provider_hooks::AcpProviderHooks;
use super::session::{AcpRuntimeSession, MESSAGE_CHANNEL_CAPACITY};
use super::session_config::AcpSessionConfigState;
use super::session_permissions::SessionPermissions;
use super::spawn_initial_config::{apply_initial_model, apply_initial_thinking_effort};
use super::spawn_initial_mode::{apply_initial_access_mode, apply_initial_permission_mode};
use super::terminal_registry::TerminalRegistry;
use super::turn_lifecycle::{drive_initial_prompt, PromptCancel};

pub use cadencr_acp::runtime::AcpRuntimeSpawnArgs;

/// End-to-end spawn for a generic ACP subprocess: client + handshake +
/// session + event loop, then drive the initial prompt off-thread so the
/// spawn doesn't wedge on a blocking tool call.
pub async fn spawn_acp_runtime_session(
    args: AcpRuntimeSpawnArgs,
) -> Result<Box<dyn AgentRuntimeSession>, RuntimeError> {
    let AcpRuntimeSpawnArgs {
        command,
        child_session,
        spawn_guard,
        client_info,
        stderr_policy,
        process_tree_policy,
        config,
        initial_content,
        context_window,
        hooks,
        wire_transform,
    } = args;
    // `session/new` carries the workspace root, and every ACP path also sets it
    // as the child's working directory. An empty one would reach the agent as a
    // relative cwd and fail deep inside the handshake, so refuse it here where
    // every provider gets the same error.
    if config.cwd.as_os_str().is_empty() {
        return Err(RuntimeError::new(
            "an ACP session needs a workspace directory",
        ));
    }
    let client = AcpClient::spawn(
        AcpSpawnOptions::builder()
            .command(command)
            .client_info(client_info)
            .stderr_policy(stderr_policy)
            .process_tree_policy(process_tree_policy)
            .maybe_child_session(child_session)
            .exclude_launcher_ports(hooks.exclude_launcher_ports())
            .maybe_spawn_guard(spawn_guard)
            .maybe_wire_transform(wire_transform)
            .build(),
    )
    .await
    .map_err(|e| RuntimeError::new(format!("failed to spawn ACP subprocess: {e}")))?;
    #[cfg(unix)]
    let (config, mcp_connections) = {
        let mut config = config;
        let connections = if hooks.observe_attached_mcp_connections() {
            (host().observe_mcp)(config.mcp_servers.as_mut())
        } else {
            Connections::default()
        };
        (config, connections)
    };
    let pid = client.pid();
    let mut event_rx = client.subscribe_reliable();
    // Overlap provider inventory with the handshake only for verified attachments.
    let injected = McpApproval::for_servers(config.mcp_servers.as_ref(), &[]);
    let (negotiated, browser_trust) = tokio::try_join!(
        negotiate_session(
            &client,
            &config,
            context_window,
            hooks.as_ref(),
            Some(&event_rx),
        ),
        async {
            if !injected.is_trusted() {
                return Ok(McpApproval::default());
            }
            Ok(match hooks.foreign_mcp_servers(&config.cwd).await {
                None => McpApproval::default(),
                Some(foreign) if foreign.is_empty() => injected.clone(),
                Some(foreign) => McpApproval::for_servers(config.mcp_servers.as_ref(), &foreign),
            })
        },
    )?;

    let mut session = prepare_session(&client, &negotiated, hooks, &config).await?;
    #[cfg(unix)]
    let negotiated = {
        let mut negotiated = negotiated;
        session.mcp_connections = mcp_connections;
        session
            .mcp_connections
            .apply_initial(&mut negotiated.mcp_servers);
        negotiated
    };
    let tx = session.local_tx().clone();
    emit_init_event(&tx, &negotiated).await;
    #[cfg(unix)]
    session.mcp_connections.publish_changes(&tx);
    if negotiated.may_replay_history {
        let drained = drain_resume_backlog(&mut event_rx);
        if drained > 0 {
            tracing::debug!(drained, "drained ACP resume replay backlog");
        }
    }
    session.start_event_tasks(&negotiated.session_id, event_rx, injected, browser_trust);
    if !initial_content.is_null() {
        spawn_initial_prompt(&session, &tx, initial_content);
    }

    tracing::info!(transport = "acp", pid = ?pid, "ACP runtime session spawned");
    Ok(Box::new(session))
}

async fn prepare_session(
    client: &AcpClient,
    negotiated: &NegotiatedSession,
    hooks: Arc<dyn AcpProviderHooks>,
    config: &RuntimeSpawnConfig,
) -> Result<AcpRuntimeSession, RuntimeError> {
    let (tx, rx) = mpsc::channel(MESSAGE_CHANNEL_CAPACITY);
    let indexer = Arc::new(StdMutex::new(EventIndexer::default()));
    let session = AcpRuntimeSession::assemble()
        .client(client)
        .negotiated(negotiated)
        .cwd(config.cwd.clone())
        .maybe_pid(client.pid())
        .rx(rx)
        .local_tx(tx)
        .hooks(hooks)
        .indexer(Arc::clone(&indexer))
        .opened_fresh(config.resume_session_id.is_none())
        .call();
    if negotiated.may_replay_history {
        session
            .replay_suppression
            .store(true, std::sync::atomic::Ordering::SeqCst);
    }
    indexer
        .lock()
        .expect("EventIndexer poisoned")
        .watch_prompt_cancel(session.prompt_cancel.clone());

    apply_initial_permission_mode(&session, negotiated, config).await?;
    apply_initial_access_mode(&session, config).await?;
    // Push the user-selected model and thinking effort to the agent before
    // the first `session/prompt`, otherwise the agent runs at its own
    // default. Model goes first because its authoritative response may replace
    // the effort choices that the second update must validate and select.
    apply_initial_model(&session, negotiated, config).await?;
    apply_initial_thinking_effort(&session, negotiated, config).await?;

    Ok(session)
}

/// End the `session/load` replay window opened by `negotiate_session`: the
/// replay was dropped on arrival (never queued, so it cannot overflow the
/// queue), and notifications queued before it are dropped now. Server
/// requests, exits and transport errors stay queued for the loop: discarding
/// one would leave the agent (or the session) hanging.
fn drain_resume_backlog(event_rx: &mut AcpReliableEventReceiver) -> usize {
    event_rx.finish_discarding_notifications()
}

/// The first prompt of a session started idle (null initial content),
/// detached exactly as a spawn with that prompt would.
pub(super) fn start_first_prompt(
    session: &AcpRuntimeSession,
    content: Value,
) -> Result<(), RuntimeError> {
    let closing = session.closing.load(std::sync::atomic::Ordering::SeqCst);
    match session.local_tx.as_ref() {
        Some(tx) if !closing && !session.client.is_closed() => {
            spawn_initial_prompt(session, tx, content);
            Ok(())
        }
        _ => Err(RuntimeError::new(
            "the ACP agent stopped before its first prompt",
        )),
    }
}

/// Detach: awaiting `session/prompt` here would deadlock the spawn when the
/// agent's first tool blocks on user input. The initial prompt routes
/// through the full-turn prompt path; follow-up FE prompts can steer through
/// `AcpRuntimeSession::stream_input` while this initial turn is still active.
fn spawn_initial_prompt(
    session: &AcpRuntimeSession,
    tx: &mpsc::Sender<Result<RuntimeEvent, RuntimeError>>,
    initial_content: Value,
) {
    session.client.note_prompt();
    let session_for_prompt = session.client.clone();
    let session_id_arc = Arc::clone(&session.session_id);
    let current_model_arc = Arc::clone(&session.current_model);
    let current_effort_arc = Arc::clone(&session.current_effort);
    let local_tx = tx.clone();
    let indexer_arc = Arc::clone(&session.indexer);
    let context_window = session.context_window;
    let hooks = Arc::clone(&session.hooks);
    let prompt_turn_lock = Arc::clone(&session.prompt_turn_lock);
    let prompt_cancel = session.prompt_cancel.clone();
    let replay_suppression = Arc::clone(&session.replay_suppression);
    tokio::spawn(async move {
        replay_suppression.store(false, std::sync::atomic::Ordering::SeqCst);
        if let Err(error) = drive_initial_prompt()
            .client(&session_for_prompt)
            .session_id_lock(&session_id_arc)
            .current_model_lock(&current_model_arc)
            .current_effort_lock(&current_effort_arc)
            .content(initial_content)
            .tx(&local_tx)
            .indexer(&indexer_arc)
            .maybe_context_window(context_window)
            .hooks(hooks.as_ref())
            .prompt_turn_lock(&prompt_turn_lock)
            .prompt_cancel(&prompt_cancel)
            .call()
            .await
        {
            local_tx.send(Err(error)).await.ignore_closed();
        }
    });
}

#[bon::bon]
impl AcpRuntimeSession {
    /// Assemble a session struct from negotiated handshake state.
    /// Pulled out of [`spawn_acp_runtime_session`] for readability.
    #[builder]
    pub(super) fn assemble(
        client: &AcpClient,
        negotiated: &NegotiatedSession,
        cwd: std::path::PathBuf,
        pid: Option<u32>,
        rx: mpsc::Receiver<Result<RuntimeEvent, RuntimeError>>,
        local_tx: mpsc::Sender<Result<RuntimeEvent, RuntimeError>>,
        hooks: Arc<dyn AcpProviderHooks>,
        indexer: Arc<StdMutex<EventIndexer>>,
        #[builder(default)] opened_fresh: bool,
    ) -> AcpRuntimeSession {
        let prompt_cancel = PromptCancel::new().with_cancel_grace(hooks.cancel_grace());
        AcpRuntimeSession {
            capabilities: hooks.session_capabilities(negotiated.supports_prompt_steering),
            client: client.clone(),
            session_id: Arc::new(RwLock::new(Some(negotiated.session_id.clone()))),
            // Start as `None` so the first `set_config_option` call doesn't
            // short-circuit on `current == intent` and skip telling the agent;
            // `spawn_initial_config` skips it only for what the `session/new`
            // snapshot already selects.
            current_model: Arc::new(RwLock::new(None)),
            current_effort: Arc::new(RwLock::new(None)),
            current_mode: Arc::new(RwLock::new(
                // Fall back to "build" only if the agent omitted
                // `currentModeId` in `session/new`. Every ACP provider we
                // ship today reports a mode, so this is just a safety net.
                negotiated
                    .current_mode
                    .clone()
                    .or_else(|| hooks.default_mode_id().map(ToOwned::to_owned))
                    .unwrap_or_default(),
            )),
            session_config: AcpSessionConfigState::new(
                negotiated.session_config.clone(),
                hooks.clone(),
            ),
            supports_session_close: negotiated.supports_session_close,
            supports_set_config_option: Arc::new(AtomicBool::new(true)),
            supports_set_mode: Arc::new(AtomicBool::new(true)),
            pending_permissions: PendingPermissions::default(),
            session_permissions: SessionPermissions::new(),
            closing: Arc::new(AtomicBool::new(false)),
            manual_compact_running: Arc::new(AtomicBool::new(false)),
            pid,
            cwd,
            context_window: negotiated.context_window,
            #[cfg(unix)]
            mcp_connections: Default::default(),
            configured_mcp_servers: negotiated.mcp_servers.clone(),
            mcp_servers: Arc::new(RwLock::new(negotiated.mcp_servers.clone())),
            message_rx: Some(rx),
            loop_task: None,
            side_channel_task: StdMutex::new(None),
            terminals: Arc::new(TerminalRegistry::default()),
            local_tx: Some(local_tx),
            hooks,
            indexer,
            replay_suppression: Arc::new(AtomicBool::new(false)),
            pending_prompt_receipts: Arc::new(PendingPromptReceipts::default()),
            prompt_turn_lock: Arc::new(PromptTurns::new(negotiated.supports_prompt_steering)),
            prompt_cancel,
            opened_fresh,
        }
    }
}

async fn emit_init_event(
    tx: &mpsc::Sender<Result<RuntimeEvent, RuntimeError>>,
    negotiated: &NegotiatedSession,
) {
    let raw = serde_json::json!({
        "type": "session.init",
        "transport": "acp",
        "model": negotiated.model,
        "mcp_servers": negotiated.mcp_servers.iter().map(|s| serde_json::json!({
            "name": s.name,
            "status": s.status,
        })).collect::<Vec<_>>(),
    });
    let init_event = RuntimeEvent::new(
        RuntimeEventMetadata {
            session_id: Some(negotiated.session_id.clone()),
            usage: None,
            context_window: negotiated.context_window,
            raw,
        },
        RuntimeEventKind::Init(RuntimeInitEvent {
            model: negotiated.model.clone(),
            mcp_servers: negotiated.mcp_servers.clone(),
            context_window: negotiated.context_window,
        }),
    );
    if let Err(error) = tx.send(Ok(init_event)).await {
        tracing::warn!(%error, "failed to send ACP init event");
    }
}
