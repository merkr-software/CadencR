use serde_json::{json, Value};
use tokio::io::{duplex, AsyncBufReadExt, AsyncWriteExt, BufReader, DuplexStream};

use cadencr_acp::{AcpClient, AcpClientInfo, AcpEvent};

pub async fn build_in_memory_client() -> (AcpClient, DuplexStream, BufReader<DuplexStream>) {
    let (client_stdout, agent_stdout) = duplex(64 * 1024);
    let (agent_stdin, client_stdin) = duplex(64 * 1024);
    let client = AcpClient::spawn_with_streams(
        Box::new(client_stdin),
        client_stdout,
        tokio::io::empty(),
        AcpClientInfo::default(),
    )
    .await
    .expect("in-memory ACP client should spawn");
    (client, agent_stdout, BufReader::new(agent_stdin))
}

pub fn spawn_event_barrier_acker(client: &AcpClient) {
    let mut events = client.subscribe_reliable();
    tokio::spawn(async move {
        while let Some(event) = events.recv().await {
            if let AcpEvent::EventBarrier(barrier) = event {
                barrier.reach().await;
            }
        }
    });
}

pub fn assembled_prompt_session(
    client: &AcpClient,
    steering: bool,
) -> Box<dyn cadencr_agent_api::adapter::AgentRuntimeSession> {
    use super::events_stream_blocks::EventIndexer;
    use super::lifecycle::NegotiatedSession;
    use super::provider_hooks::AcpProviderHooks;
    use super::session::AcpRuntimeSession;
    use cadencr_agent_api::adapter::RuntimePermissionMode;

    struct NegotiatingHooks;
    impl AcpProviderHooks for NegotiatingHooks {
        fn normalize_tool_name(&self, name: &str) -> String {
            name.to_owned()
        }

        fn normalize_tool_input(&self, _: &str, input: Value) -> Value {
            input
        }

        fn mode_for_permission_mode(&self, _: RuntimePermissionMode) -> Option<String> {
            None
        }

        fn session_capabilities(
            &self,
            steering: bool,
        ) -> Option<cadencr_agent_api::adapter::RuntimeCapabilities> {
            use cadencr_agent_api::adapter::{PromptReceipts, RuntimeCapabilities};
            Some(RuntimeCapabilities {
                receipts: PromptReceipts::steering(steering),
                ..Default::default()
            })
        }
    }

    let cwd = std::env::temp_dir();
    let negotiated = NegotiatedSession {
        session_id: "s-1".into(),
        model: None,
        mcp_servers: Vec::new(),
        context_window: None,
        current_mode: None,
        session_config: Default::default(),
        supports_session_close: false,
        supports_prompt_steering: steering,
        may_replay_history: false,
    };
    let (tx, rx) = tokio::sync::mpsc::channel(8);
    spawn_event_barrier_acker(client);
    Box::new(
        AcpRuntimeSession::assemble()
            .client(client)
            .negotiated(&negotiated)
            .cwd(cwd)
            .rx(rx)
            .local_tx(tx)
            .hooks(std::sync::Arc::new(NegotiatingHooks))
            .indexer(std::sync::Arc::new(std::sync::Mutex::new(
                EventIndexer::default(),
            )))
            .call(),
    )
}

pub async fn read_request(reader: &mut BufReader<DuplexStream>) -> Value {
    let mut line = String::new();
    reader
        .read_line(&mut line)
        .await
        .expect("ACP request frame should be readable");
    serde_json::from_str(line.trim()).expect("ACP request frame should be JSON")
}

pub async fn send_response(stdout: &mut DuplexStream, id: Value, result: Value) {
    write_json_frame(
        stdout,
        json!({ "jsonrpc": "2.0", "id": id, "result": result }),
    )
    .await;
}

pub async fn write_json_frame(stdout: &mut DuplexStream, value: Value) {
    let mut frame = serde_json::to_vec(&value).expect("ACP frame should serialize");
    frame.push(b'\n');
    stdout
        .write_all(&frame)
        .await
        .expect("ACP frame should write");
}

pub use super::session_config::{snapshot_from_options, AcpSessionConfigState};

use super::events_stream_blocks::EventIndexer;
use super::prompt_receipts::PendingPromptReceipts;
use super::server_requests::EventLoopConfig;
use super::terminal_registry::TerminalRegistry;
use std::path::PathBuf;
use std::sync::{atomic::AtomicBool, Arc, Mutex as StdMutex};
use tokio::sync::RwLock;

pub fn event_loop_config(cwd: PathBuf) -> EventLoopConfig {
    let hooks = Arc::new(super::StandardAcpHooks);
    EventLoopConfig {
        session_id: Arc::new(RwLock::new(Some("s-1".to_string()))),
        current_model: Arc::new(RwLock::new(None)),
        current_effort: Arc::new(RwLock::new(None)),
        current_mode: Arc::new(RwLock::new("build".to_string())),
        session_config: super::session_config::AcpSessionConfigState::new(
            Default::default(),
            hooks.clone(),
        ),
        cwd,
        closing: Arc::new(AtomicBool::new(false)),
        pending_permissions: Default::default(),
        session_permissions: Default::default(),
        terminals: Arc::new(TerminalRegistry::default()),
        hooks,
        replay_suppression: Arc::new(AtomicBool::new(false)),
        pending_prompt_receipts: Arc::new(PendingPromptReceipts::default()),
        browser_trust: Default::default(),
        attached_mcp: Default::default(),
        #[cfg(unix)]
        connected_mcp: Default::default(),
        indexer: Arc::new(StdMutex::new(EventIndexer::default())),
        prompt_turn_lock: Default::default(),
    }
}
