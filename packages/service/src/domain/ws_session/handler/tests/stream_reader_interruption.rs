//! Regression coverage for interactive stop/resume semantics. A user stop is
//! control flow, not a child failure, even when the provider represents it as
//! an error result or closes the runtime stream.

use super::support::*;

use crate::domain::agents::adapter::{RuntimeEventMetadata, RuntimeResultError};
use crate::domain::agents::providers::DEFAULT_PROVIDER;

async fn setup_interrupted_session(
    app_state: &ConversationsContext,
    sdk_sessions: &SdkSessions,
    db_session_id: i64,
) {
    sqlx::query("INSERT INTO agent_sessions (id, feature_id, status) VALUES (?, 1, 'running')")
        .bind(db_session_id)
        .execute(&app_state.write_pool)
        .await
        .unwrap();
    let runtime = make_active_handle(1, Some("cli".into()));
    let QueryState::Active { query, .. } = &runtime.state else {
        unreachable!()
    };
    let query = query.clone();
    sdk_sessions.lock().await.insert(db_session_id, runtime);
    app_state
        .active_turns
        .begin_turn(db_session_id, sdk_sessions)
        .await;
    app_state
        .active_turns
        .request_interruption(db_session_id, &query)
        .await
        .expect("active turn accepts interruption");
    seed_armed_reply_wait(app_state, db_session_id).await;
}

pub(super) async fn seed_armed_reply_wait(
    app_state: &ConversationsContext,
    responder_session_id: i64,
) {
    sqlx::query(
        "CREATE TABLE agent_session_reply_waits (
            id INTEGER PRIMARY KEY,
            requester_session_id INTEGER NOT NULL,
            responder_session_id INTEGER NOT NULL,
            request_message_id INTEGER,
            kind TEXT NOT NULL,
            status TEXT NOT NULL,
            armed_at TEXT,
            delivered_at TEXT,
            error TEXT,
            delivery_claim_token TEXT,
            delivery_started_at TEXT,
            delivery_message_uuid TEXT,
            report_stop INTEGER NOT NULL DEFAULT 0,
            stopped_at TEXT
        )",
    )
    .execute(&app_state.write_pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO agent_session_reply_waits
         (id, requester_session_id, responder_session_id, request_message_id, kind, status)
         VALUES (1, 9999, ?, 1, 'spawn', 'armed')",
    )
    .bind(responder_session_id)
    .execute(&app_state.write_pool)
    .await
    .unwrap();
}

fn interrupted_error_result() -> RuntimeEvent {
    RuntimeEvent::new(
        RuntimeEventMetadata {
            session_id: Some("cli".into()),
            raw: serde_json::json!({
                "type": "result",
                "subtype": "error_during_execution",
                "is_error": true
            }),
            ..RuntimeEventMetadata::default()
        },
        RuntimeEventKind::Result,
    )
    .with_result_error(Some(RuntimeResultError {
        code: "ERROR_DURING_EXECUTION".into(),
        message: "Claude Code ended the interrupted turn with an error".into(),
    }))
}

async fn drain_actions(
    ws_rx: &mut mpsc::UnboundedReceiver<Message>,
) -> Vec<(String, serde_json::Value)> {
    let mut actions = Vec::new();
    while let Ok(Some(Message::Text(text))) =
        tokio::time::timeout(std::time::Duration::from_millis(100), ws_rx.recv()).await
    {
        let envelope: WsEnvelope = serde_json::from_str(&text).unwrap();
        actions.push((envelope.action, envelope.payload));
    }
    actions
}

async fn assert_benign_stop_state(app_state: &ConversationsContext, session_id: i64) {
    let state: (String, i64, String) = sqlx::query_as(
        "SELECT s.status,
                (SELECT COUNT(*) FROM agent_messages
                 WHERE session_id = s.id AND message_type = 'error'),
                (SELECT status FROM agent_session_reply_waits WHERE id = 1)
         FROM agent_sessions s WHERE s.id = ?",
    )
    .bind(session_id)
    .fetch_one(&app_state.write_pool)
    .await
    .unwrap();
    assert_eq!(state, ("completed".into(), 0, "armed".into()));
    // The transcript says the user stopped the turn, exactly once.
    let markers: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM agent_messages WHERE session_id = ? AND message_type = 'turn_interrupted'",
    )
    .bind(session_id)
    .fetch_one(&app_state.write_pool)
    .await
    .unwrap();
    assert_eq!(markers, 1);
}

#[tokio::test]
async fn interrupt_control_keeps_completion_follow_armed() {
    let app_state = make_test_app_state().await;
    let sdk_sessions = Arc::new(Mutex::new(HashMap::new()));
    let (ws_tx, mut ws_rx) = mpsc::unbounded_channel();
    let session_id = 609;
    sqlx::query("INSERT INTO agent_sessions (id, feature_id, status) VALUES (?, 1, 'running')")
        .bind(session_id)
        .execute(&app_state.write_pool)
        .await
        .unwrap();
    let runtime = make_in_place_effort_handle(1);
    let QueryState::Active { query, .. } = &runtime.state else {
        unreachable!()
    };
    let query = query.clone();
    sdk_sessions.lock().await.insert(session_id, runtime);
    app_state
        .active_turns
        .begin_turn(session_id, &sdk_sessions)
        .await;
    // As `mark_agent_running` announces every turn it starts.
    app_state.session_status_tx.broadcast_running(session_id, 1);
    seed_armed_reply_wait(&app_state, session_id).await;

    dispatch_envelope(
        make_envelope(
            "session",
            "interrupt",
            serde_json::json!({ "session_id": session_id.to_string() }),
        ),
        &ws_tx,
        &sdk_sessions,
        &app_state,
    )
    .await;

    let wait_status: String =
        sqlx::query_scalar("SELECT status FROM agent_session_reply_waits WHERE id = 1")
            .fetch_one(&app_state.write_pool)
            .await
            .unwrap();
    assert_eq!(wait_status, "armed");
    assert!(app_state
        .active_turns
        .take_interruption(session_id, &Arc::downgrade(&query))
        .await
        .is_some());
    assert!(
        ws_rx.try_recv().is_err(),
        "successful stop emits no error reply"
    );
}

#[tokio::test]
async fn intentional_stop_with_stream_close_is_benign_and_keeps_parent_wait_armed() {
    let app_state = make_test_app_state().await;
    let sdk_sessions = Arc::new(Mutex::new(HashMap::new()));
    let (ws_tx, mut ws_rx) = mpsc::unbounded_channel();
    let session_id = 610;
    setup_interrupted_session(&app_state, &sdk_sessions, session_id).await;

    let (msg_tx, msg_rx) = mpsc::channel(1);
    msg_tx
        .send(Ok(message_start("claude-sonnet")))
        .await
        .unwrap();
    drop(msg_tx);
    spawn_test_stream_reader(
        &app_state,
        session_id,
        1,
        msg_rx,
        ws_tx,
        sdk_sessions,
        DEFAULT_PROVIDER,
    );

    let actions = drain_actions(&mut ws_rx).await;
    assert!(actions.iter().all(|(action, _)| action != "error"));
    assert!(actions
        .iter()
        .any(|(action, payload)| { action == "ended" && payload["reason"] == "turn_interrupted" }));
    assert_benign_stop_state(&app_state, session_id).await;
}

/// The stopped turn's end is what tells the parents that asked for it.
#[tokio::test]
async fn a_recorded_stop_reaches_the_parent_that_follows_stops() {
    let app_state = make_test_service_context().await;
    let sdk_sessions = Arc::new(Mutex::new(HashMap::new()));
    let (ws_tx, _ws_rx) = mpsc::unbounded_channel();
    let session_id = 616;
    setup_interrupted_session(&app_state, &sdk_sessions, session_id).await;
    follow_stops(&app_state).await;
    crate::domain::restart_continuations::record_user_stop(
        &app_state.write_pool,
        session_id,
        chrono::Utc::now(),
    )
    .await
    .unwrap();

    let (msg_tx, msg_rx) = mpsc::channel(1);
    msg_tx.send(Ok(interrupted_error_result())).await.unwrap();
    drop(msg_tx);
    spawn_test_stream_reader(
        &app_state,
        session_id,
        1,
        msg_rx,
        ws_tx,
        sdk_sessions,
        DEFAULT_PROVIDER,
    );

    assert_wait_settles(&app_state).await;
}

pub(super) async fn follow_stops(app_state: &ConversationsContext) {
    // A delivery checks that the child is not archived.
    sqlx::raw_sql(
        "ALTER TABLE features ADD COLUMN status TEXT NOT NULL DEFAULT 'active';
         UPDATE agent_session_reply_waits SET report_stop = 1;",
    )
    .execute(&app_state.write_pool)
    .await
    .unwrap();
}

/// The seeded parent has no conversation, so what shows is its wait ending.
pub(super) async fn assert_wait_settles(app_state: &ConversationsContext) {
    tokio::time::timeout(std::time::Duration::from_secs(5), async {
        while wait_status(app_state).await == "armed" {
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("the parent's wait ends with the stop");
}

pub(super) async fn wait_status(app_state: &ConversationsContext) -> String {
    sqlx::query_scalar("SELECT status FROM agent_session_reply_waits WHERE id = 1")
        .fetch_one(&app_state.write_pool)
        .await
        .unwrap()
}

#[tokio::test]
async fn a_stop_that_had_to_kill_the_runtime_is_shown() {
    let app_state = make_test_app_state().await;
    let sdk_sessions = Arc::new(Mutex::new(HashMap::new()));
    let (ws_tx, mut ws_rx) = mpsc::unbounded_channel();
    let session_id = 615;
    setup_interrupted_session(&app_state, &sdk_sessions, session_id).await;

    let (msg_tx, msg_rx) = mpsc::channel(2);
    msg_tx
        .send(Ok(message_start("claude-sonnet")))
        .await
        .unwrap();
    msg_tx
        .send(Err(RuntimeError::stop_escalated(
            "The agent did not stop within 15s after Stop; its process was terminated.",
        )))
        .await
        .unwrap();
    drop(msg_tx);
    spawn_test_stream_reader(
        &app_state,
        session_id,
        1,
        msg_rx,
        ws_tx,
        sdk_sessions,
        DEFAULT_PROVIDER,
    );

    let actions = drain_actions(&mut ws_rx).await;
    assert!(actions
        .iter()
        .any(|(action, payload)| { action == "ended" && payload["reason"] == "turn_interrupted" }));
    assert!(actions.iter().any(|(action, payload)| {
        action == "error" && payload["code"] == "AGENT_STOP_ESCALATED"
    }));
}

#[tokio::test]
async fn intentional_stop_suppresses_provider_error_result_and_parent_failure() {
    let app_state = make_test_app_state().await;
    let sdk_sessions = Arc::new(Mutex::new(HashMap::new()));
    let (ws_tx, mut ws_rx) = mpsc::unbounded_channel();
    let session_id = 611;
    setup_interrupted_session(&app_state, &sdk_sessions, session_id).await;

    let (msg_tx, msg_rx) = mpsc::channel(1);
    msg_tx.send(Ok(interrupted_error_result())).await.unwrap();
    drop(msg_tx);
    spawn_test_stream_reader(
        &app_state,
        session_id,
        1,
        msg_rx,
        ws_tx,
        sdk_sessions,
        DEFAULT_PROVIDER,
    );

    let actions = drain_actions(&mut ws_rx).await;
    assert!(actions.iter().all(|(action, _)| action != "error"));
    assert!(actions
        .iter()
        .any(|(action, payload)| { action == "ended" && payload["reason"] == "turn_interrupted" }));
    assert_benign_stop_state(&app_state, session_id).await;
}

#[tokio::test]
async fn ended_reader_cannot_replace_a_newly_resumed_runtime() {
    let app_state = make_test_app_state().await;
    let sdk_sessions = Arc::new(Mutex::new(HashMap::new()));
    let (ws_tx, mut ws_rx) = mpsc::unbounded_channel();
    let session_id = 612;
    sqlx::query("INSERT INTO agent_sessions (id, feature_id, status) VALUES (?, 1, 'completed')")
        .bind(session_id)
        .execute(&app_state.write_pool)
        .await
        .unwrap();
    sdk_sessions
        .lock()
        .await
        .insert(session_id, make_active_handle(1, Some("old".into())));

    let (msg_tx, msg_rx) = mpsc::channel(1);
    spawn_test_stream_reader_with_cleanup()
        .app_state(&app_state)
        .db_session_id(session_id)
        .feature_id(1)
        .msg_rx(msg_rx)
        .ws_tx(ws_tx)
        .sdk_sessions(sdk_sessions.clone())
        .runtime_provider(DEFAULT_PROVIDER)
        .cleanup_session_on_end(true)
        .call();
    let replacement = make_active_handle(1, Some("new".into()));
    let QueryState::Active {
        query: replacement_query,
        ..
    } = &replacement.state
    else {
        unreachable!()
    };
    let replacement_query = replacement_query.clone();
    sdk_sessions.lock().await.insert(session_id, replacement);
    drop(msg_tx);
    tokio::time::sleep(std::time::Duration::from_millis(100)).await;

    let sessions = sdk_sessions.lock().await;
    let QueryState::Active { query, .. } = &sessions.get(&session_id).unwrap().state else {
        panic!("replacement runtime must remain active");
    };
    assert!(Arc::ptr_eq(query, &replacement_query));
    drop(sessions);
    assert!(drain_actions(&mut ws_rx).await.is_empty());
}

#[tokio::test]
async fn replacement_reader_cannot_consume_an_old_interruption_or_receive_its_end() {
    let app_state = make_test_app_state().await;
    let sdk_sessions = Arc::new(Mutex::new(HashMap::new()));
    let (ws_tx, mut ws_rx) = mpsc::unbounded_channel();
    let session_id = 613;
    sqlx::query("INSERT INTO agent_sessions (id, feature_id, status) VALUES (?, 1, 'running')")
        .bind(session_id)
        .execute(&app_state.write_pool)
        .await
        .unwrap();
    let old = make_active_handle(1, Some("old".into()));
    let QueryState::Active {
        query: old_query, ..
    } = &old.state
    else {
        unreachable!()
    };
    let old_query = old_query.clone();
    sdk_sessions.lock().await.insert(session_id, old);
    app_state
        .active_turns
        .begin_turn(session_id, &sdk_sessions)
        .await;
    app_state
        .active_turns
        .request_interruption(session_id, &old_query)
        .await
        .unwrap();
    seed_armed_reply_wait(&app_state, session_id).await;

    sdk_sessions
        .lock()
        .await
        .insert(session_id, make_active_handle(1, Some("new".into())));
    app_state
        .active_turns
        .begin_turn(session_id, &sdk_sessions)
        .await;
    let (msg_tx, msg_rx) = mpsc::channel(1);
    msg_tx.send(Ok(interrupted_error_result())).await.unwrap();
    drop(msg_tx);
    spawn_test_stream_reader_for_runtime()
        .app_state(&app_state)
        .db_session_id(session_id)
        .feature_id(1)
        .msg_rx(msg_rx)
        .runtime_session_handle(Arc::downgrade(&old_query))
        .ws_tx(ws_tx)
        .sdk_sessions(sdk_sessions)
        .runtime_provider(DEFAULT_PROVIDER)
        .cleanup_session_on_end(false)
        .call();

    assert!(drain_actions(&mut ws_rx).await.is_empty());
    let state: (String, String) = sqlx::query_as(
        "SELECT s.status, w.status FROM agent_sessions s
         JOIN agent_session_reply_waits w ON w.responder_session_id = s.id
         WHERE s.id = ?",
    )
    .bind(session_id)
    .fetch_one(&app_state.write_pool)
    .await
    .unwrap();
    assert_eq!(state, ("running".into(), "armed".into()));
}

#[tokio::test]
async fn closing_question_marks_stopped_turn_and_keeps_parent_wait_armed() {
    let app_state = make_test_app_state().await;
    let sdk_sessions = Arc::new(Mutex::new(HashMap::new()));
    let (ws_tx, mut ws_rx) = mpsc::unbounded_channel();
    let session_id = 616;
    sqlx::query("INSERT INTO agent_sessions (id, feature_id, status, pending_permission) VALUES (?, 1, 'awaiting_user', ?)")
        .bind(session_id)
        .bind(serde_json::json!({ "request_id": "question-350", "tool_name": "AskUserQuestion", "tool_input": { "questions": [] } }).to_string())
        .execute(&app_state.write_pool).await.unwrap();
    sdk_sessions
        .lock()
        .await
        .insert(session_id, make_in_place_effort_handle(1));
    app_state
        .active_turns
        .begin_turn(session_id, &sdk_sessions)
        .await;
    seed_armed_reply_wait(&app_state, session_id).await;
    dispatch_envelope(
        make_envelope(
            "session",
            "gate.close",
            serde_json::json!({
                "session_id": session_id.to_string(),
                "request_id": "question-350", "reason": "escape"
            }),
        ),
        &ws_tx,
        &sdk_sessions,
        &app_state,
    )
    .await;
    let (msg_tx, msg_rx) = mpsc::channel(2);
    msg_tx
        .send(Ok(message_start("claude-sonnet")))
        .await
        .unwrap();
    msg_tx.send(Ok(interrupted_error_result())).await.unwrap();
    spawn_test_stream_reader(
        &app_state,
        session_id,
        1,
        msg_rx,
        ws_tx,
        sdk_sessions,
        DEFAULT_PROVIDER,
    );
    let actions = drain_actions(&mut ws_rx).await;
    assert!(actions.iter().any(|(action, _)| action == "gate.closed"));
    assert!(actions
        .iter()
        .any(|(action, payload)| action == "ended" && payload["reason"] == "turn_interrupted"));
    assert!(actions.iter().all(|(action, _)| action != "error"));
    assert_benign_stop_state(&app_state, session_id).await;
}

/// Memory `codex-async-question-stale-status`: a Stop read the turn as running,
/// but the turn ended before the Stop marked it; the runtime accepted the
/// interrupt with no turn left to end, so no result consumed the mark. The
/// next turn must still end normally instead of having its result taken for
/// the stopped turn's and dropped, which left the session `running`.
#[tokio::test]
async fn a_stop_marked_after_its_turn_ended_does_not_swallow_the_next_turns_result() {
    let app_state = make_test_app_state().await;
    let sdk_sessions = Arc::new(Mutex::new(HashMap::new()));
    let (ws_tx, mut ws_rx) = mpsc::unbounded_channel();
    let session_id = 616;
    sqlx::query("INSERT INTO agent_sessions (id, feature_id, status) VALUES (?, 1, 'running')")
        .bind(session_id)
        .execute(&app_state.write_pool)
        .await
        .unwrap();
    let runtime = make_active_handle(1, Some("cli".into()));
    let QueryState::Active { query, .. } = &runtime.state else {
        unreachable!()
    };
    let query = query.clone();
    sdk_sessions.lock().await.insert(session_id, runtime);
    let turns = &app_state.active_turns;
    turns.begin_turn(session_id, &sdk_sessions).await;
    let (msg_tx, msg_rx) = mpsc::channel(4);
    spawn_test_stream_reader(
        &app_state,
        session_id,
        1,
        msg_rx,
        ws_tx,
        sdk_sessions.clone(),
        DEFAULT_PROVIDER,
    );

    // 1. Turn N ends.
    msg_tx.send(Ok(result_event())).await.unwrap();
    let first = drain_actions(&mut ws_rx).await;
    assert!(
        first.iter().any(|(action, _)| action == "ended"),
        "{first:?}"
    );
    // 2. The Stop's mark lands after that end.
    turns.request_interruption(session_id, &query).await;
    // 3. The user's next prompt starts turn N+1, and it ends.
    turns.begin_turn(session_id, &sdk_sessions).await;
    sqlx::query("UPDATE agent_sessions SET status = 'running' WHERE id = ?")
        .bind(session_id)
        .execute(&app_state.write_pool)
        .await
        .unwrap();
    msg_tx.send(Ok(result_event())).await.unwrap();

    let second = drain_actions(&mut ws_rx).await;
    assert!(
        second
            .iter()
            .any(|(action, payload)| action == "ended" && payload["reason"] == "turn_complete"),
        "{second:?}"
    );
    assert_eq!(db_status(&app_state, session_id).await, "completed");
}

async fn queue_one_prompt(app_state: &ConversationsContext, session_id: i64) {
    sqlx::query("INSERT INTO agent_session_prompt_queue (session_id, content) VALUES (?, 'next')")
        .bind(session_id)
        .execute(&app_state.write_pool)
        .await
        .unwrap();
}

async fn queued_prompt_status(app_state: &ConversationsContext, session_id: i64) -> String {
    sqlx::query_scalar("SELECT status FROM agent_session_prompt_queue WHERE session_id = ?")
        .bind(session_id)
        .fetch_one(&app_state.read_pool)
        .await
        .unwrap()
}

async fn end_interrupted_turn(
    app_state: &ConversationsContext,
    sdk_sessions: SdkSessions,
    session_id: i64,
) {
    let (ws_tx, mut ws_rx) = mpsc::unbounded_channel();
    let (msg_tx, msg_rx) = mpsc::channel(1);
    msg_tx.send(Ok(interrupted_error_result())).await.unwrap();
    drop(msg_tx);
    spawn_test_stream_reader(
        app_state,
        session_id,
        1,
        msg_rx,
        ws_tx,
        sdk_sessions,
        DEFAULT_PROVIDER,
    );
    let actions = drain_actions(&mut ws_rx).await;
    assert!(actions
        .iter()
        .any(|(action, payload)| { action == "ended" && payload["reason"] == "turn_interrupted" }));
}

/// A gate closed with "Reject & Stop" (or a plan reject over the API) stops
/// the turn it held; the queued prompt used to stay pending once that turn
/// ended, because the close tried to deliver it while the turn still ran.
#[tokio::test]
async fn a_turn_stopped_by_closing_its_gate_lets_the_queue_go_on() {
    let app_state = make_test_app_state().await;
    let sdk_sessions = Arc::new(Mutex::new(HashMap::new()));
    let session_id = 616;
    setup_interrupted_session(&app_state, &sdk_sessions, session_id).await;
    app_state.active_turns.queue_after_stop(session_id, 1).await;
    queue_one_prompt(&app_state, session_id).await;

    end_interrupted_turn(&app_state, sdk_sessions, session_id).await;

    // Post-turn queue draining is spawned off `StreamReaderTask` so it never
    // blocks `message_rx`; wait briefly for the background drain to claim the row.
    tokio::time::timeout(std::time::Duration::from_secs(2), async {
        while queued_prompt_status(&app_state, session_id).await == "pending" {
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("post-turn queue drain must claim the queued prompt");
}

/// A plain Stop keeps the queue waiting, as before: the user stopped the agent.
#[tokio::test]
async fn a_plain_stop_keeps_the_queue_waiting() {
    let app_state = make_test_app_state().await;
    let sdk_sessions = Arc::new(Mutex::new(HashMap::new()));
    let session_id = 617;
    setup_interrupted_session(&app_state, &sdk_sessions, session_id).await;
    queue_one_prompt(&app_state, session_id).await;

    end_interrupted_turn(&app_state, sdk_sessions, session_id).await;
    tokio::time::sleep(std::time::Duration::from_millis(25)).await;

    assert_eq!(
        queued_prompt_status(&app_state, session_id).await,
        "pending"
    );
}
