//! `app.subscribe.session_status` (snapshot + broadcast forwarding), the
//! silent unknown-action path, and `session.delete`.

use super::support::*;

#[tokio::test]
async fn app_git_status_recovers_from_initial_and_later_scan_failures() {
    use crate::domain::git::{models::GetGitStatusParams, workflow_service::get_git_status};
    use crate::shared::git_cli::run_git;

    let repo = tempfile::tempdir().unwrap();
    run_git(&["init", "-q", "-b", "main"], repo.path())
        .await
        .unwrap();
    let index = repo.path().join(".git/index");
    std::fs::write(&index, b"corrupt index").unwrap();
    let pool = crate::shared::test_db::single_connection_pool().await;
    let project: i64 =
        sqlx::query_scalar("INSERT INTO projects (name, path) VALUES ('p', ?) RETURNING id")
            .bind(repo.path().to_string_lossy().as_ref())
            .fetch_one(&pool)
            .await
            .unwrap();
    let feature_id: i64 =
        sqlx::query_scalar("INSERT INTO features (project_id, title) VALUES (?, 'f') RETURNING id")
            .bind(project)
            .fetch_one(&pool)
            .await
            .unwrap();
    let state = AppState::with_pool(pool);
    let http_error = get_git_status(&state.git, GetGitStatusParams { feature_id })
        .await
        .unwrap_err();
    assert!(http_error.to_string().contains("index"), "{http_error}");

    let (tx, mut rx) = mpsc::unbounded_channel();
    let sessions: SdkSessions = Arc::new(Mutex::new(HashMap::new()));
    let request = make_envelope(
        "app",
        "subscribe.git_status",
        serde_json::json!({ "feature_id": feature_id }),
    );
    let request_id = request.id.clone();
    dispatch_envelope(request, &tx, &sessions, &state).await;
    let initial = next_git_status(&mut rx, None).await;
    assert_eq!(initial.domain, "git");
    assert_eq!(initial.action, "status_error");
    assert_eq!(initial.r#ref.as_deref(), Some(request_id.as_str()));
    assert_eq!(initial.payload["feature_id"], feature_id);
    assert!(initial.payload["error"].as_str().unwrap().contains("index"));
    assert_eq!(initial.payload.get("watcher_error"), Some(&Value::Null));

    std::fs::remove_file(&index).unwrap();
    state
        .git
        .git_watcher
        .confirm_after_write(repo.path(), &state.git)
        .await;
    let recovered = next_git_status(&mut rx, Some("status")).await;
    assert_eq!(recovered.payload["current_branch"], "main");
    assert!(recovered.r#ref.is_none());
    assert_eq!(
        get_git_status(&state.git, GetGitStatusParams { feature_id })
            .await
            .unwrap()
            .current_branch,
        "main"
    );

    std::fs::write(&index, b"corrupt again").unwrap();
    state
        .git
        .git_watcher
        .confirm_after_write(repo.path(), &state.git)
        .await;
    let later = next_git_status(&mut rx, Some("status_error")).await;
    assert_eq!(later.payload["feature_id"], feature_id);
    assert!(later.payload.get("watcher_error").is_none());

    std::fs::remove_file(&index).unwrap();
    std::fs::write(repo.path().join("new.txt"), "new\n").unwrap();
    state
        .git
        .git_watcher
        .confirm_after_write(repo.path(), &state.git)
        .await;
    let recovered = next_git_status(&mut rx, Some("status")).await;
    assert_eq!(recovered.payload["untracked_count"], 1);
    state.git.git_watcher.shutdown().await;
}

async fn next_git_status(
    rx: &mut mpsc::UnboundedReceiver<Message>,
    action: Option<&str>,
) -> WsEnvelope {
    tokio::time::timeout(std::time::Duration::from_secs(15), async {
        loop {
            let Message::Text(text) = rx.recv().await.expect("Git status stream remains open")
            else {
                panic!("expected text message");
            };
            let envelope: WsEnvelope = serde_json::from_str(&text).unwrap();
            if action.is_none_or(|expected| envelope.action == expected) {
                return envelope;
            }
        }
    })
    .await
    .unwrap_or_else(|_| panic!("timed out waiting for Git status {action:?}"))
}

#[tokio::test]
async fn test_app_subscribe_session_status_sends_snapshot() {
    let (tx, mut rx) = mpsc::unbounded_channel();
    let sdk_sessions: SdkSessions = Arc::new(Mutex::new(HashMap::new()));
    let app_state = make_test_app_state().await;

    let envelope = make_envelope("app", "subscribe.session_status", serde_json::json!({}));
    dispatch_envelope(envelope, &tx, &sdk_sessions, &app_state).await;

    let msg = rx.recv().await.unwrap();
    if let Message::Text(text) = msg {
        let env: WsEnvelope = serde_json::from_str(&text).unwrap();
        assert_eq!(env.domain, "app");
        assert_eq!(env.action, "session_status.snapshot");
        // Payload should have a "states" object (empty since no running sessions)
        let states = env.payload.get("states").unwrap();
        assert!(states.is_object());
    } else {
        panic!("expected text message");
    }
}

#[tokio::test]
async fn test_app_subscribe_forwards_broadcast_updates() {
    let (tx, mut rx) = mpsc::unbounded_channel();
    let sdk_sessions: SdkSessions = Arc::new(Mutex::new(HashMap::new()));
    let app_state = make_test_app_state().await;

    let envelope = make_envelope("app", "subscribe.session_status", serde_json::json!({}));
    dispatch_envelope(envelope, &tx, &sdk_sessions, &app_state).await;

    // Drain the snapshot message
    let _ = rx.recv().await.unwrap();

    // Broadcast a status change for session 7 / feature 42.
    app_state.session_status_tx.broadcast(
        7,
        42,
        crate::domain::session_status::AgentStatus::Question,
        Some(crate::domain::session_status::PendingKind::Permission),
    );

    // Give the forwarding task a moment to process
    tokio::time::sleep(std::time::Duration::from_millis(50)).await;

    let msg = rx.recv().await.unwrap();
    if let Message::Text(text) = msg {
        let env: WsEnvelope = serde_json::from_str(&text).unwrap();
        assert_eq!(env.domain, "app");
        assert_eq!(env.action, "session_status.update");
        assert_eq!(env.payload.get("session_id").unwrap().as_i64().unwrap(), 7,);
        assert_eq!(env.payload.get("feature_id").unwrap().as_i64().unwrap(), 42);
        assert_eq!(
            env.payload.get("status").unwrap().as_str().unwrap(),
            "question",
        );
        assert_eq!(
            env.payload.get("kind").unwrap().as_str().unwrap(),
            "permission",
        );
        // Every update carries a monotonic seq so the frontend can reject
        // out-of-order state transitions.
        assert!(env.payload.get("seq").unwrap().as_u64().unwrap() > 0);
    } else {
        panic!("expected text message");
    }
}

#[tokio::test]
async fn test_app_subscribe_forwards_storage_maintenance_updates() {
    let (tx, mut rx) = mpsc::unbounded_channel();
    let sdk_sessions: SdkSessions = Arc::new(Mutex::new(HashMap::new()));
    let app_state = make_test_app_state().await;

    let envelope = make_envelope(
        "app",
        "subscribe.storage_maintenance_events",
        serde_json::json!({}),
    );
    dispatch_envelope(envelope, &tx, &sdk_sessions, &app_state).await;
    app_state.storage_maintenance_events_tx.emit(
        crate::domain::maintenance::StorageMaintenanceEvent::Started {
            task: crate::domain::maintenance::StorageMaintenanceTask::Cleanup,
            completed: 0,
            total: 3,
        },
    );

    let msg = tokio::time::timeout(std::time::Duration::from_secs(1), rx.recv())
        .await
        .unwrap()
        .unwrap();
    let Message::Text(text) = msg else {
        panic!("expected text message");
    };
    let env: WsEnvelope = serde_json::from_str(&text).unwrap();
    assert_eq!(env.domain, "app");
    assert_eq!(env.action, "storage_maintenance");
    assert_eq!(env.payload["phase"], "started");
    assert_eq!(env.payload["task"], "cleanup");
    assert_eq!(env.payload["completed"], 0);
    assert_eq!(env.payload["total"], 3);
}

#[tokio::test]
async fn test_storage_maintenance_subscription_snapshots_a_running_sweep() {
    let (tx, mut rx) = mpsc::unbounded_channel();
    let sdk_sessions: SdkSessions = Arc::new(Mutex::new(HashMap::new()));
    let app_state = make_test_app_state().await;
    app_state.storage_maintenance_events_tx.emit(
        crate::domain::maintenance::StorageMaintenanceEvent::Started {
            task: crate::domain::maintenance::StorageMaintenanceTask::Cleanup,
            completed: 0,
            total: 5,
        },
    );
    app_state.storage_maintenance_events_tx.emit(
        crate::domain::maintenance::StorageMaintenanceEvent::Progress {
            task: crate::domain::maintenance::StorageMaintenanceTask::Cleanup,
            completed: 2,
            total: 5,
        },
    );

    dispatch_envelope(
        make_envelope(
            "app",
            "subscribe.storage_maintenance_events",
            serde_json::json!({}),
        ),
        &tx,
        &sdk_sessions,
        &app_state,
    )
    .await;

    let msg = rx.recv().await.unwrap();
    let Message::Text(text) = msg else {
        panic!("expected text message");
    };
    let env: WsEnvelope = serde_json::from_str(&text).unwrap();
    assert_eq!(env.action, "storage_maintenance");
    assert_eq!(env.payload["phase"], "progress");
    assert_eq!(env.payload["completed"], 2);
    assert_eq!(env.payload["total"], 5);

    app_state.storage_maintenance_events_tx.emit(
        crate::domain::maintenance::StorageMaintenanceEvent::Completed {
            task: crate::domain::maintenance::StorageMaintenanceTask::Cleanup,
            completed: 5,
            total: 5,
        },
    );
    assert!(app_state.storage_maintenance_events_tx.active().is_none());
}

#[tokio::test]
async fn test_app_unknown_action_does_not_error() {
    let (tx, mut rx) = mpsc::unbounded_channel();
    let sdk_sessions: SdkSessions = Arc::new(Mutex::new(HashMap::new()));
    let app_state = make_test_app_state().await;

    let envelope = make_envelope("app", "unknown_action", serde_json::json!({}));
    dispatch_envelope(envelope, &tx, &sdk_sessions, &app_state).await;

    // No message sent (unknown actions are silently ignored)
    assert!(rx.try_recv().is_err());
}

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

#[tokio::test]
async fn broadcast_forwarders_exit_immediately_when_socket_closes() {
    let app_state = make_test_app_state().await;
    let sdk_sessions: SdkSessions = Arc::new(Mutex::new(HashMap::new()));
    let (tx, mut rx) = mpsc::unbounded_channel();

    dispatch_envelope(
        make_envelope("app", "subscribe.session_status", serde_json::json!({})),
        &tx,
        &sdk_sessions,
        &app_state,
    )
    .await;
    let _ = rx.recv().await.unwrap();

    dispatch_envelope(
        make_envelope(
            "app",
            "subscribe.alacritty_config_events",
            serde_json::json!({}),
        ),
        &tx,
        &sdk_sessions,
        &app_state,
    )
    .await;

    dispatch_envelope(
        make_envelope(
            "app",
            "subscribe.forge_status",
            serde_json::json!({ "client_id": "test-client", "visible": true }),
        ),
        &tx,
        &sdk_sessions,
        &app_state,
    )
    .await;

    assert!(app_state.alacritty_config_events_tx.receiver_count() >= 1);
    assert!(app_state.git.forge_events_tx.receiver_count() >= 1);

    // Closing the socket receiver must tear down all three forwarders right away
    // (well under the old 15 s forge sleep and without needing a new broadcast).
    drop(rx);
    tokio::time::timeout(std::time::Duration::from_secs(1), async {
        while app_state.alacritty_config_events_tx.receiver_count() > 0
            || app_state.git.forge_events_tx.receiver_count() > 0
        {
            tokio::task::yield_now().await;
        }
    })
    .await
    .expect("all broadcast forwarders should exit immediately on sender.closed()");
}
