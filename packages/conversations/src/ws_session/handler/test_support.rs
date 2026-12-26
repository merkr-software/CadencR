//! A conversation's runtime and stream reader on their own, for the tests of
//! this domain and of the ones above it.

use std::path::Path;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;

use serde_json::Value;
use tokio::sync::{mpsc, RwLock};

pub use super::session_control::stop_session;
use super::session_prompt;
use super::types::{QueryState, SdkHandle, SdkSessions, SessionConfig, WsSender};
use crate::state::ConversationsContext;
use crate::ws_session::protocol::WsEnvelope;
use cadencr_agents::adapter::{
    AgentRuntimeSession, RuntimeError, RuntimeEvent, RuntimeEventKind, RuntimeEventMetadata,
    RuntimeMessageRx, RuntimePermissionMode, RuntimeSessionWeakHandle, RuntimeStreamEvent,
};

pub fn make_envelope(domain: &str, action: &str, payload: serde_json::Value) -> WsEnvelope {
    WsEnvelope::new(domain, action, payload)
}

/// The handle of a conversation that runs `runtime` in `cwd`.
pub fn running_handle(
    feature_id: i64,
    provider: &str,
    cwd: &Path,
    runtime: impl AgentRuntimeSession + 'static,
) -> SdkHandle {
    let (permission_tx, _permission_rx) = session_prompt::permission_response_channel();
    SdkHandle {
        identity: crate::ws_session::runtime::state::RuntimeHandleIdentity::default(),
        state: QueryState::Active {
            query: Arc::new(RwLock::new(Box::new(runtime))),
            permission_tx,
        },
        feature_id,
        runtime_provider: provider.to_string(),
        desired_model: None,
        spawned_model: None,
        desired_permission_mode: None,
        spawned_permission_mode: None,
        desired_access_mode: None,
        spawned_access_mode: None,
        desired_thinking_effort: None,
        spawned_thinking_effort: None,
        desired_claude_profile: None,
        spawned_claude_profile: None,
        runtime_control_endpoint: None,
        resume_session_id: None,
        config: SessionConfig {
            prompt_receipts: Default::default(),
            cwd: cwd.to_path_buf(),
            canonical_cwd: cwd.to_path_buf(),
            permission_mode: None,
            access_mode: None,
            thinking_effort: None,
            fast_mode: false,
            system_prompt: None,
            allow_bypass_permissions: false,
            claude_profile: None,
            env: None,
            env_unset: Vec::new(),
            overrides: Default::default(),
            runtime_overrides_dirty: false,
            profile_revision: None,
            profile_state_identity: None,
        },
        manual_compact_start: Default::default(),
        manual_compact_spawn_pending: Arc::new(AtomicBool::new(false)),
    }
}

/// Spawn the real stream reader against an in-memory app state. `runtime_provider`
/// selects the adapter (e.g. [`DEFAULT_PROVIDER`](cadencr_agents::providers::DEFAULT_PROVIDER)
/// or `"claude_code"`).
pub fn spawn_test_stream_reader(
    app_state: &ConversationsContext,
    db_session_id: i64,
    feature_id: i64,
    msg_rx: RuntimeMessageRx,
    ws_tx: WsSender,
    sdk_sessions: SdkSessions,
    runtime_provider: &str,
) {
    spawn_test_stream_reader_with_cleanup()
        .app_state(app_state)
        .db_session_id(db_session_id)
        .feature_id(feature_id)
        .msg_rx(msg_rx)
        .ws_tx(ws_tx)
        .sdk_sessions(sdk_sessions)
        .runtime_provider(runtime_provider)
        .cleanup_session_on_end(false)
        .call();
}

#[bon::builder]
pub fn spawn_test_stream_reader_with_cleanup(
    app_state: &ConversationsContext,
    db_session_id: i64,
    feature_id: i64,
    msg_rx: RuntimeMessageRx,
    ws_tx: WsSender,
    sdk_sessions: SdkSessions,
    runtime_provider: &str,
    cleanup_session_on_end: bool,
) {
    let runtime_session_handle = {
        let sessions = sdk_sessions
            .try_lock()
            .expect("test stream reader spawn must not hold the session-map lock");
        sessions
            .get(&db_session_id)
            .and_then(|handle| match &handle.state {
                QueryState::Active { query, .. } => Some(Some(Arc::downgrade(query))),
                QueryState::Pending(_) => None,
            })
            .unwrap_or(None)
    };
    spawn_test_stream_reader_for_runtime()
        .app_state(app_state)
        .db_session_id(db_session_id)
        .feature_id(feature_id)
        .msg_rx(msg_rx)
        .maybe_runtime_session_handle(runtime_session_handle)
        .ws_tx(ws_tx)
        .sdk_sessions(sdk_sessions)
        .runtime_provider(runtime_provider)
        .cleanup_session_on_end(cleanup_session_on_end)
        .call();
}

#[bon::builder]
pub fn spawn_test_stream_reader_for_runtime(
    app_state: &ConversationsContext,
    db_session_id: i64,
    feature_id: i64,
    msg_rx: RuntimeMessageRx,
    runtime_session_handle: Option<RuntimeSessionWeakHandle>,
    ws_tx: WsSender,
    sdk_sessions: SdkSessions,
    runtime_provider: &str,
    cleanup_session_on_end: bool,
) {
    session_prompt::spawn_stream_reader()
        .db_session_id(db_session_id)
        .feature_id(feature_id)
        .message_rx(msg_rx)
        .maybe_runtime_session_handle(runtime_session_handle)
        .sender(ws_tx.into())
        .feature_senders(app_state.ws_feature_senders.clone())
        .write_pool(app_state.write_pool.clone())
        .session_status_tx(app_state.session_status_tx.clone())
        .sdk_sessions(sdk_sessions)
        .runtime_provider(runtime_provider.to_string())
        .app_state(app_state.clone())
        .cleanup_session_on_end(cleanup_session_on_end)
        .call();
}

pub fn message_start(model: &str) -> RuntimeEvent {
    RuntimeEvent::new(
        RuntimeEventMetadata {
            session_id: Some("cli".into()),
            raw: serde_json::json!({ "type": "stream_event" }),
            ..Default::default()
        },
        RuntimeEventKind::StreamEvent {
            event: RuntimeStreamEvent::MessageStart {
                model: Some(model.into()),
                input_tokens: None,
            },
            parent_tool_use_id: None,
        },
    )
}

/// A provider `Result` event: the turn ended.
pub fn result_event() -> RuntimeEvent {
    RuntimeEvent::new(RuntimeEventMetadata::default(), RuntimeEventKind::Result)
}

pub fn background_snapshot(live: usize) -> RuntimeEvent {
    RuntimeEvent::new(RuntimeEventMetadata::default(), RuntimeEventKind::Other)
        .with_background_task_count(Some(live))
}

pub async fn db_status(app_state: &ConversationsContext, db_session_id: i64) -> String {
    sqlx::query_scalar("SELECT status FROM agent_sessions WHERE id = ?")
        .bind(db_session_id)
        .fetch_one(&app_state.write_pool)
        .await
        .unwrap()
}

/// A live runtime that only records the prompts it is given.
pub struct RecordingRuntime {
    pub delivered: mpsc::UnboundedSender<Value>,
}

#[async_trait::async_trait]
impl AgentRuntimeSession for RecordingRuntime {
    fn take_message_rx(&mut self) -> RuntimeMessageRx {
        mpsc::channel(1).1
    }
    async fn session_id(&self) -> Option<String> {
        None
    }
    async fn stream_input(&self, content: Value) -> Result<(), RuntimeError> {
        self.delivered.send(content).unwrap();
        Ok(())
    }
    async fn interrupt(&self) -> Result<(), RuntimeError> {
        Ok(())
    }
    async fn close(&mut self) -> Result<(), RuntimeError> {
        Ok(())
    }
    async fn set_model(&self, _: &str) -> Result<(), RuntimeError> {
        Ok(())
    }
    async fn set_permission_mode(&self, _: RuntimePermissionMode) -> Result<(), RuntimeError> {
        Ok(())
    }
    fn pid(&self) -> Option<u32> {
        None
    }
}

/// Under `start_paused`, tokio jumps the clock to the next timer whenever
/// the runtime idles — including while sqlx waits on its SQLite worker
/// thread, which then trips the pool's acquire timeout. A task that keeps
/// yielding keeps the runtime busy, so only `time::advance` moves the clock.
pub struct FrozenClock(tokio::task::JoinHandle<()>);

impl Drop for FrozenClock {
    fn drop(&mut self) {
        self.0.abort();
    }
}

pub fn freeze_paused_clock() -> FrozenClock {
    FrozenClock(tokio::spawn(async {
        loop {
            tokio::task::yield_now().await;
        }
    }))
}

/// The frozen clock disables tokio timeouts, so waits are bounded in real
/// time: a reader that stalls fails the test instead of hanging it.
pub struct RealDeadline(std::time::Instant);

impl RealDeadline {
    pub fn start() -> Self {
        Self(std::time::Instant::now() + std::time::Duration::from_secs(30))
    }

    pub fn check(&self, what: &str) {
        assert!(std::time::Instant::now() < self.0, "{what}");
    }
}

pub async fn recv_bounded<T>(rx: &mut mpsc::UnboundedReceiver<T>) -> Option<T> {
    let deadline = RealDeadline::start();
    loop {
        match rx.try_recv() {
            Ok(message) => return Some(message),
            Err(mpsc::error::TryRecvError::Disconnected) => return None,
            Err(mpsc::error::TryRecvError::Empty) => {
                deadline.check("the reader stalled");
                tokio::task::yield_now().await;
            }
        }
    }
}
