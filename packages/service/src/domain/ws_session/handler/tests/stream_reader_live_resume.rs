//! The real stream reader when the agent process dies mid-turn: Cadencr ends
//! the turn without an error and resumes it, unless the restart guards leave
//! it to the user, who then gets the error as before.

use super::support::*;
use crate::domain::agents::adapter::{RuntimeEventMetadata, RuntimeStreamEvent};
use std::time::Duration;

const FEATURE_ID: i64 = 1;
const KILLED: &str = "Claude Code was terminated by signal 9 (SIGKILL)";

type EventTx = mpsc::Sender<Result<RuntimeEvent, RuntimeError>>;

struct Reader {
    app_state: AppState,
    db_id: i64,
    ws_rx: mpsc::UnboundedReceiver<Message>,
    events: EventTx,
}

fn message_start() -> RuntimeEvent {
    RuntimeEvent::new(
        RuntimeEventMetadata {
            session_id: Some("runtime".into()),
            raw: serde_json::json!({ "type": "stream_event" }),
            ..Default::default()
        },
        RuntimeEventKind::StreamEvent {
            event: RuntimeStreamEvent::MessageStart {
                model: None,
                input_tokens: None,
            },
            parent_tool_use_id: None,
        },
    )
}

impl Reader {
    /// A running session whose reader saw `started` turns begin.
    async fn spawn(db_id: i64, started: bool) -> Self {
        Self::spawn_for(db_id, started, "claude_code").await
    }

    async fn spawn_for(db_id: i64, started: bool, provider: &str) -> Self {
        let app_state = make_test_app_state().await;
        sqlx::query("ALTER TABLE features ADD COLUMN status TEXT NOT NULL DEFAULT 'active'")
            .execute(&app_state.write_pool)
            .await
            .unwrap();
        insert_running_session(&app_state, db_id, FEATURE_ID).await;
        let sessions: SdkSessions = Arc::new(Mutex::new(HashMap::from([(
            db_id,
            make_active_handle(FEATURE_ID, None),
        )])));
        let (events, rx) = mpsc::channel(16);
        let (ws_tx, ws_rx) = mpsc::unbounded_channel();
        spawn_test_stream_reader(&app_state, db_id, FEATURE_ID, rx, ws_tx, sessions, provider);
        if started {
            events.send(Ok(message_start())).await.unwrap();
        }
        Self {
            app_state,
            db_id,
            ws_rx,
            events,
        }
    }

    async fn user_message(&self, content: &str, state: &str, note: Option<&str>) {
        let id: i64 = sqlx::query_scalar(
            "INSERT INTO agent_messages
             (session_id, role, content, message_type, message_uuid, delivery_state)
             VALUES (?, 'user', ?, 'user_message', ?, ?) RETURNING id",
        )
        .bind(self.db_id)
        .bind(content)
        .bind(uuid::Uuid::new_v4().to_string())
        .bind(state)
        .fetch_one(&self.app_state.write_pool)
        .await
        .unwrap();
        if let Some(note) = note {
            sqlx::query(
                "INSERT INTO agent_message_origins (message_id, origin_kind, note)
                 VALUES (?, 'system_generated', ?)",
            )
            .bind(id)
            .bind(note)
            .execute(&self.app_state.write_pool)
            .await
            .unwrap();
        }
    }

    /// Kill the runtime and collect every action the reader sends until it ends.
    async fn kill(self) -> (Self, Vec<(String, Value)>) {
        self.die(RuntimeError::process_ended(KILLED)).await
    }

    /// End the runtime's stream with `error` and collect every action the
    /// reader sends until it ends.
    async fn die(mut self, error: RuntimeError) -> (Self, Vec<(String, Value)>) {
        self.events.send(Err(error)).await.unwrap();
        let mut actions = Vec::new();
        let ended = tokio::time::timeout(Duration::from_secs(30), async {
            while let Some(message) = self.ws_rx.recv().await {
                if let Message::Text(text) = message {
                    let envelope: WsEnvelope = serde_json::from_str(&text).unwrap();
                    actions.push((envelope.action, envelope.payload));
                }
            }
        })
        .await;
        assert!(ended.is_ok(), "the reader never ended: {actions:?}");
        (self, actions)
    }

    async fn count(&self, sql: &'static str) -> i64 {
        sqlx::query_scalar(sql)
            .bind(self.db_id)
            .fetch_one(&self.app_state.write_pool)
            .await
            .unwrap()
    }

    async fn continuations(&self) -> i64 {
        self.count(
            "SELECT COUNT(*) FROM agent_messages m JOIN agent_message_origins o
             ON o.message_id = m.id WHERE m.session_id = ?
             AND o.note IN ('agent_exit_continuation', 'provider_retry_continuation')",
        )
        .await
    }

    /// The resume's prompt is persisted before it is dispatched.
    async fn wait_for_continuation(&self) {
        let deadline = std::time::Instant::now() + Duration::from_secs(30);
        while self.continuations().await == 0 {
            assert!(std::time::Instant::now() < deadline, "no resume was sent");
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }

    /// The provider stayed unreachable: the turn fails and its resume waits.
    /// Returns a device viewing the conversation, told how long.
    async fn lose_the_provider(&self) -> mpsc::UnboundedReceiver<Message> {
        let (device_tx, mut device) = mpsc::unbounded_channel();
        self.app_state
            .ws_feature_senders
            .register(FEATURE_ID, device_tx)
            .await;
        let message = "API Error: 529 Overloaded.";
        let error = RuntimeEvent::new(
            RuntimeEventMetadata::default(),
            RuntimeEventKind::ProviderError {
                message: message.into(),
                code: Some("API_ERROR_529".into()),
                parent_tool_use_id: None,
            },
        );
        let failed = RuntimeEvent::new(RuntimeEventMetadata::default(), RuntimeEventKind::Result)
            .with_result_error(Some(crate::domain::agents::adapter::RuntimeResultError {
                code: "ERROR_DURING_EXECUTION".into(),
                message: message.into(),
            }));
        self.events.send(Ok(error)).await.unwrap();
        self.events.send(Ok(failed)).await.unwrap();
        let waiting = next_stream_status(&mut device).await;
        assert_eq!(waiting["state"], "degraded", "{waiting}");
        assert_eq!(waiting["reason"], "Cadencr retries in 15 s");
        device
    }
}

/// Jumps past the wait before the first resume.
async fn skip_the_wait() {
    tokio::time::pause();
    tokio::time::advance(Duration::from_secs(16)).await;
    tokio::time::resume();
}

/// Long enough for a resume that should not start to show up.
async fn assert_no_continuation(reader: &Reader) {
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert_eq!(reader.continuations().await, 0, "a resume was sent");
}

/// The next `session.stream_status` a device viewing the conversation gets.
async fn next_stream_status(device: &mut mpsc::UnboundedReceiver<Message>) -> Value {
    // Well under the 15 s the resume waits.
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            let Some(Message::Text(text)) = device.recv().await else {
                panic!("the socket closed or sent no text");
            };
            let envelope: WsEnvelope = serde_json::from_str(&text).unwrap();
            if envelope.action == "stream_status" {
                return envelope.payload;
            }
        }
    })
    .await
    .expect("a stream status")
}

fn surfaced_error(actions: &[(String, Value)]) -> bool {
    actions.iter().any(|(action, _)| action == "error")
}

#[tokio::test]
async fn a_cli_killed_mid_turn_is_resumed_without_an_error() {
    let reader = Reader::spawn(901, true).await;
    reader
        .user_message("F2: also run the tests", "pending_agent", None)
        .await;

    let (reader, actions) = reader.kill().await;

    assert!(!surfaced_error(&actions), "{actions:?}");
    let ended = actions.iter().find(|(action, _)| action == "ended");
    assert_eq!(
        ended.map(|(_, payload)| payload["reason"].clone()),
        Some(Value::from("stream_closed")),
        "{actions:?}"
    );
    let errors = reader
        .count(
            "SELECT COUNT(*) FROM agent_messages WHERE session_id = ? AND message_type = 'error'",
        )
        .await;
    assert_eq!(errors, 0, "the reader persisted no error row");
    // The resume starts once the reader is gone.
    reader.wait_for_continuation().await;
}

#[tokio::test]
async fn a_turn_the_provider_failed_is_resumed_after_a_wait() {
    let reader = Reader::spawn(905, true).await;
    let mut device = reader.lose_the_provider().await;
    assert_eq!(reader.continuations().await, 0, "it waits first");

    skip_the_wait().await;

    reader.wait_for_continuation().await;
    assert_eq!(next_stream_status(&mut device).await["state"], "recovered");
}

/// A prompt the user sends meanwhile must not run under "Cadencr retries in",
/// nor be followed by a second turn.
#[tokio::test]
async fn a_prompt_sent_during_the_wait_takes_the_place_of_the_resume() {
    let reader = Reader::spawn(906, true).await;
    let mut device = reader.lose_the_provider().await;

    reader
        .user_message("never mind, do this", "received_agent", None)
        .await;
    reader
        .app_state
        .session_status_tx
        .broadcast_running(reader.db_id, FEATURE_ID);
    assert_eq!(next_stream_status(&mut device).await["state"], "recovered");

    skip_the_wait().await;
    assert_no_continuation(&reader).await;
}

#[tokio::test]
async fn a_conversation_archived_during_the_wait_is_not_resumed() {
    let reader = Reader::spawn(907, true).await;
    let _device = reader.lose_the_provider().await;

    sqlx::query("UPDATE features SET status = 'archived'")
        .execute(&reader.app_state.write_pool)
        .await
        .unwrap();
    skip_the_wait().await;

    assert_no_continuation(&reader).await;
}

/// Codex reports its app-server's death as an event, not an SDK error: the
/// error its event loop ends the stream with must resume the turn too.
#[tokio::test]
async fn a_codex_app_server_killed_mid_turn_is_resumed_without_an_error() {
    let reader = Reader::spawn_for(904, true, crate::domain::agents::codex::PROVIDER_ID).await;
    let died = crate::domain::agents::codex::runtime_error::app_server_exited(None, Some(9));

    let (reader, actions) = reader.die(died).await;

    assert!(!surfaced_error(&actions), "{actions:?}");
    reader.wait_for_continuation().await;
}

#[tokio::test]
async fn the_loop_guard_leaves_a_crashing_turn_to_the_user() {
    let reader = Reader::spawn(902, true).await;
    for _ in 0..3 {
        reader
            .user_message(
                "continue",
                "received_agent",
                Some("agent_exit_continuation"),
            )
            .await;
    }

    let (reader, actions) = reader.kill().await;

    assert!(surfaced_error(&actions), "{actions:?}");
    assert_eq!(reader.continuations().await, 3, "no fourth resume");
}

#[tokio::test]
async fn a_death_before_the_turn_started_keeps_its_error() {
    let reader = Reader::spawn(903, false).await;

    let (reader, actions) = reader.kill().await;

    assert!(surfaced_error(&actions), "{actions:?}");
    assert_eq!(reader.continuations().await, 0);
}
