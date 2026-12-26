//! `session.delete`: a paused session goes, a running one is refused.

use super::support::*;

#[tokio::test]
async fn test_session_delete_paused_session() {
    let (tx, mut rx) = mpsc::unbounded_channel();
    let sdk_sessions: SdkSessions = Arc::new(Mutex::new(HashMap::new()));
    let app_state = make_test_app_state().await;

    // Create and pause a session
    let session_id_str = init_session(&tx, &mut rx, &sdk_sessions, &app_state, 1).await;
    let db_session_id: i64 = session_id_str.parse().unwrap();
    WsSessionPersistence::mark_paused_static(&app_state.write_pool, db_session_id)
        .await
        .unwrap();

    let envelope = make_envelope(
        "session",
        "delete",
        serde_json::json!({ "session_id": session_id_str }),
    );
    dispatch_envelope(envelope, &tx, &sdk_sessions, &app_state).await;

    let msg = rx.recv().await.unwrap();
    if let Message::Text(text) = msg {
        let env: WsEnvelope = serde_json::from_str(&text).unwrap();
        assert_eq!(env.action, "deleted");
    } else {
        panic!("expected text message");
    }

    // Verify DB row is gone
    let row: Option<(i64,)> = sqlx::query_as("SELECT id FROM agent_sessions WHERE id = ?")
        .bind(db_session_id)
        .fetch_optional(&app_state.read_pool)
        .await
        .unwrap();
    assert!(row.is_none());
}

#[tokio::test]
async fn test_session_delete_running_session_fails() {
    let (tx, mut rx) = mpsc::unbounded_channel();
    let sdk_sessions: SdkSessions = Arc::new(Mutex::new(HashMap::new()));
    let app_state = make_test_app_state().await;

    // Create a session and mark it running (simulating active SDK query)
    let session_id_str = init_session(&tx, &mut rx, &sdk_sessions, &app_state, 1).await;
    let session_id: i64 = session_id_str.parse().unwrap();
    WsSessionPersistence::mark_running_static(&app_state.write_pool, session_id)
        .await
        .unwrap();

    let envelope = make_envelope(
        "session",
        "delete",
        serde_json::json!({ "session_id": session_id_str }),
    );
    dispatch_envelope(envelope, &tx, &sdk_sessions, &app_state).await;

    let msg = rx.recv().await.unwrap();
    if let Message::Text(text) = msg {
        let env: WsEnvelope = serde_json::from_str(&text).unwrap();
        assert_eq!(env.action, "error");
        let payload: SessionErrorPayload = serde_json::from_value(env.payload).unwrap();
        assert_eq!(payload.code, "DELETE_FAILED");
    } else {
        panic!("expected text message");
    }
}

#[tokio::test]
async fn test_session_delete_running_session_keeps_in_memory_handle() {
    let (tx, mut rx) = mpsc::unbounded_channel();
    let sdk_sessions: SdkSessions = Arc::new(Mutex::new(HashMap::new()));
    let app_state = make_test_app_state().await;

    let session_id_str = init_session(&tx, &mut rx, &sdk_sessions, &app_state, 1).await;
    let session_id: i64 = session_id_str.parse().unwrap();
    WsSessionPersistence::mark_running_static(&app_state.write_pool, session_id)
        .await
        .unwrap();
    sdk_sessions.lock().await.insert(
        session_id,
        make_active_handle(1, Some("runtime-session".to_string())),
    );

    let envelope = make_envelope(
        "session",
        "delete",
        serde_json::json!({ "session_id": session_id_str }),
    );
    dispatch_envelope(envelope, &tx, &sdk_sessions, &app_state).await;

    let _ = rx.recv().await.unwrap();
    assert!(sdk_sessions.lock().await.contains_key(&session_id));
}
