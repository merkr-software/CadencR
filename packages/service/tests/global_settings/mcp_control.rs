use crate::support;

use axum::http::StatusCode;
use cadencr_service::app_state::AppState;
use cadencr_service::domain::mcp::control::control_router;
use cadencr_service::domain::settings_store::global_write_content;
use tower::ServiceExt;

use support::mcp_control::{
    latest_codex_permission_mode, project_cross_project_send_message_request,
    seed_cross_project_send_target, seed_recent_send_audits, seed_send_target_session,
    seed_spawn_chain, seeded_control_pool, send_message_request, send_message_request_with_link,
    spawn_request, spawn_request_from_body, spawn_request_with_link, temp_project_path,
    workspace_cross_project_send_message_request,
};

use crate::isolated_settings;

#[path = "../common/mod.rs"]
mod common;

// The request must pass worktree validation, then fail during dispatch so
// the tests can inspect the persisted session, receipt and audit record.
async fn project_without_requested_base(pool: &sqlx::SqlitePool) -> tempfile::TempDir {
    let dir = temp_project_path(pool).await;
    common::worktree::init_git_repo(dir.path());
    common::git_in(dir.path(), &["branch", "-m", "fixture-base"]);
    dir
}

#[tokio::test]
async fn project_spawn_session_rejects_worktree_in_plain_folder_before_creation() {
    let _settings = isolated_settings().await;
    let pool = seeded_control_pool().await;
    let _project = temp_project_path(&pool).await;
    let app = control_router().with_state(AppState::with_pool(pool.clone()).mcp_control_context());

    let response = app.oneshot(spawn_request()).await.unwrap();
    assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);
    let bytes = axum::body::to_bytes(response.into_body(), usize::MAX)
        .await
        .unwrap();
    let body: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(body["code"], "GIT_NOT_A_REPOSITORY");
    let counts: (i64, i64, i64) = sqlx::query_as(
        "SELECT (SELECT COUNT(*) FROM features), (SELECT COUNT(*) FROM agent_sessions),
                (SELECT COUNT(*) FROM agent_messages)",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(counts, (1, 1, 0));
}

#[tokio::test]
async fn project_spawn_session_creates_feature_session_provenance_and_link() {
    let _settings = isolated_settings().await;
    let pool = seeded_control_pool().await;
    let _repo = project_without_requested_base(&pool).await;

    let app = control_router().with_state(AppState::with_pool(pool.clone()).mcp_control_context());
    let response = app.oneshot(spawn_request()).await.unwrap();

    assert_eq!(response.status(), StatusCode::OK);
    let bytes = axum::body::to_bytes(response.into_body(), usize::MAX)
        .await
        .unwrap();
    let response_body: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let feature_id = response_body["featureId"].as_i64().unwrap();
    let session_id = response_body["sessionId"].as_i64().unwrap();
    let message_id = response_body["messageId"].as_i64().unwrap();
    assert!(!response_body["dispatchError"].as_str().unwrap().is_empty());
    let receipt: String =
        sqlx::query_scalar("SELECT delivery_state FROM agent_messages WHERE id = ?")
            .bind(message_id)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(receipt, "delivery_failed");

    let feature: (i64, String) =
        sqlx::query_as("SELECT project_id, title FROM features WHERE id = ?")
            .bind(feature_id)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(feature, (7, "Investigate flaky login test".into()));
    let session: (i64, String, String, String, String) = sqlx::query_as(
        "SELECT feature_id, status, runtime_provider, model, codex_permission_mode FROM agent_sessions WHERE id = ?",
    )
    .bind(session_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(session.0, feature_id);
    assert_eq!(session.1, "paused");
    assert_eq!(session.2, "claude_code");
    assert_ne!(session.3, "Opus");
    assert!(session.3.to_ascii_lowercase().contains("opus"));
    assert_eq!(session.4, "default");
    let worktree_base: String = sqlx::query_scalar(
        "SELECT value FROM feature_settings WHERE feature_id = ? AND key = 'worktree_base_branch'",
    )
    .bind(feature_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(worktree_base, "main");
    let origin: (String, i64, i64, i64, String) = sqlx::query_as(
        "SELECT origin_kind, source_session_id, source_feature_id, source_project_id, note FROM agent_message_origins WHERE message_id = ?",
    )
    .bind(message_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        origin,
        (
            "session_generated".into(),
            777,
            42,
            7,
            "delegated by project MCP".into()
        )
    );
    let link: (i64, i64, String) = sqlx::query_as(
        "SELECT source_session_id, target_session_id, link_type FROM agent_session_links WHERE target_session_id = ?",
    )
    .bind(session_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(link, (777, session_id, "spawned".into()));

    let audit: (String, i64, i64, i64, i64, String) = sqlx::query_as(
        "SELECT tool_name, source_session_id, source_feature_id, source_project_id, target_session_id, status
         FROM mcp_tool_audit_log
         WHERE tool_name = 'project_spawn_session'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        audit,
        (
            "project_spawn_session".into(),
            777,
            42,
            7,
            session_id,
            "error".into()
        )
    );
}

// Regression for issue #210: agents in managed worktrees cannot reliably
// derive their own project from the filesystem, so omitting the target must
// spawn into the caller's project instead of erroring.
#[tokio::test]
async fn project_spawn_session_defaults_to_caller_project_without_target() {
    let _settings = isolated_settings().await;
    let pool = seeded_control_pool().await;

    let app = control_router().with_state(AppState::with_pool(pool.clone()).mcp_control_context());
    let body = serde_json::json!({
        "source_feature_id": 42,
        "source_session_id": 777,
        "title": "Follow-up in caller project",
        "branch": { "mode": "skip" }
    });
    let response = app.oneshot(spawn_request_from_body(body)).await.unwrap();

    assert_eq!(response.status(), StatusCode::OK);
    let bytes = axum::body::to_bytes(response.into_body(), usize::MAX)
        .await
        .unwrap();
    let response_body: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(response_body["project"]["id"].as_i64(), Some(7));
    assert_eq!(
        response_body["crossProject"],
        serde_json::Value::Bool(false)
    );
    let feature_project: i64 = sqlx::query_scalar("SELECT project_id FROM features WHERE id = ?")
        .bind(response_body["featureId"].as_i64().unwrap())
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(feature_project, 7);
}

#[tokio::test]
async fn project_spawn_session_can_skip_session_link() {
    let _settings = isolated_settings().await;
    let pool = seeded_control_pool().await;
    let _repo = project_without_requested_base(&pool).await;
    let app = control_router().with_state(AppState::with_pool(pool.clone()).mcp_control_context());

    let response = app.oneshot(spawn_request_with_link(false)).await.unwrap();

    assert_eq!(response.status(), StatusCode::OK);
    let link_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM agent_session_links")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(link_count, 0);
}

#[tokio::test]
async fn project_spawn_session_persists_explicit_thinking_level() {
    let _settings = isolated_settings().await;
    let pool = seeded_control_pool().await;
    let app = control_router().with_state(AppState::with_pool(pool.clone()).mcp_control_context());

    let response = app
        .oneshot(spawn_request_from_body(serde_json::json!({
            "source_feature_id": 42,
            "source_session_id": 777,
            "target_project_id": 7,
            "title": "Explicit thinking child",
            "branch": { "mode": "none" },
            "provider": "claude_code",
            "model": "opus",
            "thinking_level": "low"
        })))
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::OK);
    let thinking_level: String = sqlx::query_scalar(
        "SELECT thinking_effort FROM agent_sessions WHERE id != 777 ORDER BY id DESC LIMIT 1",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(thinking_level, "low");
}

#[tokio::test]
async fn project_spawn_session_pins_selected_claude_profile() {
    let _settings = isolated_settings().await;
    let pool = seeded_control_pool().await;
    cadencr_service::domain::agents::claude_code::profiles::upsert_profile(
        "bedrock",
        &std::collections::HashMap::new(),
    )
    .await
    .unwrap();
    cadencr_service::domain::agents::claude_code::profiles::set_active_profile("bedrock")
        .await
        .unwrap();
    let app = control_router().with_state(AppState::with_pool(pool.clone()).mcp_control_context());

    let response = app
        .oneshot(spawn_request_from_body(serde_json::json!({
            "source_feature_id": 42,
            "source_session_id": 777,
            "target_project_id": 7,
            "title": "Profile-aware child",
            "branch": { "mode": "skip" },
            "provider": "claude_code",
            "model": "opus"
        })))
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::OK);
    let stored_profile: Option<String> = sqlx::query_scalar(
        "SELECT profile FROM agent_sessions WHERE id != 777 ORDER BY id DESC LIMIT 1",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(stored_profile.as_deref(), Some("bedrock"));
}

#[tokio::test]
async fn profile_routes_preserve_settings_errors_and_recover_after_repair() {
    use cadencr_service::api::build_router;
    use cadencr_service::domain::settings_store;

    let _settings = isolated_settings().await;
    let pool = seeded_control_pool().await;
    let state = AppState::with_pool(pool);
    let host = format!("127.0.0.1:{}", state.port);
    let app = build_router(state);
    let path = settings_store::paths::global_file(&settings_store::global_dir());
    let routes = [
        "/api/claude-code/profiles",
        "/api/codex/profiles",
        "/api/agent-profiles?provider=claude_code",
        "/api/agent-profiles?provider=codex_cli",
    ];
    let request = |route: &str| {
        axum::http::Request::get(route)
            .header("Host", &host)
            .header("X-Cadencr-Token", "test-token")
            .extension(axum::extract::ConnectInfo(std::net::SocketAddr::from((
                [127, 0, 0, 1],
                50_000,
            ))))
            .body(axum::body::Body::empty())
            .unwrap()
    };

    std::fs::create_dir(&path).unwrap();
    for (status, code) in [
        (StatusCode::UNPROCESSABLE_ENTITY, "SETTINGS_READ_FAILED"),
        (StatusCode::BAD_REQUEST, "SETTINGS_INVALID"),
    ] {
        for route in routes {
            let response = app.clone().oneshot(request(route)).await.unwrap();
            let actual = response.status();
            let bytes = axum::body::to_bytes(response.into_body(), usize::MAX)
                .await
                .unwrap();
            assert_eq!(
                actual,
                status,
                "{route}: {}",
                String::from_utf8_lossy(&bytes)
            );
            let body: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
            assert_eq!(body["code"], code, "{route}");
        }
        if status == StatusCode::UNPROCESSABLE_ENTITY {
            std::fs::remove_dir(&path).unwrap();
            std::fs::write(&path, "{ broken").unwrap();
        }
    }

    global_write_content("{}").await.unwrap();
    for route in routes {
        assert_eq!(
            app.clone().oneshot(request(route)).await.unwrap().status(),
            StatusCode::OK,
            "{route}"
        );
    }

    global_write_content(
        r#"{"claude_code_active_profile":"missing-claude","codex_active_profile":"missing-codex"}"#,
    )
    .await
    .unwrap();
    for (route, profile) in routes.into_iter().zip([
        "missing-claude",
        "missing-codex",
        "missing-claude",
        "missing-codex",
    ]) {
        let response = app.clone().oneshot(request(route)).await.unwrap();
        assert_eq!(response.status(), StatusCode::BAD_REQUEST, "{route}");
        let bytes = axum::body::to_bytes(response.into_body(), usize::MAX)
            .await
            .unwrap();
        let body: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(body["code"], "SETTINGS_INVALID");
        let message = body["error"].as_str().unwrap();
        assert!(
            message.contains(profile) && message.contains("Edit JSON"),
            "{body}"
        );
    }

    let config = settings_store::global_dir().join("config.toml");
    std::fs::write(&config, "model = [").unwrap();
    let repaired = serde_json::json!({
        "profiles": {"missing-claude": {}},
        "claude_code_active_profile": "missing-claude",
        "codex_profiles": {
            "missing-codex": {"id":"missing-codex", "name":"QA profile", "config_path":config}
        },
        "codex_active_profile": "missing-codex"
    });
    global_write_content(&repaired.to_string()).await.unwrap();
    let response = app.clone().oneshot(request(routes[0])).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(response.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(body["active"], "missing-claude");

    // Existing metadata keeps the profile editable when its TOML needs repair.
    let codex_list = |app: axum::Router| async move {
        let response = app.oneshot(request(routes[1])).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        serde_json::from_slice::<serde_json::Value>(
            &axum::body::to_bytes(response.into_body(), usize::MAX)
                .await
                .unwrap(),
        )
        .unwrap()
    };
    let listed = codex_list(app.clone()).await;
    assert_eq!(listed["active_profile_id"], "missing-codex");
    assert_eq!(listed["profiles"][0]["is_active"], true);
    assert_eq!(listed["profiles"][0]["revision"], "invalid");
    assert!(cadencr_service::domain::agents::codex::profiles::resolve(None).is_err());
    std::fs::write(config, "model = 'qa-model'").unwrap();
    let listed = codex_list(app).await;
    assert_eq!(listed["active_profile_id"], "missing-codex");
    assert_eq!(listed["profiles"][0]["is_active"], true);
    assert_ne!(listed["profiles"][0]["revision"], "invalid");
}

#[tokio::test]
async fn project_spawn_session_inherits_configured_codex_permission_without_override() {
    let _settings = isolated_settings().await;
    let pool = seeded_control_pool().await;
    let _project_dir = temp_project_path(&pool).await;
    global_write_content(r#"{"codex_permission_mode":"autoReview"}"#)
        .await
        .unwrap();
    let app = control_router().with_state(AppState::with_pool(pool.clone()).mcp_control_context());

    let response = app
        .oneshot(spawn_request_from_body(serde_json::json!({
            "source_feature_id": 42,
            "source_session_id": 777,
            "target_project_id": 7,
            "title": "Codex child",
            "initial_message": "Please investigate.",
            "branch": { "mode": "none" },
            "provider": "codex_cli",
            "profile": "default",
            "permission_mode": "default",
            "source_note": "delegated by project MCP"
        })))
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(latest_codex_permission_mode(&pool).await, "autoReview");
}

#[tokio::test]
async fn project_spawn_session_explicit_codex_permission_override_respects_privilege_cap() {
    let _settings = isolated_settings().await;
    let pool = seeded_control_pool().await;
    let _project_dir = temp_project_path(&pool).await;
    global_write_content(r#"{"codex_permission_mode":"autoReview"}"#)
        .await
        .unwrap();
    let app = control_router().with_state(AppState::with_pool(pool.clone()).mcp_control_context());

    // A restricted caller cannot escalate a child to fullAccess.
    let escalated = app
        .clone()
        .oneshot(spawn_request_from_body(serde_json::json!({
            "source_feature_id": 42,
            "source_session_id": 777,
            "target_project_id": 7,
            "title": "Codex child escalated",
            "branch": { "mode": "none" },
            "provider": "codex_cli",
            "profile": "default",
            "permission_mode": "default",
            "codex_permission_mode": "fullAccess",
            "source_note": "delegated by project MCP"
        })))
        .await
        .unwrap();
    assert_eq!(escalated.status(), StatusCode::FORBIDDEN);

    // Non-escalating explicit override wins over the configured global default.
    let narrowed = app
        .clone()
        .oneshot(spawn_request_from_body(serde_json::json!({
            "source_feature_id": 42,
            "source_session_id": 777,
            "target_project_id": 7,
            "title": "Codex child narrowed",
            "branch": { "mode": "none" },
            "provider": "codex_cli",
            "profile": "default",
            "permission_mode": "default",
            "codex_permission_mode": "default",
            "source_note": "delegated by project MCP"
        })))
        .await
        .unwrap();
    assert_eq!(narrowed.status(), StatusCode::OK);
    assert_eq!(latest_codex_permission_mode(&pool).await, "default");

    // A caller that already holds fullAccess may explicitly spawn in fullAccess.
    sqlx::query(
        "UPDATE agent_sessions
         SET runtime_provider = 'codex_cli', codex_permission_mode = 'fullAccess'
         WHERE id = 777",
    )
    .execute(&pool)
    .await
    .unwrap();
    let permitted = app
        .oneshot(spawn_request_from_body(serde_json::json!({
            "source_feature_id": 42,
            "source_session_id": 777,
            "target_project_id": 7,
            "title": "Codex child full access",
            "branch": { "mode": "none" },
            "provider": "codex_cli",
            "profile": "default",
            "permission_mode": "default",
            "codex_permission_mode": "fullAccess",
            "source_note": "delegated by project MCP"
        })))
        .await
        .unwrap();
    assert_eq!(permitted.status(), StatusCode::OK);
    assert_eq!(latest_codex_permission_mode(&pool).await, "fullAccess");
}

#[tokio::test]
async fn project_spawn_session_ignores_legacy_write_policy_setting() {
    let _settings = isolated_settings().await;
    let pool = seeded_control_pool().await;
    let _repo = project_without_requested_base(&pool).await;
    global_write_content(r#"{"project_mcp_allow_spawn":"false"}"#)
        .await
        .unwrap();
    let app = control_router().with_state(AppState::with_pool(pool.clone()).mcp_control_context());

    let response = app.oneshot(spawn_request()).await.unwrap();

    assert_eq!(response.status(), StatusCode::OK);
    let spawned_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM features WHERE title = 'Investigate flaky login test'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(spawned_count, 1);
}

#[tokio::test]
async fn project_send_message_ignores_legacy_write_policy_setting() {
    let _settings = isolated_settings().await;
    let pool = seeded_control_pool().await;
    global_write_content(r#"{"project_mcp_allow_send_message":"false"}"#)
        .await
        .unwrap();
    seed_send_target_session(&pool, "running").await;
    let app = control_router().with_state(AppState::with_pool(pool.clone()).mcp_control_context());

    let response = app
        .oneshot(send_message_request("queue_if_busy"))
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::OK);
    let queued_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM agent_session_prompt_queue")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(queued_count, 1);
}

#[tokio::test]
async fn project_send_message_still_rejects_cross_project_targets() {
    let _settings = isolated_settings().await;
    let pool = seeded_control_pool().await;
    seed_cross_project_send_target(&pool, "running").await;
    let app = control_router().with_state(AppState::with_pool(pool.clone()).mcp_control_context());

    let response = app
        .oneshot(project_cross_project_send_message_request("next_turn"))
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    let queue_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM agent_session_prompt_queue WHERE session_id = 999",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(queue_count, 0);
}

#[tokio::test]
async fn workspace_send_message_queues_cross_project_follow_up_and_audits_workspace_tool() {
    let _settings = isolated_settings().await;
    let pool = seeded_control_pool().await;
    seed_cross_project_send_target(&pool, "running").await;
    let app = control_router().with_state(AppState::with_pool(pool.clone()).mcp_control_context());

    let response = app
        .oneshot(workspace_cross_project_send_message_request("next_turn"))
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::OK);
    let queue: (i64, i64, String) = sqlx::query_as(
        "SELECT source_session_id, session_id, content
         FROM agent_session_prompt_queue WHERE session_id = 999 AND origin_kind = 'session'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(queue, (777, 999, "Please validate delivery.".into()));
    let link: (i64, i64, String) = sqlx::query_as(
        "SELECT source_session_id, target_session_id, link_type
         FROM agent_session_links WHERE target_session_id = 999",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(link, (777, 999, "messaged".into()));
    let audit: (String, String, i64, i64, String) = sqlx::query_as(
        "SELECT server_name, tool_name, source_project_id, target_project_id, status
         FROM mcp_tool_audit_log WHERE tool_name = 'workspace_send_session_message'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        audit,
        (
            "cadencr-workspace".into(),
            "workspace_send_session_message".into(),
            7,
            8,
            "ok".into()
        )
    );
}

#[tokio::test]
async fn project_spawn_session_allows_spawning_beyond_legacy_descendant_cap() {
    let _settings = isolated_settings().await;
    let pool = seeded_control_pool().await;
    let _repo = project_without_requested_base(&pool).await;
    seed_spawn_chain(&pool, 777, 6).await;
    let app = control_router().with_state(AppState::with_pool(pool.clone()).mcp_control_context());

    let response = app.oneshot(spawn_request()).await.unwrap();

    assert_eq!(response.status(), StatusCode::OK);
    let spawned_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM features WHERE title = 'Investigate flaky login test'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(spawned_count, 1);
    let audit_status: String = sqlx::query_scalar(
        "SELECT status FROM mcp_tool_audit_log WHERE tool_name = 'project_spawn_session'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(audit_status, "error");
}

#[tokio::test]
async fn project_send_message_audits_invalid_delivery_without_persisting() {
    let _settings = isolated_settings().await;
    let pool = seeded_control_pool().await;
    seed_send_target_session(&pool, "paused").await;
    let app = control_router().with_state(AppState::with_pool(pool.clone()).mcp_control_context());

    let response = app.oneshot(send_message_request("teleport")).await.unwrap();

    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    let message_count: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM agent_messages WHERE session_id = 888")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(message_count, 0);
    let audit: (String, i64, i64, i64, i64, String, String) = sqlx::query_as(
        "SELECT tool_name, source_session_id, source_feature_id, source_project_id,
                target_session_id, status, error
         FROM mcp_tool_audit_log
         WHERE tool_name = 'project_send_session_message'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(audit.0, "project_send_session_message");
    assert_eq!(audit.1, 777);
    assert_eq!(audit.2, 42);
    assert_eq!(audit.3, 7);
    assert_eq!(audit.4, 888);
    assert_eq!(audit.5, "error");
    assert!(audit.6.contains("unsupported delivery mode"));
}

#[tokio::test]
async fn project_send_message_steers_targets_awaiting_user_resolution() {
    let _settings = isolated_settings().await;
    for target_status in ["awaiting_permission", "awaiting_question"] {
        let pool = seeded_control_pool().await;
        seed_send_target_session(&pool, target_status).await;
        let app =
            control_router().with_state(AppState::with_pool(pool.clone()).mcp_control_context());

        let response = app
            .oneshot(send_message_request("steer_current_turn"))
            .await
            .unwrap();

        assert_eq!(response.status(), StatusCode::INTERNAL_SERVER_ERROR);
        let message: (String, String) = sqlx::query_as(
            "SELECT content, delivery_state FROM agent_messages WHERE session_id = 888 ORDER BY id LIMIT 1",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(
            message,
            ("Please validate delivery.".into(), "delivery_failed".into())
        );
        let queue_count: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM agent_session_prompt_queue WHERE session_id = 888",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(queue_count, 0);
    }
}

#[tokio::test]
async fn project_send_message_can_explicitly_reject_active_targets() {
    let _settings = isolated_settings().await;
    for target_status in ["running", "awaiting_permission", "awaiting_question"] {
        let pool = seeded_control_pool().await;
        seed_send_target_session(&pool, target_status).await;
        let app =
            control_router().with_state(AppState::with_pool(pool.clone()).mcp_control_context());

        let response = app
            .oneshot(send_message_request("reject_if_active"))
            .await
            .unwrap();

        assert_eq!(response.status(), StatusCode::BAD_REQUEST);
        let message_count: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM agent_messages WHERE session_id = 888")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(message_count, 0);
    }
}

#[tokio::test]
async fn project_send_message_queue_if_busy_creates_messaged_link() {
    let _settings = isolated_settings().await;
    let pool = seeded_control_pool().await;
    seed_send_target_session(&pool, "running").await;
    let app = control_router().with_state(AppState::with_pool(pool.clone()).mcp_control_context());

    let response = app
        .oneshot(send_message_request("queue_if_busy"))
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::OK);
    let message_count: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM agent_messages WHERE session_id = 888")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(message_count, 0);
    let queued: (i64, i64, String, String) = sqlx::query_as(
        "SELECT session_id, source_session_id, content, status
         FROM agent_session_prompt_queue WHERE origin_kind = 'session'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        queued,
        (
            888,
            777,
            "Please validate delivery.".into(),
            "pending".into()
        )
    );
    let link: (i64, i64, String, String) = sqlx::query_as(
        "SELECT source_session_id, target_session_id, link_type, note
         FROM agent_session_links
         WHERE source_session_id = 777 AND target_session_id = 888",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        link,
        (
            777,
            888,
            "messaged".into(),
            "delegated by project MCP".into()
        )
    );
}

#[tokio::test]
async fn project_send_message_can_skip_session_link() {
    let _settings = isolated_settings().await;
    let pool = seeded_control_pool().await;
    seed_send_target_session(&pool, "running").await;
    let app = control_router().with_state(AppState::with_pool(pool.clone()).mcp_control_context());

    let response = app
        .oneshot(send_message_request_with_link("queue_if_busy", false))
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::OK);
    let link_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM agent_session_links")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(link_count, 0);
}

#[tokio::test]
async fn project_send_message_rejects_when_hourly_source_budget_is_exhausted() {
    let _settings = isolated_settings().await;
    let pool = seeded_control_pool().await;
    seed_send_target_session(&pool, "paused").await;
    seed_recent_send_audits(&pool, 20).await;
    let app = control_router().with_state(AppState::with_pool(pool.clone()).mcp_control_context());

    let response = app.oneshot(send_message_request("send_now")).await.unwrap();

    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    let message_count: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM agent_messages WHERE session_id = 888")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(message_count, 0);
}
