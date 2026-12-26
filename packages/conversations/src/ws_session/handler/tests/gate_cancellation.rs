//! A gate can be closed, and the turn stopped, while a prompt is still on its
//! way to the runtime.
use super::support::*;
use cadencr_agents::adapter::RuntimePermissionResponse;
use tokio::sync::Notify;
use tokio::time::{timeout, Duration};

struct FullTurnRuntime {
    prompt_started: Arc<Notify>,
    stop: Arc<Notify>,
}

#[async_trait::async_trait]
impl AgentRuntimeSession for FullTurnRuntime {
    fn take_message_rx(&mut self) -> RuntimeMessageRx {
        mpsc::channel(1).1
    }
    async fn session_id(&self) -> Option<String> {
        None
    }
    async fn stream_input(&self, _: Value) -> Result<(), RuntimeError> {
        self.prompt_started.notify_one();
        self.stop.notified().await;
        Ok(())
    }
    async fn respond_permission(&self, _: RuntimePermissionResponse) -> Result<(), RuntimeError> {
        self.stop.notify_one();
        Ok(())
    }
    async fn interrupt(&self) -> Result<(), RuntimeError> {
        self.stop.notify_one();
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

async fn full_turn_prompt_remains_cancellable(close_gate: bool) {
    let state = make_test_app_state().await;
    sqlx::query("INSERT INTO agent_sessions (id, feature_id, status, pending_permission) VALUES (1, 1, 'running', ?)")
        .bind(if close_gate { Some(serde_json::json!({"request_id":"full-turn", "tool_name":"AskUserQuestion", "tool_input":{}}).to_string()) } else { None })
        .execute(&state.write_pool).await.unwrap();
    let prompt_started = Arc::new(Notify::new());
    let query: RuntimeSessionHandle = Arc::new(RwLock::new(Box::new(FullTurnRuntime {
        prompt_started: prompt_started.clone(),
        stop: Arc::new(Notify::new()),
    })));
    let mut handle = make_in_place_effort_handle(1);
    handle.state = QueryState::Active {
        query: query.clone(),
        permission_tx: crate::ws_session::runtime::prompt::permission_response_channel().0,
    };
    let sessions = Arc::new(Mutex::new(HashMap::from([(1, handle)])));
    state.active_turns.begin_turn(1, &sessions).await;
    // As `mark_agent_running` announces every turn it starts.
    state.session_status_tx.broadcast_running(1, 1);
    state.session_runtimes.bind_feature(1, 1, &sessions).await;
    let prompt = tokio::spawn(async move {
        query
            .read()
            .await
            .stream_input(serde_json::json!("long ACP turn"))
            .await
            .unwrap()
    });
    timeout(Duration::from_secs(2), prompt_started.notified())
        .await
        .unwrap();
    let (tx, mut rx) = mpsc::unbounded_channel();
    timeout(
        Duration::from_secs(2),
        dispatch_envelope(
            make_envelope(
                "session",
                if close_gate {
                    "gate.close"
                } else {
                    "interrupt"
                },
                serde_json::json!({"session_id":"1", "request_id":"full-turn", "reason":"escape"}),
            ),
            &tx,
            &sessions,
            &state,
        ),
    )
    .await
    .expect("controls must run while ACP-style prompt RPC is pending");
    timeout(Duration::from_secs(2), prompt)
        .await
        .unwrap()
        .unwrap();
    while let Ok(Message::Text(text)) = rx.try_recv() {
        let envelope: WsEnvelope = serde_json::from_str(&text).unwrap();
        assert_ne!(envelope.action, "error", "{text}");
    }
}

#[tokio::test]
async fn stop_can_interrupt_a_prompt_rpc_that_awaits_the_whole_turn() {
    full_turn_prompt_remains_cancellable(false).await;
}

#[tokio::test]
async fn gate_close_can_interrupt_a_prompt_rpc_that_awaits_the_whole_turn() {
    full_turn_prompt_remains_cancellable(true).await;
}

struct GuardOrderingRuntime {
    control: Arc<Mutex<()>>,
    first: std::sync::atomic::AtomicBool,
    events: mpsc::UnboundedSender<&'static str>,
    release_first_guard: Arc<Notify>,
}

#[async_trait::async_trait]
impl AgentRuntimeSession for GuardOrderingRuntime {
    fn take_message_rx(&mut self) -> RuntimeMessageRx {
        mpsc::channel(1).1
    }
    async fn session_id(&self) -> Option<String> {
        None
    }
    async fn stream_input(&self, _: Value) -> Result<(), RuntimeError> {
        Ok(())
    }
    async fn turn_control_guard(&self) -> Option<tokio::sync::OwnedMutexGuard<()>> {
        self.events.send("requested").unwrap();
        let guard = self.control.clone().lock_owned().await;
        if self.first.swap(false, std::sync::atomic::Ordering::SeqCst) {
            self.events.send("acquired").unwrap();
            self.release_first_guard.notified().await;
        }
        Some(guard)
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

#[tokio::test]
async fn followup_stop_and_queued_runtime_writer_do_not_deadlock() {
    let state = make_test_app_state().await;
    sqlx::query("INSERT INTO agent_sessions (id, feature_id, status) VALUES (1, 1, 'running')")
        .execute(&state.write_pool)
        .await
        .unwrap();
    let (events, mut event_rx) = mpsc::unbounded_channel();
    let release = Arc::new(Notify::new());
    let query: RuntimeSessionHandle = Arc::new(RwLock::new(Box::new(GuardOrderingRuntime {
        control: Default::default(),
        first: AtomicBool::new(true),
        events,
        release_first_guard: release.clone(),
    })));
    let mut handle = make_active_handle(1, None);
    handle.state = QueryState::Active {
        query: query.clone(),
        permission_tx: crate::ws_session::runtime::prompt::permission_response_channel().0,
    };
    let sessions = Arc::new(Mutex::new(HashMap::from([(1, handle)])));
    state.active_turns.begin_turn(1, &sessions).await;
    // As `mark_agent_running` announces every turn it starts.
    state.session_status_tx.broadcast_running(1, 1);
    state.session_runtimes.bind_feature(1, 1, &sessions).await;
    let prompt_state = state.clone();
    let prompt = tokio::spawn(async move {
        crate::ws_session::runtime::application::dispatch_control_prompt(
            &prompt_state,
            1,
            1,
            "steer during turn",
            true,
        )
        .await
        .unwrap()
    });
    assert_eq!(
        timeout(Duration::from_secs(2), event_rx.recv())
            .await
            .unwrap(),
        Some("requested")
    );
    assert_eq!(
        timeout(Duration::from_secs(2), event_rx.recv())
            .await
            .unwrap(),
        Some("acquired")
    );
    let stop_state = state.clone();
    let stop = tokio::spawn(async move {
        let (tx, _rx) = mpsc::unbounded_channel();
        dispatch_envelope(
            make_envelope(
                "session",
                "interrupt",
                serde_json::json!({"session_id":"1"}),
            ),
            &tx,
            &sessions,
            &stop_state,
        )
        .await;
    });
    assert_eq!(
        timeout(Duration::from_secs(2), event_rx.recv())
            .await
            .unwrap(),
        Some("requested")
    );
    let writer_queued = Arc::new(Notify::new());
    let queued = writer_queued.clone();
    let writer = tokio::spawn(async move {
        queued.notify_one();
        let _runtime = query.write().await;
    });
    writer_queued.notified().await;
    release.notify_one();
    timeout(Duration::from_secs(2), async { prompt.await.unwrap(); stop.await.unwrap(); writer.await.unwrap(); }).await.expect("dispatch must not reacquire a read lock behind a queued writer while holding the turn barrier");
}
