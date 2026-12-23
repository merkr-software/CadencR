//! `session.init`: row creation, resume-session-id capture, validation
//! errors, and the resume `runtime_session_id` notification.

use super::support::*;

#[tokio::test]
async fn workspace_profiles_are_scoped_to_the_project_and_persisted_on_init() {
    use cadencr_agents::claude_code::profiles::{set_active_profile, upsert_profile};
    use cadencr_base::settings_store::global_set;

    let state = make_test_app_state().await;
    sqlx::raw_sql(
        "INSERT INTO projects (id, name, path) VALUES (2, 'Other Project', '/tmp/other');
         UPDATE features SET project_id = 2 WHERE id = 2;
         INSERT INTO features (id, project_id, title) VALUES (3, 2, 'New Feature');",
    )
    .execute(&state.write_pool)
    .await
    .unwrap();
    for profile in ["studio", "research", "personal"] {
        let env = HashMap::from([("CADENCR_QA_PROFILE".to_string(), profile.to_string())]);
        upsert_profile(profile, &env).await.unwrap();
    }
    set_active_profile("personal").await.unwrap();
    global_set(
        "sidebar_workspaces",
        r#"{
            "workspaces": [
                {"id":"default","defaultProfile":{"providerId":"claude_code","profileId":"studio"}},
                {"id":"research","defaultProfile":{"providerId":"claude_code","profileId":"research"}}
            ],
            "projectWorkspaceIds": {"2":"research"}
        }"#,
    )
    .await
    .unwrap();

    for (feature_id, profile) in [(1, "studio"), (2, "research")] {
        assert_init_profile(&state, feature_id, profile).await;
    }

    // Removing the preference follows the active provider profile on fresh
    // conversations. A conversation initialized earlier keeps its account.
    global_set(
        "sidebar_workspaces",
        r#"{"workspaces":[{"id":"default"},{"id":"research"}],"projectWorkspaceIds":{"2":"research"}}"#,
    )
    .await
    .unwrap();
    let restarted = ConversationsContext::quiet(state.read_pool.clone());
    assert_init_profile(&restarted, 2, "research").await;
    assert_init_profile(&restarted, 3, "personal").await;
}

async fn assert_init_profile(state: &ConversationsContext, feature_id: i64, expected: &str) {
    let (tx, mut rx) = mpsc::unbounded_channel();
    let sdk_sessions: SdkSessions = Arc::new(Mutex::new(HashMap::new()));
    let response = init_session_and_get_response(
        &tx,
        &mut rx,
        &sdk_sessions,
        state,
        workspace_profile_init(feature_id),
    )
    .await;
    assert_eq!(response.profile.as_deref(), Some(expected));
    let session_id = response.session_id.parse::<i64>().unwrap();
    let stored: Option<String> =
        sqlx::query_scalar("SELECT profile FROM agent_sessions WHERE id = ?")
            .bind(session_id)
            .fetch_one(&state.read_pool)
            .await
            .unwrap();
    assert_eq!(stored.as_deref(), Some(expected));
    let sessions = sdk_sessions.lock().await;
    let QueryState::Pending(options) = &sessions.get(&session_id).unwrap().state else {
        panic!("expected pending session after init");
    };
    let env = options.env.as_ref().unwrap();
    assert_eq!(
        env.get("CADENCR_QA_PROFILE").map(String::as_str),
        Some(expected)
    );
}

#[tokio::test]
async fn a_missing_workspace_profile_does_not_start_with_another_account() {
    let state = make_test_app_state().await;
    cadencr_base::settings_store::global_set(
        "sidebar_workspaces",
        r#"{
            "workspaces":[{"id":"default","defaultProfile":{"providerId":"claude_code","profileId":"gone"}}],
            "projectWorkspaceIds":{}
        }"#,
    )
    .await
    .unwrap();
    let (tx, mut rx) = mpsc::unbounded_channel();
    let sdk_sessions: SdkSessions = Arc::new(Mutex::new(HashMap::new()));
    let envelope = make_envelope(
        "session",
        "init",
        serde_json::to_value(workspace_profile_init(1)).unwrap(),
    );
    dispatch_envelope(envelope, &tx, &sdk_sessions, &state).await;
    let Message::Text(text) = rx.recv().await.unwrap() else {
        panic!("expected error reply");
    };
    let response: WsEnvelope = serde_json::from_str(&text).unwrap();
    assert_eq!(response.action, "error");
    assert_eq!(response.payload["code"], "PROFILE_ERROR");
    assert!(response.payload["message"]
        .as_str()
        .unwrap()
        .contains("gone"));
    assert!(sdk_sessions.lock().await.is_empty());
}

fn workspace_profile_init(feature_id: i64) -> SessionInitPayload {
    SessionInitPayload {
        provider: Some("claude_code".into()),
        model: Some("sonnet".into()),
        thinking_effort: None,
        permission_mode: None,
        system_prompt: None,
        cwd: Some("/tmp/test".into()),
        feature_id: Some(feature_id),
    }
}

#[tokio::test]
async fn claude_reconnect_preserves_changed_controls_over_stale_runtime_overrides() {
    assert_claude_controls_survive_stale_overrides(Some("low")).await;
}

#[tokio::test]
async fn claude_reconnect_preserves_cleared_effort_over_stale_runtime_overrides() {
    assert_claude_controls_survive_stale_overrides(None).await;
}

async fn assert_claude_controls_survive_stale_overrides(stored_effort: Option<&str>) {
    let (tx, mut rx) = mpsc::unbounded_channel();
    let sdk_sessions: SdkSessions = Arc::new(Mutex::new(HashMap::new()));
    let app_state = make_test_app_state().await;
    sqlx::query(
        "INSERT INTO agent_sessions
         (feature_id, agent_type, status, runtime_provider, runtime_session_id,
          model, profile, thinking_effort, runtime_overrides, permission_mode)
         VALUES (1, 'session', 'paused', 'claude_code',
          '11111111-1111-4111-8111-111111111111', 'opus', 'default', ?, ?, 'plan')",
    )
    .bind(stored_effort)
    .bind(r#"{"model":"haiku","thinking_effort":"high","fast_mode":null}"#)
    .execute(&app_state.write_pool)
    .await
    .unwrap();

    let response = init_session_and_get_response(
        &tx,
        &mut rx,
        &sdk_sessions,
        &app_state,
        SessionInitPayload {
            provider: None,
            model: None,
            thinking_effort: None,
            permission_mode: None,
            system_prompt: None,
            cwd: Some("/tmp/test".into()),
            feature_id: Some(1),
        },
    )
    .await;
    assert_eq!(response.model.as_deref(), Some("opus"));
    assert_eq!(response.thinking_effort.as_deref(), stored_effort);
    assert_eq!(response.profile.as_deref(), Some("default"));
    assert_eq!(response.permission_mode.as_deref(), Some("plan"));

    let session_id = response.session_id.parse::<i64>().unwrap();
    let sessions = sdk_sessions.lock().await;
    let handle = sessions.get(&session_id).unwrap();
    assert_eq!(handle.desired_model.as_deref(), Some("opus"));
    assert_eq!(handle.desired_thinking_effort.as_deref(), stored_effort);
    let QueryState::Pending(options) = &handle.state else {
        panic!("expected pending session after reconnect");
    };
    assert_eq!(options.model.as_deref(), Some("opus"));
    assert_eq!(options.thinking_effort.as_deref(), stored_effort);
    assert_eq!(options.profile.as_deref(), Some("default"));
    assert_eq!(options.permission_mode, Some(RuntimePermissionMode::Plan));
}

#[tokio::test]
async fn test_init_persists_resolved_pair_before_reconnect() {
    let (tx, mut rx) = mpsc::unbounded_channel();
    let sdk_sessions: SdkSessions = Arc::new(Mutex::new(HashMap::new()));
    let app_state = make_test_app_state().await;
    sqlx::query(
        "INSERT INTO agent_sessions (feature_id, agent_type, status, model) VALUES (1, 'session', 'paused', 'stale-provider-model')",
    )
    .execute(&app_state.write_pool)
    .await
    .unwrap();

    let session_id = init_session(&tx, &mut rx, &sdk_sessions, &app_state, 1).await;
    let db_id: i64 = session_id.parse().unwrap();
    let selection = {
        let sessions = sdk_sessions.lock().await;
        let handle = sessions.get(&db_id).unwrap();
        (
            handle.runtime_provider.clone(),
            handle.desired_model.clone(),
        )
    };
    assert!(selection.1.is_some());
    assert_ne!(selection.1.as_deref(), Some("stale-provider-model"));
    let stored: (String, Option<String>) =
        sqlx::query_as("SELECT runtime_provider, model FROM agent_sessions WHERE id = ?")
            .bind(db_id)
            .fetch_one(&app_state.read_pool)
            .await
            .unwrap();
    assert_eq!(stored, selection);

    // A fresh connection must restore exactly the pair acknowledged at init,
    // even though no prompt has run to persist an SDK model event yet.
    let (reconnect_tx, mut reconnect_rx) = mpsc::unbounded_channel();
    let reconnected: SdkSessions = Arc::new(Mutex::new(HashMap::new()));
    let restored_id = init_session(
        &reconnect_tx,
        &mut reconnect_rx,
        &reconnected,
        &app_state,
        1,
    )
    .await;
    assert_eq!(restored_id, session_id);
    let canonical = app_state.session_runtimes.get(db_id).await.unwrap();
    assert!(Arc::ptr_eq(&canonical, &sdk_sessions));
    assert!(reconnected.lock().await.is_empty());
    let sessions = canonical.lock().await;
    let handle = sessions.get(&db_id).unwrap();
    assert_eq!(handle.runtime_provider, selection.0);
    assert_eq!(handle.desired_model, selection.1);
}

#[tokio::test]
async fn test_init_selection_write_failure_does_not_initialize_live_session() {
    let (tx, mut rx) = mpsc::unbounded_channel();
    let sdk_sessions: SdkSessions = Arc::new(Mutex::new(HashMap::new()));
    let app_state = make_test_app_state().await;
    sqlx::query(
        "CREATE TRIGGER reject_runtime_selection BEFORE UPDATE OF runtime_provider ON agent_sessions BEGIN SELECT RAISE(FAIL, 'selection write rejected'); END",
    )
    .execute(&app_state.write_pool)
    .await
    .unwrap();
    let envelope = make_envelope(
        "session",
        "init",
        serde_json::json!({
            "cwd": "/tmp/test",
            "feature_id": 1,
            "provider": "claude_code",
            "model": "sonnet",
        }),
    );
    dispatch_envelope(envelope, &tx, &sdk_sessions, &app_state).await;

    let Message::Text(text) = rx.recv().await.unwrap() else {
        panic!("expected error envelope");
    };
    let response: WsEnvelope = serde_json::from_str(&text).unwrap();
    assert_eq!(response.action, "error");
    assert_eq!(response.payload["code"], "DB_ERROR");
    assert!(sdk_sessions.lock().await.is_empty());
    let provider: Option<String> =
        sqlx::query_scalar("SELECT runtime_provider FROM agent_sessions WHERE feature_id = 1")
            .fetch_one(&app_state.read_pool)
            .await
            .unwrap();
    assert!(provider.is_none());
}

#[tokio::test]
async fn test_init_creates_session_with_no_resume_for_new_feature() {
    let (tx, mut rx) = mpsc::unbounded_channel();
    let sdk_sessions: SdkSessions = Arc::new(Mutex::new(HashMap::new()));
    let app_state = make_test_app_state().await;

    let session_id = init_session(&tx, &mut rx, &sdk_sessions, &app_state, 1).await;

    // Session should exist in memory
    let sessions = sdk_sessions.lock().await;
    let db_id: i64 = session_id.parse().unwrap();
    let handle = sessions.get(&db_id).unwrap();

    // Brand new feature → no resume_session_id
    assert!(handle.resume_session_id.is_none());
}

#[tokio::test]
async fn test_init_captures_resume_session_id_from_db() {
    let (tx, mut rx) = mpsc::unbounded_channel();
    let sdk_sessions: SdkSessions = Arc::new(Mutex::new(HashMap::new()));
    let app_state = make_test_app_state().await;
    let resume_sid = "11111111-1111-4111-8111-111111111111";

    // Pre-create a session row with a runtime_session_id (simulating previous app run)
    sqlx::query(
        "INSERT INTO agent_sessions (feature_id, agent_type, status, runtime_provider, runtime_session_id) VALUES (1, 'session', 'paused', 'claude_code', ?)"
    )
    .bind(resume_sid)
    .execute(&app_state.write_pool)
    .await
    .unwrap();

    let session_id = init_session(&tx, &mut rx, &sdk_sessions, &app_state, 1).await;

    let sessions = sdk_sessions.lock().await;
    let db_id: i64 = session_id.parse().unwrap();
    let handle = sessions.get(&db_id).unwrap();

    // Should have captured the existing runtime_session_id for resume
    assert_eq!(handle.resume_session_id, Some(resume_sid.to_string()));
}

#[tokio::test]
async fn test_init_no_resume_when_runtime_session_id_is_null() {
    let (tx, mut rx) = mpsc::unbounded_channel();
    let sdk_sessions: SdkSessions = Arc::new(Mutex::new(HashMap::new()));
    let app_state = make_test_app_state().await;

    // Pre-create a session row WITHOUT runtime_session_id (e.g., after clear)
    sqlx::query(
        "INSERT INTO agent_sessions (feature_id, agent_type, status) VALUES (1, 'session', 'paused')"
    )
    .execute(&app_state.write_pool)
    .await
    .unwrap();

    let session_id = init_session(&tx, &mut rx, &sdk_sessions, &app_state, 1).await;

    let sessions = sdk_sessions.lock().await;
    let db_id: i64 = session_id.parse().unwrap();
    let handle = sessions.get(&db_id).unwrap();

    assert!(handle.resume_session_id.is_none());
}

#[tokio::test]
async fn test_init_missing_feature_id_returns_error() {
    let (tx, mut rx) = mpsc::unbounded_channel();
    let sdk_sessions: SdkSessions = Arc::new(Mutex::new(HashMap::new()));
    let app_state = make_test_app_state().await;

    let envelope = make_envelope("session", "init", serde_json::json!({ "cwd": "/tmp/test" }));
    dispatch_envelope(envelope, &tx, &sdk_sessions, &app_state).await;

    let msg = rx.recv().await.unwrap();
    if let Message::Text(text) = msg {
        let env: WsEnvelope = serde_json::from_str(&text).unwrap();
        assert_eq!(env.action, "error");
        let payload: SessionErrorPayload = serde_json::from_value(env.payload).unwrap();
        assert_eq!(payload.code, "MISSING_FEATURE_ID");
    } else {
        panic!("expected text message");
    }
}

#[tokio::test]
async fn test_init_missing_cwd_returns_error() {
    let (tx, mut rx) = mpsc::unbounded_channel();
    let sdk_sessions: SdkSessions = Arc::new(Mutex::new(HashMap::new()));
    let app_state = make_test_app_state().await;

    let envelope = make_envelope("session", "init", serde_json::json!({ "feature_id": 1 }));
    dispatch_envelope(envelope, &tx, &sdk_sessions, &app_state).await;

    let msg = rx.recv().await.unwrap();
    if let Message::Text(text) = msg {
        let env: WsEnvelope = serde_json::from_str(&text).unwrap();
        assert_eq!(env.action, "error");
        let payload: SessionErrorPayload = serde_json::from_value(env.payload).unwrap();
        assert_eq!(payload.code, "MISSING_CWD");
    } else {
        panic!("expected text message");
    }
}

#[tokio::test]
async fn test_init_missing_feature_returns_error() {
    let (tx, mut rx) = mpsc::unbounded_channel();
    let sdk_sessions: SdkSessions = Arc::new(Mutex::new(HashMap::new()));
    let app_state = make_test_app_state().await;

    let envelope = make_envelope(
        "session",
        "init",
        serde_json::json!({ "feature_id": 999, "cwd": "/tmp/test" }),
    );
    dispatch_envelope(envelope, &tx, &sdk_sessions, &app_state).await;

    let msg = rx.recv().await.unwrap();
    if let Message::Text(text) = msg {
        let env: WsEnvelope = serde_json::from_str(&text).unwrap();
        assert_eq!(env.action, "error");
        let payload: SessionErrorPayload = serde_json::from_value(env.payload).unwrap();
        assert_eq!(payload.code, "FEATURE_NOT_FOUND");
    } else {
        panic!("expected text message");
    }

    let session_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM agent_sessions")
        .fetch_one(&app_state.read_pool)
        .await
        .unwrap();
    assert_eq!(session_count, 0);
}

#[tokio::test]
async fn test_init_reuses_existing_session_row() {
    let (tx, mut rx) = mpsc::unbounded_channel();
    let sdk_sessions: SdkSessions = Arc::new(Mutex::new(HashMap::new()));
    let app_state = make_test_app_state().await;

    // First init creates the row
    let session_id_1 = init_session(&tx, &mut rx, &sdk_sessions, &app_state, 1).await;
    // Second init for same feature reuses the row
    let session_id_2 = init_session(&tx, &mut rx, &sdk_sessions, &app_state, 1).await;

    assert_eq!(session_id_1, session_id_2);
}

#[tokio::test]
async fn claude_init_allows_bypass_capability_without_activating_bypass_mode() {
    let (tx, mut rx) = mpsc::unbounded_channel();
    let sdk_sessions: SdkSessions = Arc::new(Mutex::new(HashMap::new()));
    let app_state = make_test_app_state().await;

    // Workspace settings live in the JSON store now (not the SQLite `settings`
    // table), so seed via the repository that production reads through.
    cadencr_projects::workspace::repository::set_setting(
        &app_state.write_pool,
        "claude_bypass_permissions_enabled",
        "true",
    )
    .await
    .unwrap();

    let session_id = init_session_with_payload(
        &tx,
        &mut rx,
        &sdk_sessions,
        &app_state,
        SessionInitPayload {
            provider: Some("claude_code".to_string()),
            model: None,
            thinking_effort: None,
            permission_mode: Some("plan".to_string()),
            system_prompt: None,
            cwd: Some("/tmp/test".to_string()),
            feature_id: Some(1),
        },
    )
    .await;

    let sessions = sdk_sessions.lock().await;
    let handle = sessions.get(&session_id.parse::<i64>().unwrap()).unwrap();
    let QueryState::Pending(options) = &handle.state else {
        panic!("expected pending session before first prompt");
    };
    assert!(options.allow_bypass_permissions);
    assert_eq!(
        options.permission_mode,
        Some(RuntimePermissionMode::Plan),
        "allowing Bypass capability must not activate bypassPermissions"
    );
}

#[tokio::test]
async fn claude_init_activates_bypass_when_capability_enabled() {
    // Regression: `session.init` with `permission_mode: "bypassPermissions"`
    // used to be hard-rejected (`BYPASS_NOT_ACKED`) against the orphaned
    // `bypass_acknowledged` setting that no UI ever wrote, bricking the
    // session on every reconnect. With the capability enabled it must now
    // initialize cleanly and keep the bypass mode active.
    let (tx, mut rx) = mpsc::unbounded_channel();
    let sdk_sessions: SdkSessions = Arc::new(Mutex::new(HashMap::new()));
    let app_state = make_test_app_state().await;

    // Workspace settings live in the JSON store now (not the SQLite `settings`
    // table), so seed via the repository that production reads through.
    cadencr_projects::workspace::repository::set_setting(
        &app_state.write_pool,
        "claude_bypass_permissions_enabled",
        "true",
    )
    .await
    .unwrap();

    let session_id = init_session_with_payload(
        &tx,
        &mut rx,
        &sdk_sessions,
        &app_state,
        SessionInitPayload {
            provider: Some("claude_code".to_string()),
            model: None,
            thinking_effort: None,
            permission_mode: Some("bypassPermissions".to_string()),
            system_prompt: None,
            cwd: Some("/tmp/test".to_string()),
            feature_id: Some(1),
        },
    )
    .await;

    let sessions = sdk_sessions.lock().await;
    let handle = sessions.get(&session_id.parse::<i64>().unwrap()).unwrap();
    let QueryState::Pending(options) = &handle.state else {
        panic!("expected pending session before first prompt");
    };
    assert!(options.allow_bypass_permissions);
    assert_eq!(
        options.permission_mode,
        Some(RuntimePermissionMode::BypassPermissions),
        "bypass must stay active when the capability is enabled"
    );
}

#[tokio::test]
async fn claude_init_downgrades_bypass_without_capability() {
    // Defense in depth: if a session asks for bypass while the capability is
    // off (a stale mode replayed on reconnect, or a prompt-injected client),
    // init must still succeed by downgrading to the provider default rather
    // than spawning the CLI into a mode it would refuse to start.
    let (tx, mut rx) = mpsc::unbounded_channel();
    let sdk_sessions: SdkSessions = Arc::new(Mutex::new(HashMap::new()));
    let app_state = make_test_app_state().await;

    let response = init_session_and_get_response(
        &tx,
        &mut rx,
        &sdk_sessions,
        &app_state,
        SessionInitPayload {
            provider: Some("claude_code".to_string()),
            model: None,
            thinking_effort: None,
            permission_mode: Some("bypassPermissions".to_string()),
            system_prompt: None,
            cwd: Some("/tmp/test".to_string()),
            feature_id: Some(1),
        },
    )
    .await;
    assert_eq!(
        response.permission_mode.as_deref(),
        Some("auto"),
        "initialized payload must report the downgraded mode"
    );
    let session_id = response.session_id;

    let sessions = sdk_sessions.lock().await;
    let handle = sessions.get(&session_id.parse::<i64>().unwrap()).unwrap();
    let QueryState::Pending(options) = &handle.state else {
        panic!("expected pending session before first prompt");
    };
    assert!(!options.allow_bypass_permissions);
    assert_eq!(
        options.permission_mode,
        Some(RuntimePermissionMode::Auto),
        "bypass without the capability must downgrade to the Claude default"
    );
    let stored: Option<String> =
        sqlx::query_scalar("SELECT permission_mode FROM agent_sessions WHERE id = ?")
            .bind(session_id.parse::<i64>().unwrap())
            .fetch_one(&app_state.read_pool)
            .await
            .unwrap();
    assert_eq!(stored.as_deref(), Some("auto"));
}

#[tokio::test]
async fn test_different_features_get_different_sessions() {
    let (tx, mut rx) = mpsc::unbounded_channel();
    let sdk_sessions: SdkSessions = Arc::new(Mutex::new(HashMap::new()));
    let app_state = make_test_app_state().await;

    let session_id_1 = init_session(&tx, &mut rx, &sdk_sessions, &app_state, 1).await;
    let session_id_2 = init_session(&tx, &mut rx, &sdk_sessions, &app_state, 2).await;

    assert_ne!(session_id_1, session_id_2);
}

#[tokio::test]
async fn test_init_resume_sends_runtime_session_id_message() {
    let (tx, mut rx) = mpsc::unbounded_channel();
    let sdk_sessions: SdkSessions = Arc::new(Mutex::new(HashMap::new()));
    let app_state = make_test_app_state().await;
    let resume_sid = "22222222-2222-4222-8222-222222222222";

    // Pre-create a session row with a runtime_session_id (simulating previous run)
    sqlx::query(
        "INSERT INTO agent_sessions (feature_id, agent_type, status, runtime_session_id) VALUES (1, 'session', 'paused', ?)"
    )
    .bind(resume_sid)
    .execute(&app_state.write_pool)
    .await
    .unwrap();

    let envelope = make_envelope(
        "session",
        "init",
        serde_json::json!({
            "cwd": "/tmp/test",
            "feature_id": 1,
        }),
    );
    dispatch_envelope(envelope, &tx, &sdk_sessions, &app_state).await;

    // First message should be "initialized"
    let msg1 = rx.recv().await.unwrap();
    if let Message::Text(text) = msg1 {
        let env: WsEnvelope = serde_json::from_str(&text).unwrap();
        assert_eq!(env.action, "initialized");
    } else {
        panic!("expected text message for initialized");
    }

    // Second message should be "runtime_session_id"
    let msg2 = tokio::time::timeout(std::time::Duration::from_millis(500), rx.recv())
        .await
        .expect("timed out waiting for runtime_session_id message")
        .unwrap();
    if let Message::Text(text) = msg2 {
        let env: WsEnvelope = serde_json::from_str(&text).unwrap();
        assert_eq!(env.domain, "session");
        assert_eq!(env.action, "runtime_session_id");
        let sid = env
            .payload
            .get("runtime_session_id")
            .unwrap()
            .as_str()
            .unwrap();
        assert_eq!(sid, resume_sid);
        assert_eq!(env.payload["config_ready"], false);
    } else {
        panic!("expected text message for runtime_session_id");
    }
}

#[tokio::test]
async fn test_init_no_resume_does_not_send_runtime_session_id_message() {
    let (tx, mut rx) = mpsc::unbounded_channel();
    let sdk_sessions: SdkSessions = Arc::new(Mutex::new(HashMap::new()));
    let app_state = make_test_app_state().await;

    // No pre-existing session — brand new feature
    let envelope = make_envelope(
        "session",
        "init",
        serde_json::json!({
            "cwd": "/tmp/test",
            "feature_id": 1,
        }),
    );
    dispatch_envelope(envelope, &tx, &sdk_sessions, &app_state).await;

    // First message should be "initialized"
    let msg1 = rx.recv().await.unwrap();
    if let Message::Text(text) = msg1 {
        let env: WsEnvelope = serde_json::from_str(&text).unwrap();
        assert_eq!(env.action, "initialized");
    } else {
        panic!("expected text message for initialized");
    }

    // No further messages should be in the channel
    assert!(
        rx.try_recv().is_err(),
        "expected no runtime_session_id message for new session"
    );
}

#[tokio::test]
async fn reconnect_replays_current_transcript_warning_and_proven_recovery() {
    let state = make_test_app_state().await;
    let (owner, mut owner_rx) = mpsc::unbounded_channel();
    let owner_sessions: SdkSessions = Arc::new(Mutex::new(HashMap::new()));
    let session_id = init_session(&owner, &mut owner_rx, &owner_sessions, &state, 1).await;
    assert!(
        owner_rx.try_recv().is_err(),
        "healthy initialization stays quiet"
    );
    let db_session_id = session_id.parse().unwrap();

    for status in [
        PersistenceStatusState::Degraded,
        PersistenceStatusState::Recovered,
    ] {
        state
            .persistence_health
            .publish()
            .session_id(db_session_id)
            .feature_id(1)
            .reader_id(42)
            .payload(SessionPersistenceStatusPayload {
                status,
                message: "Transcript durability changed".into(),
            })
            .read_pool(&state.read_pool)
            .senders(&state.ws_feature_senders)
            .sender(&owner)
            .call()
            .await;
        assert_next_persistence_status(&mut owner_rx, status).await;

        // A fresh connection has no reader-local state. Initialization must
        // replay the process-shared latest transition after initialized.
        let (viewer, mut viewer_rx) = mpsc::unbounded_channel();
        let viewer_sessions: SdkSessions = Arc::new(Mutex::new(HashMap::new()));
        let restored = init_session(&viewer, &mut viewer_rx, &viewer_sessions, &state, 1).await;
        assert_eq!(restored, session_id);
        assert_next_persistence_status(&mut viewer_rx, status).await;
    }
}

#[tokio::test]
async fn init_does_not_overwrite_concurrent_active_or_spawning_runtime_with_pending() {
    let state = make_test_app_state().await;
    let (tx, mut rx) = mpsc::unbounded_channel();
    let sessions: SdkSessions = Arc::new(Mutex::new(HashMap::new()));
    let session_id = init_session(&tx, &mut rx, &sessions, &state, 1).await;
    let db_session_id: i64 = session_id.parse().unwrap();

    // Simulate a runtime becoming Active on the canonical session cell.
    let canonical = state.session_runtimes.get(db_session_id).await.unwrap();
    {
        let mut guard = canonical.lock().await;
        let mut active = make_active_handle(1, Some("live-sid".to_string()));
        active.desired_model = Some("opus".to_string());
        guard.insert(db_session_id, active);
    }

    // A second connection sending `session.init` must receive the authoritative
    // live state and leave `QueryState::Active` untouched.
    let (viewer_tx, mut viewer_rx) = mpsc::unbounded_channel();
    let viewer_sessions: SdkSessions = Arc::new(Mutex::new(HashMap::new()));
    let payload = init_session_and_get_response(
        &viewer_tx,
        &mut viewer_rx,
        &viewer_sessions,
        &state,
        SessionInitPayload {
            provider: Some("claude_code".to_string()),
            model: Some("haiku".to_string()),
            thinking_effort: None,
            permission_mode: None,
            system_prompt: None,
            cwd: Some("/tmp/test".to_string()),
            feature_id: Some(1),
        },
    )
    .await;
    assert_eq!(payload.model.as_deref(), Some("opus"));
    assert!(payload.config_ready);
    assert!(matches!(
        canonical.lock().await[&db_session_id].state,
        QueryState::Active { .. }
    ));
}
