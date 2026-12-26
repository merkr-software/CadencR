//! `session.permission.respond`: persisting AskUserQuestion answers and the
//! guard that skips persistence when the runtime rejects the response.

use super::support::*;
use crate::domain::agents::adapter::RuntimePermissionResponse;
use serde_json::json;

struct AcceptingPermissionSession {
    delivered: mpsc::UnboundedSender<RuntimePermissionResponse>,
}

#[async_trait::async_trait]
impl AgentRuntimeSession for AcceptingPermissionSession {
    fn take_message_rx(&mut self) -> RuntimeMessageRx {
        mpsc::channel(1).1
    }

    async fn session_id(&self) -> Option<String> {
        Some("runtime-session".to_string())
    }

    async fn stream_input(&self, _content: Value) -> Result<(), RuntimeError> {
        Ok(())
    }

    async fn interrupt(&self) -> Result<(), RuntimeError> {
        Ok(())
    }

    async fn close(&mut self) -> Result<(), RuntimeError> {
        Ok(())
    }

    async fn set_model(&self, _model: &str) -> Result<(), RuntimeError> {
        Ok(())
    }

    async fn set_permission_mode(&self, _mode: RuntimePermissionMode) -> Result<(), RuntimeError> {
        Ok(())
    }

    async fn respond_permission(
        &self,
        response: RuntimePermissionResponse,
    ) -> Result<(), RuntimeError> {
        self.delivered.send(response).unwrap();
        Ok(())
    }

    fn pid(&self) -> Option<u32> {
        None
    }
}

fn make_permission_handle(
    feature_id: i64,
) -> (
    SdkHandle,
    mpsc::UnboundedReceiver<RuntimePermissionResponse>,
) {
    let mut handle = make_in_place_effort_handle(feature_id);
    let (delivered, responses) = mpsc::unbounded_channel();
    let (permission_tx, _permission_rx) = session_prompt::permission_response_channel();
    handle.state = QueryState::Active {
        query: Arc::new(RwLock::new(Box::new(AcceptingPermissionSession {
            delivered,
        }))),
        permission_tx,
    };
    (handle, responses)
}

async fn respond(
    state: &ConversationsContext,
    sessions: &SdkSessions,
    payload: Value,
) -> Vec<Value> {
    let (tx, mut rx) = mpsc::unbounded_channel();
    let command = make_envelope("session", "permission.respond", payload);
    let id = command.id.clone();
    dispatch_envelope(command, &tx, sessions, state).await;

    let mut events = Vec::new();
    while let Ok(message) = rx.try_recv() {
        let Message::Text(text) = message else {
            panic!("expected a text frame");
        };
        let event: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(event["domain"], "session");
        events.push(event);
    }
    let reply = events.first().expect("permission.respond must reply");
    assert_eq!(reply["ref"], id, "{events:?}");
    events
}

#[tokio::test]
async fn test_permission_respond_persists_ask_user_question_answer() {
    let app_state = make_test_app_state().await;
    // The form order differs from both alphabetical and answer insertion order.
    let questions = json!([
        {"question": "Targets?", "multiSelect": true},
        {"question": "Color?"}
    ]);
    let pending = json!({
        "request_id": "q-1", "tool_name": "AskUserQuestion",
        "tool_input": {"questions": questions}
    });
    sqlx::query(
        "INSERT INTO agent_sessions (id, feature_id, status, runtime_provider, pending_questions)
         VALUES (1, 1, 'running', 'opencode', ?)",
    )
    .bind(pending.to_string())
    .execute(&app_state.write_pool)
    .await
    .unwrap();

    let (handle, mut delivered) = make_permission_handle(1);
    let sessions = Arc::new(Mutex::new(HashMap::from([(1, handle)])));
    let message_uuid = uuid::Uuid::new_v4().to_string();
    let payload = json!({
        "session_id": "1", "request_id": "q-1", "decision": "allow_once",
        "message_uuid": message_uuid,
        "updated_input": {
            "questions": questions,
            "answers": {"Color?": "Blue", "Targets?": ["Tests", "Docs"]}
        }
    });
    let events = respond(&app_state, &sessions, payload.clone()).await;
    let [ack, message] = events.as_slice() else {
        panic!("expected one acknowledgement and one user message: {events:?}");
    };
    assert_eq!(ack["action"], "acknowledged");
    assert_eq!(ack["payload"]["action"], "permission.respond");
    assert_eq!(message["action"], "user_message");
    let expected = "Targets?\nAnswer: Tests, Docs\n\nColor?\nAnswer: Blue";
    assert_eq!(message["payload"]["text"], expected);
    assert_eq!(message["payload"]["message_uuid"], message_uuid);
    let answer = delivered.try_recv().expect("the agent receives the answer");
    assert_eq!(answer.request_id, "q-1");
    assert_eq!(answer.updated_input.as_ref(), payload.get("updated_input"));

    let retry = respond(&app_state, &sessions, payload).await;
    assert_eq!(retry.len(), 1, "{retry:?}");
    assert_eq!(retry[0]["action"], "error");
    assert_eq!(retry[0]["payload"]["code"], "STALE_GATE");
    assert!(delivered.is_empty(), "the agent must not receive a retry");

    let rows: Vec<(i64, String, String, String, String)> = sqlx::query_as(
        "SELECT id, role, content, message_type, message_uuid FROM agent_messages WHERE session_id = 1",
    )
    .fetch_all(&app_state.read_pool)
    .await
    .unwrap();
    let [(id, role, content, msg_type, stored_uuid)] = rows.as_slice() else {
        panic!("expected exactly one stored answer: {rows:?}");
    };
    assert_eq!(message["payload"]["message_id"], *id);
    assert_eq!(role, "user");
    assert_eq!(content, expected);
    assert_eq!(msg_type, "user_message");
    assert_eq!(stored_uuid, &message_uuid);
}

#[tokio::test]
async fn test_permission_respond_no_persist_without_answers() {
    let app_state = make_test_app_state().await;
    let input = json!({"file_path": "/tmp/test.txt"});
    let pending = json!({"request_id": "write", "tool_name": "Write", "tool_input": input});
    sqlx::query(
        "INSERT INTO agent_sessions (id, feature_id, status, runtime_provider, pending_permission)
         VALUES (1, 1, 'running', 'opencode', ?)",
    )
    .bind(pending.to_string())
    .execute(&app_state.write_pool)
    .await
    .unwrap();

    let (handle, mut delivered) = make_permission_handle(1);
    let sessions = Arc::new(Mutex::new(HashMap::from([(1, handle)])));
    let events = respond(
        &app_state,
        &sessions,
        json!({
            "session_id": "1", "request_id": "write", "decision": "allow_once",
            "updated_input": input
        }),
    )
    .await;
    assert_eq!(events.len(), 1, "{events:?}");
    assert_eq!(events[0]["action"], "acknowledged");
    assert_eq!(delivered.try_recv().unwrap().updated_input, Some(input));
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM agent_messages WHERE session_id = 1")
        .fetch_one(&app_state.read_pool)
        .await
        .unwrap();

    assert_eq!(count, 0);
}

#[tokio::test]
async fn test_permission_respond_does_not_persist_question_answer_when_runtime_rejects() {
    let app_state = make_test_app_state().await;
    let sdk_sessions: SdkSessions = Arc::new(Mutex::new(HashMap::new()));
    let (tx, mut rx) = mpsc::unbounded_channel();
    let feature_id = 1i64;

    let pending_question = serde_json::json!({
        "tool_name": "AskUserQuestion",
        "tool_input": { "question": "Pick a color" },
        "request_id": "q-missing",
        "pattern": null
    });
    let db_session_id = sqlx::query_scalar::<_, i64>(
        "INSERT INTO agent_sessions \
                (feature_id, agent_type, status, runtime_provider, pending_questions) \
             VALUES (?, 'session', 'running', 'opencode', ?) RETURNING id",
    )
    .bind(feature_id)
    .bind(pending_question.to_string())
    .fetch_one(&app_state.write_pool)
    .await
    .unwrap();

    sdk_sessions
        .lock()
        .await
        .insert(db_session_id, make_in_place_effort_handle(feature_id));

    let envelope = make_envelope(
        "session",
        "permission.respond",
        serde_json::json!({
            "session_id": db_session_id.to_string(),
            "request_id": "q-missing",
            "decision": "allow_once",
            "updated_input": {
                "question": "Pick a color",
                "answers": { "Pick a color": "Blue" }
            }
        }),
    );
    dispatch_envelope(envelope, &tx, &sdk_sessions, &app_state).await;

    let msg = rx.recv().await.unwrap();
    if let Message::Text(text) = msg {
        let env: WsEnvelope = serde_json::from_str(&text).unwrap();
        assert_eq!(env.action, "error");
        let payload: SessionErrorPayload = serde_json::from_value(env.payload).unwrap();
        assert_eq!(payload.code, "RUNTIME_PERMISSION_ERROR");
    } else {
        panic!("expected text message");
    }

    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM agent_messages WHERE session_id = ?")
        .bind(db_session_id)
        .fetch_one(&app_state.read_pool)
        .await
        .unwrap();
    assert_eq!(count, 0);
}

#[tokio::test]
async fn test_permission_respond_keeps_newer_pending_permission_stacked() {
    let app_state = make_test_app_state().await;
    let sdk_sessions: SdkSessions = Arc::new(Mutex::new(HashMap::new()));
    let (tx, mut rx) = mpsc::unbounded_channel();
    let feature_id = 1i64;
    let newer_pending = serde_json::json!({
        "request_id": "req-2",
        "tool_name": "Bash",
        "tool_input": { "command": "pwd" },
        "description": "Run pwd"
    });
    let db_session_id = sqlx::query_scalar::<_, i64>(
        "INSERT INTO agent_sessions \
                (feature_id, agent_type, status, runtime_provider, pending_permission) \
             VALUES (?, 'session', 'running', 'opencode', ?) RETURNING id",
    )
    .bind(feature_id)
    .bind(newer_pending.to_string())
    .fetch_one(&app_state.write_pool)
    .await
    .unwrap();

    let (handle, _delivered) = make_permission_handle(feature_id);
    sdk_sessions.lock().await.insert(db_session_id, handle);
    app_state
        .pending_gates
        .register(
            db_session_id,
            crate::domain::gate_registry::PendingGate {
                request_id: "req-1".into(),
                kind: crate::domain::gate_registry::GateKind::Permission,
                payload: serde_json::json!({"request_id":"req-1"}),
            },
        )
        .await;
    app_state
        .pending_gates
        .register(
            db_session_id,
            crate::domain::gate_registry::PendingGate {
                request_id: "req-2".into(),
                kind: crate::domain::gate_registry::GateKind::Permission,
                payload: newer_pending.clone(),
            },
        )
        .await;

    let envelope = make_envelope(
        "session",
        "permission.respond",
        serde_json::json!({
            "session_id": db_session_id.to_string(),
            "request_id": "req-1",
            "decision": "allow_once"
        }),
    );
    dispatch_envelope(envelope, &tx, &sdk_sessions, &app_state).await;

    let msg = rx.recv().await.unwrap();
    if let Message::Text(text) = msg {
        let env: WsEnvelope = serde_json::from_str(&text).unwrap();
        assert_eq!(env.action, "acknowledged");
    } else {
        panic!("expected text message");
    }

    let pending: Option<String> =
        sqlx::query_scalar("SELECT pending_permission FROM agent_sessions WHERE id = ?")
            .bind(db_session_id)
            .fetch_one(&app_state.read_pool)
            .await
            .unwrap();
    assert_eq!(pending, Some(newer_pending.to_string()));
}

#[tokio::test]
async fn test_permission_respond_clears_answered_pending_permission() {
    let app_state = make_test_app_state().await;
    let sdk_sessions: SdkSessions = Arc::new(Mutex::new(HashMap::new()));
    let (tx, mut rx) = mpsc::unbounded_channel();
    let feature_id = 1i64;
    let answered_pending = serde_json::json!({
        "request_id": "req-1",
        "tool_name": "Bash",
        "tool_input": { "command": "ls" },
        "description": "Run ls"
    });
    let db_session_id = sqlx::query_scalar::<_, i64>(
        "INSERT INTO agent_sessions \
                (feature_id, agent_type, status, runtime_provider, pending_permission) \
             VALUES (?, 'session', 'running', 'opencode', ?) RETURNING id",
    )
    .bind(feature_id)
    .bind(answered_pending.to_string())
    .fetch_one(&app_state.write_pool)
    .await
    .unwrap();

    let (handle, _delivered) = make_permission_handle(feature_id);
    sdk_sessions.lock().await.insert(db_session_id, handle);
    dispatch_envelope(
        make_envelope(
            "session",
            "permission.respond",
            serde_json::json!({
                "session_id": db_session_id.to_string(),
                "request_id": "req-1",
                "decision": "allow_once"
            }),
        ),
        &tx,
        &sdk_sessions,
        &app_state,
    )
    .await;

    assert!(matches!(rx.recv().await.unwrap(), Message::Text(_)));
    let pending: Option<String> =
        sqlx::query_scalar("SELECT pending_permission FROM agent_sessions WHERE id = ?")
            .bind(db_session_id)
            .fetch_one(&app_state.read_pool)
            .await
            .unwrap();
    assert_eq!(pending, None);
}
