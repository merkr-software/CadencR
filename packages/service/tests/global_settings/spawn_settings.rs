use axum::{body::to_bytes, http::StatusCode, Router};
use cadencr_service::app_state::AppState;
use cadencr_service::domain::{mcp::control::control_router, settings_store};
use serde_json::{json, Value};
use sqlx::SqlitePool;
use tower::ServiceExt;

use crate::support::mcp_control::{
    seeded_control_pool, spawn_request_from_body, temp_project_path,
};
use crate::{isolated_settings, SUITE_ROOT};

#[tokio::test]
async fn spawn_validates_the_codex_default_before_the_requested_mode_and_before_creation() {
    let _settings = isolated_settings().await;
    let pool = seeded_control_pool().await;
    let _project = temp_project_path(&pool).await;
    let app = control_router().with_state(AppState::with_pool(pool.clone()).mcp_control_context());
    let baseline = spawn_rows(&pool).await;
    let spawn = |access: Option<&str>| {
        app.clone().oneshot(spawn_request_from_body(json!({
            "source_feature_id": 42,
            "source_session_id": 777,
            "provider": "codex_cli",
            "profile": "default",
            "codex_permission_mode": access,
        })))
    };
    for (configured, input, invalid) in [
        ("default", Some("  bad  "), "bad"),
        ("unknown", Some("  bad  "), "unknown"),
        ("unknown", Some(" "), "unknown"),
    ] {
        settings_store::global_write_content(
            &json!({"codex_permission_mode": configured}).to_string(),
        )
        .await
        .unwrap();
        let response = spawn(input).await.unwrap();
        assert_eq!(response.status(), StatusCode::BAD_REQUEST);
        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let error: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(error["code"], "BAD_REQUEST");
        assert_eq!(
            error["error"],
            format!("Bad request: unsupported Codex access mode '{invalid}'")
        );
        assert_eq!(spawn_rows(&pool).await, baseline);
    }

    settings_store::global_write_content(r#"{"codex_permission_mode":[]}"#)
        .await
        .unwrap();
    for input in [None, Some(" autoReview ")] {
        let invalid = spawn(input).await.unwrap();
        assert_eq!(invalid.status(), StatusCode::BAD_REQUEST);
        let bytes = to_bytes(invalid.into_body(), usize::MAX).await.unwrap();
        assert_eq!(
            serde_json::from_slice::<Value>(&bytes).unwrap()["code"],
            "SETTINGS_INVALID"
        );
        assert_eq!(spawn_rows(&pool).await, baseline);
    }
    settings_store::global_write_content(r#"{"codex_permission_mode":"default"}"#)
        .await
        .unwrap();
    assert_eq!(
        spawn(Some(" autoReview ")).await.unwrap().status(),
        StatusCode::OK
    );
    assert_eq!(
        crate::support::mcp_control::latest_codex_permission_mode(&pool).await,
        "autoReview"
    );
}

#[tokio::test]
async fn inherited_codex_access_wins_only_for_the_same_provider() {
    let _settings = isolated_settings().await;
    let pool = seeded_control_pool().await;
    let _project = temp_project_path(&pool).await;
    let app = control_router().with_state(AppState::with_pool(pool.clone()).mcp_control_context());
    sqlx::query("UPDATE agent_sessions SET runtime_provider = 'codex_cli', codex_permission_mode = 'autoReview' WHERE id = 777")
        .execute(&pool)
        .await
        .unwrap();
    for (provider, expected) in [("codex_cli", "autoReview"), ("claude_code", "default")] {
        let response = app
            .clone()
            .oneshot(spawn_request_from_body(json!({
                "source_feature_id": 42,
                "source_session_id": 777,
                "provider": provider,
                "permission_mode": "inherit",
                "codex_permission_mode": "fullAccess",
            })))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let result: Value = serde_json::from_slice(&bytes).unwrap();
        let mode: String =
            sqlx::query_scalar("SELECT codex_permission_mode FROM agent_sessions WHERE id = ?")
                .bind(result["sessionId"].as_i64().unwrap())
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(mode, expected, "{provider}");
    }
}

#[tokio::test]
async fn spawn_refuses_required_global_settings_before_creation_even_with_explicit_controls() {
    let _settings = isolated_settings().await;
    let pool = seeded_control_pool().await;
    let _project = temp_project_path(&pool).await;
    let app = control_router().with_state(AppState::with_pool(pool.clone()).mcp_control_context());
    let baseline = spawn_rows(&pool).await;
    let path = settings_store::paths::global_file(&settings_store::global_dir());

    std::fs::create_dir(&path).unwrap();
    assert_refused(
        &app,
        "new_worktree",
        StatusCode::UNPROCESSABLE_ENTITY,
        "SETTINGS_READ_FAILED",
    )
    .await;
    assert_eq!(spawn_rows(&pool).await, baseline);
    std::fs::remove_dir(&path).unwrap();

    for invalid in ["{ broken", r#"{"workspace_mcp_enabled":[]}"#] {
        std::fs::write(&path, invalid).unwrap();
        assert_refused(
            &app,
            "new_worktree",
            StatusCode::BAD_REQUEST,
            "SETTINGS_INVALID",
        )
        .await;
        assert_eq!(spawn_rows(&pool).await, baseline);
    }
    assert!(!SUITE_ROOT.join("worktrees").exists());
}

#[tokio::test]
async fn spawn_checks_branch_settings_before_creation_and_allows_skip_when_unused() {
    let _settings = isolated_settings().await;
    let pool = seeded_control_pool().await;
    let _project = temp_project_path(&pool).await;
    let app = control_router().with_state(AppState::with_pool(pool.clone()).mcp_control_context());
    let baseline = spawn_rows(&pool).await;
    let path = settings_store::paths::project_file(&settings_store::global_dir(), &pool, 7)
        .await
        .unwrap();
    for invalid in [
        "{ broken",
        r#"{"branch_prefix":[]}"#,
        r#"{"setup_worktree":[]}"#,
    ] {
        std::fs::write(&path, invalid).unwrap();
        assert_refused(
            &app,
            "new_worktree",
            StatusCode::BAD_REQUEST,
            "SETTINGS_INVALID",
        )
        .await;
        assert_eq!(spawn_rows(&pool).await, baseline);
    }
    assert!(!SUITE_ROOT.join("worktrees").exists());

    std::fs::write(&path, "{ broken").unwrap();
    let (status, response) = spawn(&app, "skip").await;
    assert_eq!(status, StatusCode::OK, "{response}");
    assert!(response.get("dispatchError").is_none(), "{response}");
    let feature_id = response["featureId"].as_i64().unwrap();
    let worktree_path_exists: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM feature_settings WHERE feature_id = ? AND key = 'worktree_path')",
    )
    .bind(feature_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(!worktree_path_exists);
}

async fn spawn_rows(pool: &SqlitePool) -> (i64, i64, i64, i64, i64) {
    sqlx::query_as(
        "SELECT (SELECT COUNT(*) FROM features), (SELECT COUNT(*) FROM feature_settings),
                (SELECT COUNT(*) FROM agent_sessions), (SELECT COUNT(*) FROM agent_messages),
                (SELECT COUNT(*) FROM agent_session_links)",
    )
    .fetch_one(pool)
    .await
    .unwrap()
}

async fn assert_refused(app: &Router, mode: &str, expected: StatusCode, code: &str) {
    let (status, response) = spawn(app, mode).await;
    assert_eq!(status, expected, "{response}");
    assert_eq!(response["code"], code, "{response}");
}

async fn spawn(app: &Router, mode: &str) -> (StatusCode, Value) {
    let response = app
        .clone()
        .oneshot(spawn_request_from_body(json!({
            "source_feature_id": 42,
            "source_session_id": 777,
            "title": "Spawn settings preflight",
            "initial_message": "Check the preflight.",
            "provider": "codex_cli",
            "profile": "default",
            "model": "qa-model",
            "permission_mode": "default",
            "codex_permission_mode": "default",
            "branch": { "mode": mode }
        })))
        .await
        .unwrap();
    let status = response.status();
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    (status, serde_json::from_slice(&body).unwrap())
}
