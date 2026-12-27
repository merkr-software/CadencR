mod close;
mod compact;
mod compact_turn;
mod implementation;
mod interrupt;
mod modes;
mod prompt;

pub use implementation::{AcpRuntimeSession, MESSAGE_CHANNEL_CAPACITY};
pub(super) use interrupt::queue_stop_escalation;

use super::server_requests::{spawn_event_loop, EventLoopConfig};
use cadencr_acp::event_hub::AcpReliableEventReceiver;
use cadencr_acp::host::McpApproval;
use cadencr_agent_api::adapter::RuntimeError;
use std::sync::Arc;

impl AcpRuntimeSession {
    pub async fn current_session_id(&self) -> Option<String> {
        self.session_id.read().await.clone()
    }

    async fn require_session_id(&self) -> Result<String, RuntimeError> {
        self.current_session_id()
            .await
            .ok_or_else(|| RuntimeError::new("ACP session id not yet known"))
    }

    pub(super) fn start_event_tasks(
        &mut self,
        session_id: &str,
        event_rx: AcpReliableEventReceiver,
        injected: McpApproval,
        browser_trust: McpApproval,
    ) {
        let tx = self.local_tx().clone();
        self.loop_task = Some(spawn_event_loop(
            self.client.clone(),
            event_rx,
            tx.clone(),
            EventLoopConfig {
                session_id: Arc::clone(&self.session_id),
                current_model: Arc::clone(&self.current_model),
                current_effort: Arc::clone(&self.current_effort),
                current_mode: Arc::clone(&self.current_mode),
                session_config: self.session_config.clone(),
                cwd: self.cwd.clone(),
                closing: Arc::clone(&self.closing),
                pending_permissions: Arc::clone(&self.pending_permissions),
                session_permissions: self.session_permissions.clone(),
                terminals: Arc::clone(&self.terminals),
                hooks: self.hooks.clone(),
                indexer: Arc::clone(&self.indexer),
                prompt_turn_lock: Arc::clone(&self.prompt_turn_lock),
                replay_suppression: Arc::clone(&self.replay_suppression),
                pending_prompt_receipts: Arc::clone(&self.pending_prompt_receipts),
                browser_trust: browser_trust.clone(),
                attached_mcp: injected,
                #[cfg(unix)]
                connected_mcp: self.mcp_connections.observed(),
            },
        ));

        // Start the optional listener after Init and the event loop so its
        // events cannot overtake the session's initial state.
        *self
            .side_channel_task
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = self.hooks.start_side_channel(
            session_id,
            self.cwd.as_path(),
            self.context_window,
            browser_trust,
            tx,
        );
    }
}

#[cfg(test)]
mod tests {
    //! End-to-end harness for ACP sessions.
    use super::super::events_stream_blocks::EventIndexer;
    use super::super::permissions::PendingPermissions;
    use super::super::prompt_receipts::PendingPromptReceipts;
    use super::super::provider_hooks::AcpProviderHooks;
    use super::super::server_requests::{spawn_event_loop, EventLoopConfig};
    use super::super::session_config::{snapshot_from_options, AcpSessionConfigState};
    use super::super::session_permissions::SessionPermissions;
    use super::super::terminal_registry::TerminalRegistry;
    use super::super::test_support::spawn_event_barrier_acker;
    use super::super::turn_lifecycle::{drive_initial_prompt, PromptCancel};
    use crate::runtime::test_support::{build_in_memory_client, read_request, write_json_frame};
    use agent_client_protocol::schema::v1::{
        SessionConfigOption, SessionConfigOptionCategory, SessionConfigSelectOption,
    };
    use cadencr_acp::AcpClient;
    use cadencr_agent_api::adapter::{
        AgentRuntimeSession, RuntimeContentBlock, RuntimeEvent, RuntimePermissionMode,
        RuntimeSessionConfigKind, RuntimeSessionConfigValue, RuntimeStreamEvent,
    };
    use serde_json::{json, Value};
    use std::path::PathBuf;
    use std::sync::atomic::AtomicBool;
    use std::sync::{Arc, Mutex as StdMutex};
    use std::time::Duration;
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader, DuplexStream};
    use tokio::sync::{mpsc, RwLock};

    struct PlainHooks;

    #[async_trait::async_trait]
    impl AcpProviderHooks for PlainHooks {
        fn normalize_tool_name(&self, raw: &str) -> String {
            raw.to_string()
        }
        fn normalize_tool_input(&self, _: &str, input: Value) -> Value {
            input
        }
        fn flatten_tool_result_content(&self, blocks: &[Value]) -> Value {
            json!(blocks)
        }
        fn mode_for_permission_mode(&self, mode: RuntimePermissionMode) -> Option<String> {
            Some(match mode {
                RuntimePermissionMode::Plan => "plan".to_string(),
                _ => "build".to_string(),
            })
        }

        fn model_config_id(&self) -> Option<&str> {
            Some("model")
        }
    }

    fn assembled_session(
        client: &AcpClient,
        session_id: &str,
        supports_session_close: bool,
    ) -> super::AcpRuntimeSession {
        assembled_session_with(
            client,
            session_id,
            supports_session_close,
            Arc::new(PlainHooks),
            false,
        )
    }

    fn assembled_session_with(
        client: &AcpClient,
        session_id: &str,
        supports_session_close: bool,
        hooks: Arc<dyn AcpProviderHooks>,
        opened_fresh: bool,
    ) -> super::AcpRuntimeSession {
        let negotiated = super::super::lifecycle::NegotiatedSession {
            session_id: session_id.to_string(),
            model: None,
            mcp_servers: Vec::new(),
            context_window: None,
            current_mode: None,
            session_config: Default::default(),
            supports_session_close,
            supports_prompt_steering: false,
            may_replay_history: false,
        };
        let (tx, rx) = mpsc::channel(8);
        super::AcpRuntimeSession::assemble()
            .client(client)
            .negotiated(&negotiated)
            .cwd(std::env::temp_dir())
            .rx(rx)
            .local_tx(tx)
            .hooks(hooks)
            .indexer(Arc::new(StdMutex::new(EventIndexer::default())))
            .opened_fresh(opened_fresh)
            .call()
    }

    fn model_options(current: &str) -> Vec<SessionConfigOption> {
        vec![SessionConfigOption::select(
            "model",
            "Model",
            current.to_string(),
            vec![
                SessionConfigSelectOption::new("m1", "Model 1"),
                SessionConfigSelectOption::new("m2", "Model 2"),
            ],
        )
        .category(SessionConfigOptionCategory::Model)]
    }

    async fn send_prompt_turn_fixture(stdout: &mut DuplexStream, prompt_id: Value) {
        write_json_frame(
            stdout,
            json!({
                "jsonrpc": "2.0",
                "method": "session/update",
                "params": {
                    "sessionId": "s-e2e",
                    "update": {
                        "sessionUpdate": "tool_call",
                        "toolCallId": "t-read-1",
                        "toolName": "Read",
                        "toolInput": { "path": "README.md" }
                    }
                }
            }),
        )
        .await;
        write_json_frame(
            stdout,
            json!({
                "jsonrpc": "2.0",
                "method": "session/update",
                "params": {
                    "sessionId": "s-e2e",
                    "update": {
                        "sessionUpdate": "tool_call_update",
                        "toolCallId": "t-read-1",
                        "status": "completed",
                        "rawOutput": { "exitCode": 0, "output": "file contents" }
                    }
                }
            }),
        )
        .await;
        write_json_frame(
            stdout,
            json!({
                "jsonrpc": "2.0",
                "method": "session/update",
                "params": {
                    "sessionId": "s-e2e",
                    "update": {
                        "sessionUpdate": "agent_message_chunk",
                        "content": { "type": "text", "text": "all done" }
                    }
                }
            }),
        )
        .await;
        write_json_frame(
            stdout,
            json!({
                "jsonrpc": "2.0",
                "id": prompt_id,
                "result": { "stopReason": "end_turn" }
            }),
        )
        .await;
    }

    async fn collect_until_result<E: std::fmt::Debug>(
        rx: &mut mpsc::Receiver<Result<RuntimeEvent, E>>,
    ) -> Vec<RuntimeEvent> {
        let mut events: Vec<RuntimeEvent> = Vec::new();
        loop {
            let next = tokio::time::timeout(Duration::from_millis(500), rx.recv())
                .await
                .expect("timed out waiting for runtime events")
                .expect("rx channel closed");
            let event = next.expect("runtime error on stream");
            let is_result = event.is_result();
            events.push(event);
            if is_result {
                break;
            }
        }
        events
    }

    fn assert_prompt_turn_drain(events: &[RuntimeEvent], indexer: &Arc<StdMutex<EventIndexer>>) {
        let tool_start = events
            .iter()
            .position(|e| {
                matches!(
                    e.stream_event(),
                    Some(RuntimeStreamEvent::ContentBlockStart {
                        block: RuntimeContentBlock::ToolUse { .. },
                        ..
                    })
                )
            })
            .expect("expected a ToolUse ContentBlockStart");
        let tool_stop = events
            .iter()
            .position(|e| {
                matches!(
                    e.stream_event(),
                    Some(RuntimeStreamEvent::ContentBlockStop { .. })
                )
            })
            .expect("expected a ContentBlockStop");
        assert!(
            tool_stop > tool_start,
            "tool ContentBlockStop must follow its Start"
        );

        let text_start = events
            .iter()
            .position(|e| {
                matches!(
                    e.stream_event(),
                    Some(RuntimeStreamEvent::ContentBlockStart {
                        block: RuntimeContentBlock::Text { .. },
                        ..
                    })
                )
            })
            .expect("expected a Text ContentBlockStart for the streamed agent message");
        assert!(text_start > tool_start, "text Start follows the tool block");

        let result_idx = events.len() - 1;
        assert!(events[result_idx].is_result(), "Result must be terminal");
        let drain_stop = events
            .iter()
            .enumerate()
            .skip(text_start + 1)
            .take_while(|(i, _)| *i < result_idx)
            .find(|(_, e)| {
                matches!(
                    e.stream_event(),
                    Some(RuntimeStreamEvent::ContentBlockStop { .. })
                )
            });
        assert!(
            drain_stop.is_some(),
            "W4 drain: an open text ContentBlockStop must fire before the per-turn Result envelope"
        );
        assert!(
            indexer.lock().unwrap().current_text_index.is_none(),
            "indexer must clear current_text_index after drain"
        );
    }

    #[tokio::test]
    async fn prompt_turn_lifecycle_drains_open_blocks_before_result_e2e() {
        let (client, mut agent_stdout, mut agent_stdin) = build_in_memory_client().await;
        let session_id = Arc::new(RwLock::new(Some("s-e2e".to_string())));
        let model = Arc::new(RwLock::new(None));
        let effort = Arc::new(RwLock::new(None));
        let mode = Arc::new(RwLock::new("build".to_string()));
        let indexer = Arc::new(StdMutex::new(EventIndexer::default()));
        let pending = PendingPermissions::default();
        let lock = super::super::turn_lifecycle::PromptTurnLock::default();
        let cancel = PromptCancel::new();
        let (tx, mut rx) = mpsc::channel(64);

        let event_rx = client.subscribe_reliable();
        let hooks = Arc::new(PlainHooks);
        let cfg = EventLoopConfig {
            session_id: Arc::clone(&session_id),
            current_model: Arc::clone(&model),
            current_effort: Arc::clone(&effort),
            current_mode: Arc::clone(&mode),
            session_config: AcpSessionConfigState::new(Default::default(), hooks.clone()),
            cwd: PathBuf::from("/tmp"),
            closing: Arc::new(AtomicBool::new(false)),
            pending_permissions: pending,
            session_permissions: SessionPermissions::new(),
            terminals: Arc::new(TerminalRegistry::default()),
            hooks,
            replay_suppression: Arc::new(AtomicBool::new(false)),
            pending_prompt_receipts: Arc::new(PendingPromptReceipts::default()),
            browser_trust: Default::default(),
            attached_mcp: Default::default(),
            #[cfg(unix)]
            connected_mcp: Default::default(),
            indexer: Arc::clone(&indexer),
            prompt_turn_lock: Arc::clone(&lock),
        };
        let _loop_task = spawn_event_loop(client.clone(), event_rx, tx.clone(), cfg);

        let driver = tokio::spawn({
            let client = client.clone();
            let session_id = Arc::clone(&session_id);
            let model = Arc::clone(&model);
            let effort = Arc::clone(&effort);
            let indexer = Arc::clone(&indexer);
            let lock = Arc::clone(&lock);
            let cancel = cancel.clone();
            let tx = tx.clone();
            let hooks = Arc::new(PlainHooks);
            async move {
                drive_initial_prompt()
                    .client(&client)
                    .session_id_lock(&session_id)
                    .current_model_lock(&model)
                    .current_effort_lock(&effort)
                    .content(json!("hello"))
                    .tx(&tx)
                    .indexer(&indexer)
                    .hooks(hooks.as_ref())
                    .prompt_turn_lock(&lock)
                    .prompt_cancel(&cancel)
                    .call()
                    .await
            }
        });

        let prompt_req = read_request(&mut agent_stdin).await;
        assert_eq!(prompt_req["method"], "session/prompt");
        let prompt_id = prompt_req["id"].clone();

        send_prompt_turn_fixture(&mut agent_stdout, prompt_id).await;
        driver.await.unwrap().unwrap();

        let events = collect_until_result(&mut rx).await;
        assert_prompt_turn_drain(&events, &indexer);
        drop(tx);
    }

    #[tokio::test]
    async fn set_permission_mode_method_not_found_disables_future_probe_without_error() {
        let (client, mut agent_stdout, mut agent_stdin) = build_in_memory_client().await;
        let negotiated = super::super::lifecycle::NegotiatedSession {
            session_id: "s-mode".to_string(),
            model: None,
            mcp_servers: Vec::new(),
            context_window: None,
            current_mode: None,
            session_config: Default::default(),
            supports_session_close: false,
            supports_prompt_steering: false,
            may_replay_history: false,
        };
        let (tx, rx) = mpsc::channel(8);
        let indexer = Arc::new(StdMutex::new(EventIndexer::default()));
        let session = super::AcpRuntimeSession::assemble()
            .client(&client)
            .negotiated(&negotiated)
            .cwd(std::env::temp_dir())
            .rx(rx)
            .local_tx(tx)
            .hooks(Arc::new(PlainHooks))
            .indexer(indexer)
            .call();
        let current_mode = Arc::clone(&session.current_mode);

        let first = tokio::spawn(async move {
            session
                .set_permission_mode(RuntimePermissionMode::Plan)
                .await
        });
        let request = read_request(&mut agent_stdin).await;
        assert_eq!(request["method"], "session/set_mode");
        let id = request["id"].clone();
        write_json_frame(
            &mut agent_stdout,
            json!({
                "jsonrpc": "2.0",
                "id": id,
                "error": { "code": -32601, "message": "method not found" }
            }),
        )
        .await;
        first
            .await
            .unwrap()
            .expect("MethodNotFound should be treated as unsupported capability");
        assert_eq!(current_mode.read().await.as_str(), "plan");
    }

    #[tokio::test]
    async fn generic_model_write_keeps_legacy_model_path_in_sync() {
        let (client, mut agent_stdout, mut agent_stdin) = build_in_memory_client().await;
        let negotiated = super::super::lifecycle::NegotiatedSession {
            session_id: "s-config".to_string(),
            model: None,
            mcp_servers: Vec::new(),
            context_window: None,
            current_mode: None,
            session_config: snapshot_from_options(&model_options("m1")),
            supports_session_close: false,
            supports_prompt_steering: false,
            may_replay_history: false,
        };
        let (tx, rx) = mpsc::channel(8);
        let session = Arc::new(
            super::AcpRuntimeSession::assemble()
                .client(&client)
                .negotiated(&negotiated)
                .cwd(std::env::temp_dir())
                .rx(rx)
                .local_tx(tx)
                .hooks(Arc::new(PlainHooks))
                .indexer(Arc::new(StdMutex::new(EventIndexer::default())))
                .call(),
        );

        let generic_write = tokio::spawn({
            let session = Arc::clone(&session);
            async move {
                session
                    .set_session_config_option(
                        "model",
                        RuntimeSessionConfigValue::Select("m2".to_string()),
                    )
                    .await
            }
        });
        let request = read_request(&mut agent_stdin).await;
        write_json_frame(
            &mut agent_stdout,
            json!({
                "jsonrpc": "2.0",
                "id": request["id"],
                "result": { "configOptions": model_options("m2") }
            }),
        )
        .await;
        generic_write.await.unwrap().unwrap();
        assert_eq!(session.current_model.read().await.as_deref(), Some("m2"));

        let legacy_write = tokio::spawn({
            let session = Arc::clone(&session);
            async move { session.set_model("m1").await }
        });
        let request = read_request(&mut agent_stdin).await;
        assert_eq!(request["params"]["value"], "m1");
        write_json_frame(
            &mut agent_stdout,
            json!({
                "jsonrpc": "2.0",
                "id": request["id"],
                "result": { "configOptions": model_options("m1") }
            }),
        )
        .await;
        legacy_write.await.unwrap().unwrap();

        assert_eq!(session.current_model.read().await.as_deref(), Some("m1"));
        assert!(matches!(
            &session.session_config.snapshot().await.options[0].kind,
            RuntimeSessionConfigKind::Select { current_value, .. } if current_value == "m1"
        ));
    }

    #[tokio::test]
    async fn interrupt_escalates_visibly_when_agent_never_replies() {
        let (client, _agent_stdout, mut agent_stdin) = build_in_memory_client().await;
        spawn_event_barrier_acker(&client);
        let negotiated = super::super::lifecycle::NegotiatedSession {
            session_id: "s-cancel".to_string(),
            model: None,
            mcp_servers: Vec::new(),
            context_window: None,
            current_mode: None,
            session_config: Default::default(),
            supports_session_close: false,
            supports_prompt_steering: false,
            may_replay_history: false,
        };
        let (tx, rx) = mpsc::channel(8);
        let mut session = super::AcpRuntimeSession::assemble()
            .client(&client)
            .negotiated(&negotiated)
            .cwd(std::env::temp_dir())
            .rx(rx)
            .local_tx(tx)
            .hooks(Arc::new(PlainHooks))
            .indexer(Arc::new(StdMutex::new(EventIndexer::default())))
            .call();
        // The agent never answers the cancel: only the (shortened) grace
        // and the visible escalation may end the turn.
        session.prompt_cancel = PromptCancel::new().with_cancel_grace(Duration::from_millis(100));
        let mut runtime_rx = session.take_message_rx();
        let session = Arc::new(session);

        let prompt = tokio::spawn({
            let session = Arc::clone(&session);
            async move { session.stream_input(json!("hello")).await }
        });
        let prompt_req = read_request(&mut agent_stdin).await;
        assert_eq!(prompt_req["method"], "session/prompt");

        session.interrupt().await.unwrap();
        let cancel = read_request(&mut agent_stdin).await;
        assert_eq!(cancel["method"], "session/cancel");

        let delivery_error = tokio::time::timeout(Duration::from_secs(5), prompt)
            .await
            .expect("escalation should unblock the prompt turn")
            .unwrap()
            .expect_err("a terminated runtime cannot confirm prompt delivery");
        assert!(delivery_error.is_stop_escalation());
        let escalation = runtime_rx
            .recv()
            .await
            .unwrap()
            .expect_err("visible escalation");
        assert!(escalation.is_stop_escalation(), "{escalation:?}");
        assert!(
            escalation.to_string().contains("did not stop"),
            "{escalation}"
        );
        // The killed agent's turn is not finalized: the escalation is its end,
        // and the stream reader stops on it.
        let after = tokio::time::timeout(Duration::from_millis(200), runtime_rx.recv()).await;
        assert!(
            !matches!(after, Ok(Some(Ok(ref event))) if event.is_result()),
            "no Result after a terminated agent: {after:?}"
        );
    }

    #[tokio::test]
    async fn interrupt_ends_the_turn_through_the_agents_cancelled_response() {
        let (client, mut agent_stdout, mut agent_stdin) = build_in_memory_client().await;
        spawn_event_barrier_acker(&client);
        let mut session = assembled_session(&client, "s-cancel-protocol", false);
        let mut runtime_rx = session.take_message_rx();
        let session = Arc::new(session);
        let prompt = tokio::spawn({
            let session = Arc::clone(&session);
            async move { session.stream_input(json!("hello")).await }
        });
        let prompt_req = read_request(&mut agent_stdin).await;
        session.interrupt().await.unwrap();
        let cancel = read_request(&mut agent_stdin).await;
        assert_eq!(cancel["method"], "session/cancel");
        // Well past the old 150 ms kill: the agent is still unwinding.
        tokio::time::sleep(Duration::from_millis(400)).await;
        assert!(!prompt.is_finished());
        let frame = json!({"jsonrpc": "2.0", "id": prompt_req["id"], "result": {"stopReason": "cancelled"}});
        agent_stdout
            .write_all(format!("{frame}\n").as_bytes())
            .await
            .unwrap();
        tokio::time::timeout(Duration::from_secs(2), prompt)
            .await
            .expect("cancelled response ends the turn")
            .unwrap()
            .unwrap();
        let result = runtime_rx
            .recv()
            .await
            .unwrap()
            .expect("no escalation error");
        assert!(result.is_result());
        assert_eq!(result.raw_json()["stop_reason"], "cancelled");
    }

    #[tokio::test]
    async fn interrupt_does_not_deadlock_when_admission_lock_is_held() {
        let (client, _agent_stdout, mut agent_stdin) = build_in_memory_client().await;
        let session = assembled_session(&client, "s-cancel-admission", false);
        let _held_admission = session.prompt_turn_lock.lock_admission().await;

        tokio::time::timeout(Duration::from_secs(2), session.interrupt())
            .await
            .expect("interrupt must not deadlock behind a held admission lock")
            .unwrap();
        let cancel = read_request(&mut agent_stdin).await;
        assert_eq!(cancel["method"], "session/cancel");
    }

    #[tokio::test]
    async fn requires_prompt_queue_tracks_live_compaction_lifecycle() {
        struct CompactHooks;
        #[async_trait::async_trait]
        impl AcpProviderHooks for CompactHooks {
            fn normalize_tool_name(&self, raw: &str) -> String {
                raw.to_string()
            }
            fn normalize_tool_input(&self, _: &str, input: Value) -> Value {
                input
            }
            fn mode_for_permission_mode(&self, _: RuntimePermissionMode) -> Option<String> {
                None
            }
            fn compact_prompt(&self) -> Option<String> {
                Some("/compact".to_string())
            }
        }

        let (client, mut agent_stdout, mut agent_stdin) = build_in_memory_client().await;
        spawn_event_barrier_acker(&client);
        let mut session = assembled_session(&client, "s-compact-flag", false);
        session.hooks = Arc::new(CompactHooks);
        let mut runtime_rx = session.take_message_rx();
        assert!(!session.requires_prompt_queue());

        session.compact().await.unwrap();
        let req = read_request(&mut agent_stdin).await;
        assert_eq!(req["method"], "session/prompt");
        assert!(
            session.requires_prompt_queue(),
            "active compaction must require prompt queueing"
        );

        write_json_frame(
            &mut agent_stdout,
            json!({
                "jsonrpc": "2.0",
                "id": req["id"],
                "result": { "stopReason": "end_turn" }
            }),
        )
        .await;
        tokio::time::timeout(Duration::from_secs(2), async {
            while let Some(item) = runtime_rx.recv().await {
                if item.unwrap().is_result() {
                    break;
                }
            }
        })
        .await
        .expect("compaction turn must emit Result");
        assert!(
            !session.requires_prompt_queue(),
            "compaction must clear requires_prompt_queue before Result"
        );
    }

    #[tokio::test]
    async fn terminate_unresponsive_stop_queues_escalation_and_shuts_down_transport() {
        let (client, _agent_stdout, mut agent_stdin) = build_in_memory_client().await;
        let mut session = assembled_session(&client, "s-force-stop", false);
        let mut runtime_rx = session.take_message_rx();

        assert!(
            session
                .terminate_unresponsive_stop("stuck detached reply".into())
                .await
        );
        let escalation = runtime_rx
            .recv()
            .await
            .unwrap()
            .expect_err("visible stop escalation");
        assert!(escalation.is_stop_escalation(), "{escalation:?}");
        assert!(escalation.to_string().contains("stuck detached reply"));
        let mut line = String::new();
        let read = tokio::time::timeout(Duration::from_secs(2), agent_stdin.read_line(&mut line))
            .await
            .expect("transport must be shut down")
            .unwrap();
        assert_eq!(read, 0);
    }

    #[tokio::test]
    async fn close_uses_session_close_when_advertised() {
        let (client, mut agent_stdout, mut agent_stdin) = build_in_memory_client().await;
        let mut session = assembled_session(&client, "s-close", true);
        let close = tokio::spawn(async move { session.close().await.unwrap() });

        let request = read_request(&mut agent_stdin).await;
        assert_eq!(request["method"], "session/close");
        assert_eq!(request["params"]["sessionId"], "s-close");
        write_json_frame(
            &mut agent_stdout,
            json!({ "jsonrpc": "2.0", "id": request["id"], "result": {} }),
        )
        .await;

        tokio::time::timeout(Duration::from_millis(500), close)
            .await
            .expect("session/close should complete after the agent responds")
            .unwrap();
    }

    #[tokio::test]
    async fn close_closes_runtime_stream_while_session_remains_alive() {
        let (client, mut agent_stdout, mut agent_stdin) = build_in_memory_client().await;
        let mut session = assembled_session(&client, "s-close-stream", true);
        let mut runtime_rx = session.take_message_rx();
        let responder = tokio::spawn(async move {
            let request = read_request(&mut agent_stdin).await;
            assert_eq!(request["method"], "session/close");
            write_json_frame(
                &mut agent_stdout,
                json!({ "jsonrpc": "2.0", "id": request["id"], "result": {} }),
            )
            .await;
        });

        session.close().await.unwrap();
        responder.await.unwrap();

        assert!(
            tokio::time::timeout(Duration::from_millis(100), runtime_rx.recv())
                .await
                .expect("closed runtime stream should not remain pending")
                .is_none()
        );
    }

    #[tokio::test(start_paused = true)]
    async fn unresponsive_session_close_preserves_buffered_events_before_eof() {
        let (client, _agent_stdout, mut agent_stdin) = build_in_memory_client().await;
        let mut session = assembled_session(&client, "s-close-timeout", true);
        let mut runtime_rx = session.take_message_rx();
        session
            .local_tx
            .as_ref()
            .unwrap()
            .try_send(Ok(RuntimeEvent::prompt_received_event("last".into())))
            .unwrap();
        let started = tokio::time::Instant::now();
        let agent = tokio::spawn(async move {
            let close = read_request(&mut agent_stdin).await;
            assert_eq!(close["method"], "session/close");
            let cancel_request = read_request(&mut agent_stdin).await;
            assert_eq!(cancel_request["method"], "$/cancel_request");
            assert_eq!(started.elapsed(), Duration::from_secs(1));
            let cancel = read_request(&mut agent_stdin).await;
            assert_eq!(cancel["method"], "session/cancel");
            assert!(cancel.get("id").is_none());
        });

        tokio::time::timeout(Duration::from_secs(2), session.close())
            .await
            .expect("local teardown must beat the stream-reader deadline")
            .unwrap();
        agent.await.unwrap();

        let last = runtime_rx.try_recv().unwrap().unwrap();
        assert_eq!(last.prompt_received_client_message_id(), Some("last"));
        assert!(
            tokio::time::timeout(Duration::from_millis(100), runtime_rx.recv())
                .await
                .expect("timed-out close must still close the runtime stream")
                .is_none()
        );
    }

    /// What the agent receives next, if anything, within `wait`.
    async fn next_frame_within(
        reader: &mut BufReader<DuplexStream>,
        wait: Duration,
    ) -> Option<Value> {
        let mut line = String::new();
        match tokio::time::timeout(wait, reader.read_line(&mut line)).await {
            Ok(Ok(read)) if read > 0 => Some(serde_json::from_str(line.trim()).unwrap()),
            _ => None,
        }
    }

    /// Callers may close a runtime twice (the shutdown, then its idle
    /// reader): the second close neither tells the agent again nor fails, and
    /// the stream stays ended.
    #[tokio::test]
    async fn a_second_close_does_not_reach_the_stopped_agent() {
        for advertised in [true, false] {
            let (client, mut agent_stdout, mut agent_stdin) = build_in_memory_client().await;
            let mut session = assembled_session(&client, "s-close-twice", advertised);
            let mut runtime_rx = session.take_message_rx();
            let agent = tokio::spawn(async move {
                let request = read_request(&mut agent_stdin).await;
                if advertised {
                    assert_eq!(request["method"], "session/close");
                    write_json_frame(
                        &mut agent_stdout,
                        json!({ "jsonrpc": "2.0", "id": request["id"], "result": {} }),
                    )
                    .await;
                } else {
                    assert_eq!(request["method"], "session/cancel");
                }
                (agent_stdout, agent_stdin)
            });
            session.close().await.unwrap();
            let (_agent_stdout, mut agent_stdin) = agent.await.unwrap();

            tokio::time::timeout(Duration::from_millis(500), session.close())
                .await
                .expect("a second close does not wait on the stopped agent")
                .unwrap();

            assert_eq!(
                next_frame_within(&mut agent_stdin, Duration::from_millis(200)).await,
                None,
                "advertised session/close: {advertised}"
            );
            assert!(runtime_rx.recv().await.is_none());
        }
    }

    /// The shutdown's deadline can drop a close still waiting on
    /// `session/close`: the next close finishes the teardown (the stream
    /// ends) without asking the agent a second time.
    #[tokio::test]
    async fn a_close_after_a_cancelled_one_does_not_ask_the_agent_again() {
        let (client, _agent_stdout, mut agent_stdin) = build_in_memory_client().await;
        let mut session = assembled_session(&client, "s-close-cut", true);
        let mut runtime_rx = session.take_message_rx();

        let cut = tokio::time::timeout(Duration::from_millis(100), session.close()).await;
        assert!(
            cut.is_err(),
            "the unanswered session/close holds the first close"
        );
        let request = read_request(&mut agent_stdin).await;
        assert_eq!(request["method"], "session/close");

        tokio::time::timeout(Duration::from_millis(500), session.close())
            .await
            .expect("the retried close does not wait on the agent")
            .unwrap();

        // The dropped first request is withdrawn (`$/cancel_request`); the
        // session itself is not closed or cancelled a second time.
        while let Some(frame) =
            next_frame_within(&mut agent_stdin, Duration::from_millis(200)).await
        {
            assert_eq!(frame["method"], "$/cancel_request", "asked again: {frame}");
        }
        assert!(
            tokio::time::timeout(Duration::from_millis(100), runtime_rx.recv())
                .await
                .expect("the retried close ends the stream")
                .is_none()
        );
    }

    /// Records the sessions it is asked to discard.
    #[derive(Default)]
    struct DiscardingHooks(StdMutex<Vec<String>>);

    #[async_trait::async_trait]
    impl AcpProviderHooks for DiscardingHooks {
        fn normalize_tool_name(&self, raw: &str) -> String {
            raw.to_string()
        }
        fn normalize_tool_input(&self, _: &str, input: Value) -> Value {
            input
        }
        fn mode_for_permission_mode(&self, _: RuntimePermissionMode) -> Option<String> {
            None
        }
        async fn discard_unprompted_session(
            &self,
            session_id: &str,
        ) -> Result<(), cadencr_agent_api::adapter::RuntimeError> {
            self.0.lock().unwrap().push(session_id.to_string());
            Ok(())
        }
    }

    /// What a close discards: `opened_fresh`, with or without a first prompt
    /// handed to it.
    async fn discarded_on_close(opened_fresh: bool, prompted: bool) -> Vec<String> {
        let (client, _agent_stdout, _agent_stdin) = build_in_memory_client().await;
        let hooks = Arc::new(DiscardingHooks::default());
        let mut session =
            assembled_session_with(&client, "s-warm", false, hooks.clone(), opened_fresh);
        if prompted {
            session.start_first_prompt(json!("hi")).await.unwrap();
        }
        session.close().await.unwrap();
        let discarded = hooks.0.lock().unwrap().clone();
        discarded
    }

    #[tokio::test]
    async fn closing_a_fresh_session_never_prompted_discards_it() {
        assert_eq!(discarded_on_close(true, false).await, ["s-warm"]);
        assert!(discarded_on_close(true, true).await.is_empty());
        assert!(
            discarded_on_close(false, false).await.is_empty(),
            "a resumed session is the user's"
        );
    }

    #[tokio::test]
    async fn a_closed_runtime_refuses_its_first_prompt() {
        let (client, _agent_stdout, _agent_stdin) = build_in_memory_client().await;
        let mut session = assembled_session(&client, "s-gone", false);
        session.close().await.unwrap();
        assert!(session.start_first_prompt(json!("hi")).await.is_err());
    }

    #[tokio::test]
    async fn close_uses_cancel_when_session_close_is_not_advertised() {
        let (client, _agent_stdout, mut agent_stdin) = build_in_memory_client().await;
        let mut session = assembled_session(&client, "s-cancel-close", false);
        let close = tokio::spawn(async move { session.close().await.unwrap() });

        let request = read_request(&mut agent_stdin).await;
        assert_eq!(request["method"], "session/cancel");
        assert_eq!(request["params"]["sessionId"], "s-cancel-close");
        assert!(request.get("id").is_none());

        tokio::time::timeout(Duration::from_millis(500), close)
            .await
            .expect("cancel fallback should not wait for a response")
            .unwrap();
    }

    /// The runtime's terminals lead their own process groups, so closing the
    /// session must stop what they left running.
    #[cfg(unix)]
    #[tokio::test]
    async fn close_stops_what_the_session_terminals_left_running() {
        let (client, _agent_stdout, mut agent_stdin) = build_in_memory_client().await;
        let mut session = assembled_session(&client, "s-close-terminals", false);
        let cwd = std::env::temp_dir();
        let created = session
            .terminals
            .create(
                &json!({ "command": "/bin/sh", "args": ["-c", "sleep 30 & echo $!; exit 0"] }),
                &cwd,
            )
            .await
            .expect("terminal created");
        let id = created["terminalId"].as_str().unwrap().to_string();
        session.terminals.wait_for_exit(&id).await.unwrap();
        let output = session.terminals.output(&id).await.unwrap();
        let descendant: libc::pid_t = output["output"]
            .as_str()
            .unwrap()
            .trim()
            .parse()
            .expect("descendant pid");
        let alive = || unsafe { libc::kill(descendant, 0) == 0 };
        assert!(alive(), "a natural exit leaves the descendant running");

        let close = tokio::spawn(async move { session.close().await.unwrap() });
        let request = read_request(&mut agent_stdin).await;
        assert_eq!(request["method"], "session/cancel");
        tokio::time::timeout(Duration::from_secs(5), close)
            .await
            .expect("close stops the terminals within their grace")
            .unwrap();
        for _ in 0..100 {
            if !alive() {
                return;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        panic!("the descendant outlived the session close");
    }

    #[tokio::test]
    async fn close_error_falls_back_to_cancel() {
        let (client, mut agent_stdout, mut agent_stdin) = build_in_memory_client().await;
        let mut session = assembled_session(&client, "s-close-fallback", true);
        let close = tokio::spawn(async move { session.close().await.unwrap() });

        let request = read_request(&mut agent_stdin).await;
        assert_eq!(request["method"], "session/close");
        write_json_frame(
            &mut agent_stdout,
            json!({
                "jsonrpc": "2.0",
                "id": request["id"],
                "error": { "code": -32601, "message": "method not found" }
            }),
        )
        .await;
        let cancel = read_request(&mut agent_stdin).await;
        assert_eq!(cancel["method"], "session/cancel");
        assert_eq!(cancel["params"]["sessionId"], "s-close-fallback");

        tokio::time::timeout(Duration::from_millis(500), close)
            .await
            .expect("close fallback should complete after cancel")
            .unwrap();
    }
}
