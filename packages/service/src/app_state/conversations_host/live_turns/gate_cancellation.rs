//! A reply already queued behind a question must outlive cancellation of that
//! question. Exercise the real queue persistence, sweep and control dispatch.

use tokio::sync::Notify;

use super::*;
use crate::domain::agents::adapter::{RuntimePermissionDecision, RuntimePermissionResponse};
use crate::domain::prompt_queue::{acceptance, sweep};
use crate::domain::ws_session::handler::run_command;
use cadencr_conversations::host::ConversationsHost;

struct CancellingRuntime {
    turn_control: Arc<Mutex<()>>,
    interrupt_started: Arc<Notify>,
    finish_interrupt: Arc<Notify>,
    received: mpsc::UnboundedSender<Value>,
}

#[async_trait::async_trait]
impl AgentRuntimeSession for CancellingRuntime {
    fn take_message_rx(&mut self) -> RuntimeMessageRx {
        mpsc::channel(1).1
    }
    async fn session_id(&self) -> Option<String> {
        Some("claude-350".into())
    }
    async fn stream_input(&self, content: Value) -> Result<(), RuntimeError> {
        self.received.send(content).unwrap();
        Ok(())
    }
    async fn respond_permission(
        &self,
        response: RuntimePermissionResponse,
    ) -> Result<(), RuntimeError> {
        assert!(matches!(response.decision, RuntimePermissionDecision::Deny));
        Ok(())
    }
    async fn turn_control_guard(&self) -> Option<tokio::sync::OwnedMutexGuard<()>> {
        Some(self.turn_control.clone().lock_owned().await)
    }
    async fn interrupt(&self) -> Result<(), RuntimeError> {
        self.interrupt_started.notify_one();
        self.finish_interrupt.notified().await;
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

async fn cancel_with_waiting_reply(automatic: bool) {
    let pool = crate::shared::test_db::migrated_pool().await;
    let service = AppState::with_pool(pool.clone());
    let app_state = service.conversations_context();
    let dir = tempfile::tempdir().unwrap();
    sqlx::query("INSERT INTO projects (id, name, path) VALUES (1, 'QA', ?)")
        .bind(dir.path().to_str().unwrap())
        .execute(&pool)
        .await
        .unwrap();
    for (id, title) in [(1, "parent"), (2, "child")] {
        sqlx::query("INSERT INTO features (id, project_id, title) VALUES (?, 1, ?)")
            .bind(id)
            .bind(title)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO agent_sessions (id, feature_id, agent_type, status, runtime_provider) VALUES (?, ?, 'session', 'running', 'claude_code')")
            .bind(id).bind(id).execute(&pool).await.unwrap();
    }
    let gate = serde_json::json!({"request_id":"question-350", "tool_name":"AskUserQuestion", "tool_input":{"questions":[]}});
    sqlx::query("UPDATE agent_sessions SET pending_permission = ? WHERE id = 1")
        .bind(gate.to_string())
        .execute(&pool)
        .await
        .unwrap();
    let interrupt_started = Arc::new(Notify::new());
    let finish_interrupt = Arc::new(Notify::new());
    let (received_tx, mut received_rx) = mpsc::unbounded_channel();
    let runtime = CancellingRuntime {
        turn_control: Default::default(),
        interrupt_started: interrupt_started.clone(),
        finish_interrupt: finish_interrupt.clone(),
        received: received_tx,
    };
    let handle = running_handle(1, DEFAULT_PROVIDER, dir.path(), runtime);
    let sessions = Arc::new(Mutex::new(HashMap::from([(1, handle)])));
    app_state.active_turns.begin_turn(1, &sessions).await;
    app_state
        .session_runtimes
        .bind_feature(1, 1, &sessions)
        .await;
    let reply_uuid = uuid::Uuid::new_v4();
    if automatic {
        sqlx::raw_sql("INSERT INTO agent_messages (id, session_id, role, content, message_type) VALUES (1, 2, 'user', 'do QA', 'user_message'), (2, 2, 'assistant', 'AUTOREPLY350', 'text'); INSERT INTO agent_session_reply_waits (id, requester_session_id, responder_session_id, request_message_id, kind, status, armed_at) VALUES (1, 1, 2, 1, 'message', 'armed', datetime('now'));")
            .execute(&pool).await.unwrap();
    } else {
        acceptance::enqueue_agent_message(
            &app_state,
            1,
            2,
            "<cadencr-reply>CHILD350</cadencr-reply>",
            reply_uuid,
        )
        .await
        .unwrap();
        sweep::spawn(app_state.clone());
    }
    let (ws_tx, mut ws_rx) = mpsc::unbounded_channel();
    let state = app_state.clone();
    let close = tokio::spawn(async move {
        run_command(
            make_envelope(
                "session",
                "gate.close",
                serde_json::json!({
                    "session_id":"1", "request_id":"question-350", "reason":"escape"
                }),
            ),
            &ws_tx,
            &state,
        )
        .await;
    });
    timeout(Duration::from_secs(2), interrupt_started.notified())
        .await
        .unwrap();
    let auto_delivery = if automatic {
        let state = service.clone();
        Some(tokio::spawn(async move {
            let replies = state.owed_replies(2).await.unwrap();
            replies.complete().await.unwrap()
        }))
    } else {
        // Wake the real background sweep while the cancellation is in flight.
        acceptance::enqueue_agent_message(
            &app_state,
            1,
            2,
            "<cadencr-reply>CHILD350</cadencr-reply>",
            reply_uuid,
        )
        .await
        .unwrap();
        None
    };
    assert!(
        timeout(Duration::from_millis(100), received_rx.recv())
            .await
            .is_err(),
        "child reply must not enter the turn being cancelled"
    );
    if !automatic {
        let pending: String = sqlx::query_scalar(
            "SELECT status FROM agent_session_prompt_queue WHERE session_id = 1",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(pending, "pending");
    }
    assert!(
        ws_rx.try_recv().is_err(),
        "gate.closed must not advertise readiness before interruption finishes"
    );
    finish_interrupt.notify_one();
    timeout(Duration::from_secs(3), close)
        .await
        .unwrap()
        .unwrap();
    let reply = timeout(Duration::from_secs(3), received_rx.recv())
        .await
        .unwrap()
        .unwrap();
    assert!(reply.to_string().contains(if automatic {
        "AUTOREPLY350"
    } else {
        "CHILD350"
    }));
    if let Some(delivery) = auto_delivery {
        timeout(Duration::from_secs(3), delivery)
            .await
            .unwrap()
            .unwrap();
    }
    assert!(
        received_rx.try_recv().is_err(),
        "queued reply delivered exactly once"
    );
    if automatic {
        let status: String =
            sqlx::query_scalar("SELECT status FROM agent_session_reply_waits WHERE id = 1")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(status, "delivered");
    } else {
        let delivery: (String, i64) = sqlx::query_as(
            "SELECT status, attempt_count FROM agent_session_prompt_queue WHERE session_id = 1",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(delivery, ("delivered".into(), 1));
    }
}

#[tokio::test]
async fn reply_queued_during_question_is_delivered_only_after_cancel_finishes() {
    cancel_with_waiting_reply(false).await;
}

#[tokio::test]
async fn automatic_child_reply_waits_for_inflight_gate_cancellation() {
    cancel_with_waiting_reply(true).await;
}
