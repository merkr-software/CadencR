//! `session.prompt.send`: session-not-found / invalid-id guards, the
//! first-prompt spawn path, and the non-blocking follow-up dispatch.

use super::support::*;

struct RecordingPromptSession {
    tx: mpsc::Sender<Value>,
    message_rx: Option<RuntimeMessageRx>,
}

#[async_trait::async_trait]
impl AgentRuntimeSession for RecordingPromptSession {
    fn take_message_rx(&mut self) -> RuntimeMessageRx {
        self.message_rx.take().unwrap()
    }

    async fn session_id(&self) -> Option<String> {
        Some("runtime-session".to_string())
    }

    async fn stream_input(&self, content: Value) -> Result<(), RuntimeError> {
        self.tx.send(content).await.unwrap();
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

    fn pid(&self) -> Option<u32> {
        None
    }
}

#[tokio::test]
async fn test_prompt_send_without_init_returns_session_not_found() {
    let (tx, mut rx) = mpsc::unbounded_channel();
    let sdk_sessions: SdkSessions = Arc::new(Mutex::new(HashMap::new()));
    let app_state = make_test_app_state().await;

    let envelope = make_envelope(
        "session",
        "prompt.send",
        serde_json::json!({
            "session_id": "999",
            "text": "hello",
        }),
    );
    dispatch_envelope(envelope, &tx, &sdk_sessions, &app_state).await;

    let msg = rx.recv().await.unwrap();
    if let Message::Text(text) = msg {
        let env: WsEnvelope = serde_json::from_str(&text).unwrap();
        assert_eq!(env.action, "error");
        let payload: SessionErrorPayload = serde_json::from_value(env.payload).unwrap();
        assert_eq!(payload.code, "SESSION_NOT_FOUND");
    } else {
        panic!("expected text message");
    }
}

/// A changed project closes the session of a conversation not started yet: a
/// first prompt racing it is refused for the project, not for that session. One
/// closed for another reason is not blamed on the project.
#[tokio::test]
async fn a_first_prompt_racing_a_project_change_names_the_project() {
    let app_state = make_test_app_state().await;
    sqlx::raw_sql(
        "INSERT INTO features (id, project_id, status) VALUES (71, 2, 'provisional'); \
         INSERT INTO agent_sessions (id, feature_id, agent_type, status) \
         VALUES (999, 71, 'session', 'idle')",
    )
    .execute(&app_state.write_pool)
    .await
    .unwrap();
    let sdk_sessions: SdkSessions = Arc::new(Mutex::new(HashMap::new()));
    for (shown, profile, code) in [
        (1, None, "FEATURE_PROJECT_CHANGED"),
        (1, Some("work"), "FEATURE_PROJECT_CHANGED"),
        (2, None, "SESSION_NOT_FOUND"),
    ] {
        let (tx, mut rx) = mpsc::unbounded_channel();
        let prompt = serde_json::json!({
            "session_id": "999", "text": "hello", "project_id": shown, "claude_profile": profile,
        });
        let envelope = make_envelope("session", "prompt.send", prompt);
        dispatch_envelope(envelope, &tx, &sdk_sessions, &app_state).await;

        let Message::Text(text) = rx.recv().await.unwrap() else {
            panic!("expected text message");
        };
        let refused: WsEnvelope = serde_json::from_str(&text).unwrap();
        assert_eq!(refused.payload["code"], code);
        assert!(rx.try_recv().is_err(), "refused once");
    }
}

/// Give `db_id` a live runtime on its spawned selection: a prompt steers it
/// and the receiver gets what the runtime was sent.
async fn activate_recording_session(
    sdk_sessions: &SdkSessions,
    db_id: i64,
) -> mpsc::Receiver<Value> {
    let (prompt_tx, prompt_rx) = mpsc::channel(1);
    let mut sessions = sdk_sessions.lock().await;
    let handle = sessions.get_mut(&db_id).unwrap();
    let (permission_tx, _permission_rx) = session_prompt::permission_response_channel();
    let (_message_tx, message_rx) = mpsc::channel(1);
    handle.state = QueryState::Active {
        query: Arc::new(RwLock::new(Box::new(RecordingPromptSession {
            tx: prompt_tx,
            message_rx: Some(message_rx),
        }))),
        permission_tx,
    };
    handle.spawned_model = handle.desired_model.clone();
    handle.spawned_permission_mode = handle.desired_permission_mode.clone();
    handle.spawned_access_mode = handle.desired_access_mode.clone();
    handle.spawned_thinking_effort = handle.desired_thinking_effort.clone();
    handle.spawned_claude_profile = handle.desired_claude_profile.clone();
    prompt_rx
}

#[tokio::test]
async fn public_replay_flag_is_ignored_and_legacy_prompt_gets_canonical_identity() {
    let (tx, mut rx) = mpsc::unbounded_channel();
    let sdk_sessions: SdkSessions = Arc::new(Mutex::new(HashMap::new()));
    let app_state = make_test_app_state().await;
    let session_id = init_session(&tx, &mut rx, &sdk_sessions, &app_state, 1).await;
    let db_id: i64 = session_id.parse().unwrap();
    let mut prompt_rx = activate_recording_session(&sdk_sessions, db_id).await;

    let envelope = make_envelope(
        "session",
        "prompt.send",
        serde_json::json!({
            "session_id": session_id,
            "text": "legacy steering prompt",
            "replay": true,
        }),
    );
    dispatch_envelope(envelope, &tx, &sdk_sessions, &app_state).await;

    let streamed =
        match tokio::time::timeout(std::time::Duration::from_secs(2), prompt_rx.recv()).await {
            Ok(Some(streamed)) => streamed,
            result => {
                let events: Vec<_> = std::iter::from_fn(|| rx.try_recv().ok()).collect();
                panic!("prompt was not dispatched ({result:?}); websocket events: {events:?}");
            }
        };
    assert_eq!(streamed, serde_json::json!("legacy steering prompt"));

    let rows: Vec<(String, String)> =
        sqlx::query_as("SELECT content, message_uuid FROM agent_messages WHERE session_id = ?")
            .bind(db_id)
            .fetch_all(&app_state.write_pool)
            .await
            .unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].0, "legacy steering prompt");
    assert!(uuid::Uuid::parse_str(&rows[0].1).is_ok());
}

/// The resume planned after a spent limit gives way to the person's own
/// message, not to one a schedule or an agent sends, nor to a `!` command.
#[tokio::test]
async fn only_the_users_own_prompt_cancels_the_planned_resume() {
    let (tx, mut rx) = mpsc::unbounded_channel();
    let sdk_sessions: SdkSessions = Arc::new(Mutex::new(HashMap::new()));
    let (app_state, host) = make_watched_app_state().await;
    let session_id = init_session(&tx, &mut rx, &sdk_sessions, &app_state, 1).await;
    let db_id: i64 = session_id.parse().unwrap();
    let mut prompt_rx = activate_recording_session(&sdk_sessions, db_id).await;
    let send = |text: &'static str| {
        make_envelope(
            "session",
            "prompt.send",
            serde_json::json!({ "session_id": session_id, "text": text }),
        )
    };

    let automatic = crate::ws_session::runtime::application::dispatch_control_prompt(
        &app_state, 1, db_id, "check", false,
    );
    // The stub runtime never confirms delivery; what matters is what it left.
    tokio::time::timeout(std::time::Duration::from_secs(2), automatic)
        .await
        .ok();
    dispatch_envelope(send("!true"), &tx, &sdk_sessions, &app_state).await;
    assert!(!host.heard("user_prompted", db_id));

    while prompt_rx.try_recv().is_ok() {}
    dispatch_envelope(send("go on now"), &tx, &sdk_sessions, &app_state).await;
    assert!(host.heard("user_prompted", db_id));
}

/// The agent waits in `project_ask_ui` and the person types instead: its
/// call returns `cancelled`/`user` and the prompt reaches it. Another
/// session's ask keeps waiting.
#[tokio::test]
async fn a_user_prompt_cancels_the_ui_asks_its_session_waits_on() {
    use crate::ui_asks::{NewUiAsk, UiAskCancelReason, UiAskResult};

    let (tx, mut rx) = mpsc::unbounded_channel();
    let sdk_sessions: SdkSessions = Arc::new(Mutex::new(HashMap::new()));
    let app_state = make_test_app_state().await;
    let session_id = init_session(&tx, &mut rx, &sdk_sessions, &app_state, 1).await;
    let db_id: i64 = session_id.parse().unwrap();
    let mut prompt_rx = activate_recording_session(&sdk_sessions, db_id).await;
    let ask = |session_id: i64| NewUiAsk {
        session_id,
        feature_id: 1,
        title: None,
        spec: serde_json::json!({ "root": "main", "elements": {} }),
    };
    let (_ticket, answer) = app_state.ui_asks.register(ask(db_id));
    let (other, mut other_answer) = app_state.ui_asks.register(ask(db_id + 1));

    let envelope = make_envelope(
        "session",
        "prompt.send",
        serde_json::json!({ "session_id": session_id, "text": "Use Postgres instead" }),
    );
    dispatch_envelope(envelope, &tx, &sdk_sessions, &app_state).await;

    let answered = tokio::time::timeout(std::time::Duration::from_secs(2), answer)
        .await
        .expect("the ask was answered")
        .unwrap();
    assert_eq!(answered, UiAskResult::cancelled(UiAskCancelReason::User));
    let streamed = tokio::time::timeout(std::time::Duration::from_secs(2), prompt_rx.recv())
        .await
        .expect("the prompt was dispatched");
    assert_eq!(streamed, Some(serde_json::json!("Use Postgres instead")));
    assert!(
        other_answer.try_recv().is_err(),
        "another session's ask waits"
    );
    let pending: Vec<String> = app_state
        .ui_asks
        .pending_for_feature(1)
        .into_iter()
        .map(|ask| ask.request_id)
        .collect();
    assert_eq!(pending, vec![other.request_id().to_string()]);
}

/// A widget's answer is not the person writing instead: the agent's
/// `project_ask_ui` call keeps waiting, and the session keeps showing it.
#[tokio::test]
async fn a_widget_answer_leaves_the_ui_asks_waiting() {
    use crate::ui_asks::NewUiAsk;

    let (tx, mut rx) = mpsc::unbounded_channel();
    let sdk_sessions: SdkSessions = Arc::new(Mutex::new(HashMap::new()));
    let app_state = make_test_app_state().await;
    let session_id = init_session(&tx, &mut rx, &sdk_sessions, &app_state, 1).await;
    let db_id: i64 = session_id.parse().unwrap();
    let mut prompt_rx = activate_recording_session(&sdk_sessions, db_id).await;
    let (ticket, mut answer) = app_state.ui_asks.register(NewUiAsk {
        session_id: db_id,
        feature_id: 1,
        title: None,
        spec: serde_json::json!({ "root": "main", "elements": {} }),
    });
    // As `project_ask_ui` shows it while it waits.
    app_state.session_status_tx.broadcast_gate(
        db_id,
        1,
        crate::session_status::PendingKind::Question,
        ticket.request_id().to_string(),
    );
    let mut statuses = app_state.session_status_tx.subscribe();

    let text = "<cadencr-ui-submit widget=\"w\">\n{}\n</cadencr-ui-submit>";
    let envelope = make_envelope(
        "session",
        "prompt.send",
        serde_json::json!({ "session_id": session_id, "text": text, "source": "ui_submission" }),
    );
    dispatch_envelope(envelope, &tx, &sdk_sessions, &app_state).await;

    let streamed = tokio::time::timeout(std::time::Duration::from_secs(2), prompt_rx.recv())
        .await
        .expect("the answer was dispatched");
    assert_eq!(streamed, Some(serde_json::json!(text)));
    assert!(answer.try_recv().is_err(), "the ask still waits");
    let pending: Vec<String> = app_state
        .ui_asks
        .pending_for_feature(1)
        .into_iter()
        .map(|ask| ask.request_id)
        .collect();
    assert_eq!(pending, vec![ticket.request_id().to_string()]);
    // Still shown as waiting on the person, never flipped to "working".
    while let Ok(event) = statuses.try_recv() {
        assert_ne!(
            event.status,
            crate::session_status::AgentStatus::Agent,
            "the session never reads as working while the ask waits"
        );
    }
    let shown = &app_state.session_status_tx.snapshot().states[&session_id];
    assert_eq!(
        (shown.status, shown.request_id.as_deref()),
        (
            crate::session_status::AgentStatus::Question,
            Some(ticket.request_id())
        )
    );
}

#[test]
fn first_prompt_spawn_path_releases_sdk_session_lock_before_awaits() {
    let source = include_str!("../session_prompt/prompt_send_pending.rs");
    let drop_index = source
        .find("drop(sessions);")
        .expect("pending spawn path should explicitly release sdk_sessions");
    let persist_index = source
        .find("// Persist user message")
        .expect("pending spawn path should persist user message");

    assert!(
        drop_index < persist_index,
        "sdk_sessions must be released before awaited first-prompt work"
    );
}

#[tokio::test]
async fn test_first_prompt_broadcasts_agent_before_runtime_spawn() {
    let (tx, mut rx) = mpsc::unbounded_channel();
    let sdk_sessions: SdkSessions = Arc::new(Mutex::new(HashMap::new()));
    let app_state = make_test_app_state().await;
    let missing_cwd = "/tmp/cadencr-test-missing-runtime-cwd";
    let _ = tokio::fs::remove_dir_all(missing_cwd).await;
    let session_id = init_session_with_payload(
        &tx,
        &mut rx,
        &sdk_sessions,
        &app_state,
        SessionInitPayload {
            provider: Some(cadencr_agents::providers::DEFAULT_PROVIDER.to_string()),
            model: None,
            thinking_effort: None,
            permission_mode: None,
            system_prompt: None,
            cwd: Some(missing_cwd.to_string()),
            feature_id: Some(1),
        },
    )
    .await;
    let db_id: i64 = session_id.parse().unwrap();
    let mut status_rx = app_state.session_status_tx.subscribe();

    let envelope = make_envelope(
        "session",
        "prompt.send",
        serde_json::json!({
            "session_id": session_id,
            "text": "start working",
        }),
    );
    dispatch_envelope(envelope, &tx, &sdk_sessions, &app_state).await;

    let status_event = tokio::time::timeout(std::time::Duration::from_secs(2), status_rx.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(status_event.session_id, db_id);
    assert_eq!(
        status_event.status,
        crate::session_status::AgentStatus::Agent
    );
}

#[tokio::test]
async fn test_follow_up_prompt_does_not_block_ws_dispatch() {
    let (tx, mut rx) = mpsc::unbounded_channel();
    let sdk_sessions: SdkSessions = Arc::new(Mutex::new(HashMap::new()));
    let app_state = make_test_app_state().await;
    let session_id = init_session(&tx, &mut rx, &sdk_sessions, &app_state, 1).await;
    let db_id: i64 = session_id.parse().unwrap();
    let release = Arc::new(tokio::sync::Notify::new());
    let mut status_rx = app_state.session_status_tx.subscribe();

    {
        let mut sessions = sdk_sessions.lock().await;
        let handle = sessions.get_mut(&db_id).unwrap();
        let (permission_tx, _permission_rx) = session_prompt::permission_response_channel();
        handle.state = QueryState::Active {
            query: Arc::new(RwLock::new(Box::new(BlockingFollowUpSession::new(
                release.clone(),
            )))),
            permission_tx,
        };
    }

    let envelope = make_envelope(
        "session",
        "prompt.send",
        serde_json::json!({
            "session_id": session_id,
            "text": "please run another command",
        }),
    );
    let result = tokio::time::timeout(
        std::time::Duration::from_secs(5),
        dispatch_envelope(envelope, &tx, &sdk_sessions, &app_state),
    )
    .await;

    release.notify_waiters();
    assert!(
        result.is_ok(),
        "follow-up prompt handling must return without waiting for the provider turn"
    );

    let status_event = status_rx.recv().await.unwrap();
    assert_eq!(status_event.session_id, db_id);
    assert_eq!(
        status_event.status,
        crate::session_status::AgentStatus::Agent
    );
}

#[tokio::test]
async fn test_prompt_send_steers_turn_owned_by_another_connection_without_spawning() {
    // The exact cross-device bug shape: a turn is live on connection A (e.g. a
    // phone, possibly already disconnected), connection B (the host) has only a
    // Pending handle for the same session. B's prompt.send must STEER A's live
    // runtime (Phase 2 via the active-turn registry), never spawn a second
    // agent on the existing conversation.
    let app_state = make_test_app_state().await;
    let feature_id = 1i64;

    // Connection A: owns the live Active turn, recording what gets streamed.
    let (tx_a, mut rx_a) = mpsc::unbounded_channel();
    let owner_sessions: SdkSessions = Arc::new(Mutex::new(HashMap::new()));
    let session_id = init_session(&tx_a, &mut rx_a, &owner_sessions, &app_state, feature_id).await;
    let db_id: i64 = session_id.parse().unwrap();
    let (prompt_tx, mut prompt_rx) = mpsc::channel(1);
    {
        let mut sessions = owner_sessions.lock().await;
        let handle = sessions.get_mut(&db_id).unwrap();
        let (permission_tx, _permission_rx) = session_prompt::permission_response_channel();
        let (_message_tx, message_rx) = mpsc::channel(1);
        handle.state = QueryState::Active {
            query: Arc::new(RwLock::new(Box::new(RecordingPromptSession {
                tx: prompt_tx,
                message_rx: Some(message_rx),
            }))),
            permission_tx,
        };
        handle.spawned_model = handle.desired_model.clone();
        handle.spawned_permission_mode = handle.desired_permission_mode.clone();
        handle.spawned_access_mode = handle.desired_access_mode.clone();
        handle.spawned_thinking_effort = handle.desired_thinking_effort.clone();
        handle.spawned_claude_profile = handle.desired_claude_profile.clone();
    }
    // Register A as the turn's owner in the global registry (as mark_agent_running does).
    app_state
        .active_turns
        .begin_turn(db_id, &owner_sessions)
        .await;

    // Connection B (the host): a Pending handle for the SAME db session id.
    let (tx_b, mut rx_b) = mpsc::unbounded_channel();
    let host_sessions: SdkSessions = Arc::new(Mutex::new(HashMap::new()));
    {
        let mut handle = make_active_handle(feature_id, None);
        handle.state = QueryState::Pending(Default::default());
        host_sessions.lock().await.insert(db_id, handle);
    }

    let envelope = make_envelope(
        "session",
        "prompt.send",
        serde_json::json!({
            "session_id": session_id,
            "text": "continue from the host",
            "message_uuid": "eea8648c-6786-4f20-ae17-56c6878a08ff",
            "track_prompt_receipt": true,
        }),
    );
    dispatch_envelope(envelope, &tx_b, &host_sessions, &app_state).await;

    // The prompt reached A's live runtime — proving it was steered, not spawned
    // (a fresh spawn would never touch this RecordingPromptSession).
    let streamed = tokio::time::timeout(std::time::Duration::from_secs(2), prompt_rx.recv())
        .await
        .expect("host prompt should stream into the existing runtime")
        .unwrap();
    assert_eq!(streamed, serde_json::json!("continue from the host"));

    // Transport acceptance is not an agent receipt. The canonical message
    // must stay pending until the runtime emits its provider receipt (user
    // replay / next response), even though stream_input already returned Ok.
    tokio::task::yield_now().await;
    while let Ok(message) = rx_b.try_recv() {
        let Message::Text(raw) = message else {
            continue;
        };
        let event: WsEnvelope = serde_json::from_str(&raw).unwrap();
        assert_ne!(
            event.action, "prompt_received",
            "stream_input success must not acknowledge the prompt before a runtime receipt"
        );
    }
    let delivery_state: Option<String> = sqlx::query_scalar(
        "SELECT delivery_state FROM agent_messages WHERE session_id = ? AND message_uuid = ?",
    )
    .bind(db_id)
    .bind("eea8648c-6786-4f20-ae17-56c6878a08ff")
    .fetch_one(&app_state.write_pool)
    .await
    .unwrap();
    assert_eq!(delivery_state.as_deref(), Some("pending_agent"));

    // The host's own handle was never converted to Active — no second agent.
    let sessions = host_sessions.lock().await;
    assert!(
        matches!(sessions.get(&db_id).unwrap().state, QueryState::Pending(_)),
        "host handle must stay Pending — the live turn was steered, not respawned"
    );
}

#[tokio::test]
async fn test_prompt_send_with_invalid_session_id_returns_error() {
    let (tx, mut rx) = mpsc::unbounded_channel();
    let sdk_sessions: SdkSessions = Arc::new(Mutex::new(HashMap::new()));
    let app_state = make_test_app_state().await;

    let envelope = make_envelope(
        "session",
        "prompt.send",
        serde_json::json!({
            "session_id": "not-a-number",
            "text": "hello",
        }),
    );
    dispatch_envelope(envelope, &tx, &sdk_sessions, &app_state).await;

    let msg = rx.recv().await.unwrap();
    if let Message::Text(text) = msg {
        let env: WsEnvelope = serde_json::from_str(&text).unwrap();
        assert_eq!(env.action, "error");
        let payload: SessionErrorPayload = serde_json::from_value(env.payload).unwrap();
        assert_eq!(payload.code, "INVALID_SESSION_ID");
    } else {
        panic!("expected text message");
    }
}
