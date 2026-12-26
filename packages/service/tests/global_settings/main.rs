//! Tests that write the process-global settings file.
//!
//! Settings are process-global, so keep these tests in their own binary.
//! Each test holds the lock and starts with an empty, disposable directory.

use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;
use std::sync::LazyLock;

use cadencr_service::domain::settings_store;

#[path = "../support/mod.rs"]
mod support;

mod codex_profiles;
mod mcp_control;
mod spawn_settings;
mod workspace_mcp_activity;
mod workspace_mcp_tools;

static SETTINGS_TEST_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

static SUITE_ROOT: LazyLock<PathBuf> = LazyLock::new(|| {
    let path =
        std::env::temp_dir().join(format!("cadencr-global-settings-{}", uuid::Uuid::new_v4()));
    cadencr_service::shared::app_paths::pin_roots(Some(&path)).unwrap();
    settings_store::init(path.join("settings"));
    path
});

#[must_use]
struct IsolatedSettings {
    _guard: tokio::sync::MutexGuard<'static, ()>,
}

async fn isolated_settings() -> IsolatedSettings {
    let lock = SETTINGS_TEST_LOCK.lock().await;
    std::fs::create_dir(&*SUITE_ROOT).unwrap();
    let guard = IsolatedSettings { _guard: lock };
    std::fs::create_dir(settings_store::global_dir()).unwrap();
    let claude = SUITE_ROOT.join("claude-fixture");
    std::fs::write(&claude, FAKE_CLAUDE).unwrap();
    std::fs::set_permissions(&claude, std::fs::Permissions::from_mode(0o700)).unwrap();
    claude_agent_sdk_rs::set_binary_override(Some(claude));
    codex_app_server_sdk_rs::set_binary_override(Some(
        std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests/fixtures/fake_codex_conversation.py"),
    ));
    opencode_sdk_rs::set_binary_override(Some(SUITE_ROOT.join("no-opencode")));
    guard
}

impl Drop for IsolatedSettings {
    fn drop(&mut self) {
        claude_agent_sdk_rs::set_binary_override(None);
        codex_app_server_sdk_rs::set_binary_override(None);
        opencode_sdk_rs::set_binary_override(None);
        if let Err(error) = std::fs::remove_dir_all(&*SUITE_ROOT) {
            eprintln!("could not remove disposable settings: {error}");
        }
    }
}

// The spawn tests need the real catalog protocol, without reading user CLI
// configuration or relying on the installed CLI's current model list.
const FAKE_CLAUDE: &str = r#"#!/bin/sh
if [ "$1" = "--version" ]; then
    printf '%s\n' '2.1.0 (Claude Code)'
    exit 0
fi
read -r initialize
id=$(printf '%s' "$initialize" | sed -n 's/.*"request_id":"\([^"]*\)".*/\1/p')
printf '{"type":"control_response","response":{"subtype":"success","request_id":"%s","response":{"models":[{"value":"opus","displayName":"Opus","description":"Opus","supportsEffort":true,"supportedEffortLevels":["low","medium","high"]}],"commands":[],"account":{}}}}\n' "$id"
while read -r ignored; do :; done
"#;

#[tokio::test]
async fn competing_language_invitations_preserve_the_first_confirmed_choice() {
    use cadencr_service::domain::settings_store::{
        global_read, global_set_if_current, global_write_content,
    };

    let _guard = isolated_settings().await;
    global_write_content(r#"{"ui_language":"legacy-english"}"#)
        .await
        .unwrap();
    let answer = |language: &str| {
        global_set_if_current(
            "ui_language".into(),
            Some("legacy-english".into()),
            language.into(),
        )
    };
    let (accept, decline) = tokio::join!(answer("fr-FR"), answer("en-US"));
    let confirmed = global_read("ui_language").unwrap();
    assert!(matches!(confirmed.as_deref(), Some("fr-FR" | "en-US")));
    assert_eq!(accept.unwrap(), confirmed);
    assert_eq!(decline.unwrap(), confirmed);
    global_write_content(r#"{"ui_language_initialized":true}"#)
        .await
        .unwrap();
    assert_eq!(answer("fr-FR").await.unwrap(), None);
    assert_eq!(global_read("ui_language").unwrap(), None);
}

#[tokio::test]
async fn a_malformed_sidebar_limits_map_is_never_overwritten() {
    use cadencr_service::domain::settings_store::{
        global_read, global_set_if_current, global_write_content,
    };

    let _settings = isolated_settings().await;
    let key = "quota_sidebar_limits";
    let content = r#"{"quota_sidebar_limits":"{\"claude_code\":\"five_hour\",\"codex\":1}"}"#;
    global_write_content(content).await.unwrap();
    assert!(global_read(key).is_err());
    // What a client sends that saw the bulk list, where the key reads as unset.
    let write = global_set_if_current(key.into(), None, r#"{"codex":"codex:primary"}"#.into());
    assert!(write.await.is_err());
    let path = settings_store::global_dir().join("settings.json");
    let stored: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    assert_eq!(
        stored[key], r#"{"claude_code":"five_hour","codex":1}"#,
        "the readable entries must survive"
    );
}

#[tokio::test]
async fn conditional_create_preserves_the_first_virtual_skill_preference_and_allows_merge() {
    use cadencr_service::domain::settings_store::{global_read, global_set_if_current};

    let _guard = isolated_settings().await;
    let key = "virtual_skill_config.review".to_string();
    let first = r#"{"target":{"providerId":"codex","modelId":"gpt-5"}}"#;
    let second = r#"{"worktree":"new"}"#;

    let (a, b) = tokio::join!(
        global_set_if_current(key.clone(), None, first.into()),
        global_set_if_current(key.clone(), None, second.into()),
    );
    let winner = global_read(&key).unwrap().unwrap();
    assert!(winner == first || winner == second, "winner: {winner}");
    assert_eq!(a.unwrap().as_deref(), Some(winner.as_str()));
    assert_eq!(b.unwrap().as_deref(), Some(winner.as_str()));

    // A stale expected value does not overwrite the winner; matching it merges cleanly.
    let merged = r#"{"target":{"providerId":"codex","modelId":"gpt-5"},"worktree":"new"}"#;
    assert_eq!(
        global_set_if_current(key.clone(), None, merged.into())
            .await
            .unwrap()
            .as_deref(),
        Some(winner.as_str())
    );
    assert_eq!(
        global_set_if_current(key.clone(), Some(winner), merged.into())
            .await
            .unwrap()
            .as_deref(),
        Some(merged)
    );
    assert_eq!(global_read(&key).unwrap().as_deref(), Some(merged));

    // Explicit JSON `null` counts as unset for conditional create.
    settings_store::global_write_content(r#"{"virtual_skill_config.review":null}"#)
        .await
        .unwrap();
    assert_eq!(
        global_set_if_current(key.clone(), None, second.into())
            .await
            .unwrap()
            .as_deref(),
        Some(second)
    );
    assert_eq!(global_read(&key).unwrap().as_deref(), Some(second));
}

#[tokio::test]
async fn virtual_skill_settings_routes_validate_cas_and_repair_corrupt_values() {
    use axum::http::StatusCode;
    use cadencr_service::app_state::AppState;
    use cadencr_service::domain::workspace::routes::workspace_router;
    use serde_json::{json, Value};
    use tower::ServiceExt;

    let _guard = isolated_settings().await;
    let pool = support::mcp_control::seeded_control_pool().await;
    let app = workspace_router().with_state(AppState::with_pool(pool).projects_context());

    let send = |method: &str, uri: &str, body: Option<Value>| {
        let app = app.clone();
        let method = method.to_string();
        let uri = uri.to_string();
        async move {
            let mut builder = axum::http::Request::builder()
                .method(method.as_str())
                .uri(uri);
            let req = if let Some(payload) = body {
                builder = builder.header("content-type", "application/json");
                builder
                    .body(axum::body::Body::from(payload.to_string()))
                    .unwrap()
            } else {
                builder.body(axum::body::Body::empty()).unwrap()
            };
            let resp = app.oneshot(req).await.unwrap();
            let status = resp.status();
            let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX)
                .await
                .unwrap();
            let json: Value = serde_json::from_slice(&bytes).unwrap();
            (status, json)
        }
    };

    // Single PUT rejects invalid JSON, non-flag tokens, and invalid permission modes.
    for invalid in [
        "not-json",
        r#"{"target":{"providerId":"codex","modelId":"gpt+5"}}"#,
        r#"{"permissionMode":"bogusMode"}"#,
    ] {
        let (status, _) = send(
            "PUT",
            "/api/workspace/settings/virtual_skill_config.review",
            Some(json!({ "value": invalid })),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{invalid}");
    }

    // Batch PUT rejects atomically when any virtual_skill_config.* entry is invalid.
    let (status, _) = send(
        "PUT",
        "/api/workspace/settings",
        Some(json!({
            "values": {
                "theme_current": "tokyo-night",
                "virtual_skill_config.review": r#"{"target":{"providerId":"codex","modelId":"gpt+5"}}"#
            }
        })),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(settings_store::global_read("theme_current").unwrap(), None);

    // Conditional create (expected_value: null) writes once and preserves on conflict.
    let first = r#"{"worktree":"new"}"#;
    let second = r#"{"worktree":"project"}"#;
    let (status, body) = send(
        "PUT",
        "/api/workspace/settings/virtual_skill_config.review",
        Some(json!({ "value": first, "expected_value": null })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["value"], first);

    let (status, body) = send(
        "PUT",
        "/api/workspace/settings/virtual_skill_config.review",
        Some(json!({ "value": second, "expected_value": null })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["value"], first);

    // Corrupt value on disk fails GET and conditional PUT, but unconditional PUT repairs it.
    settings_store::global_write_content(r#"{"virtual_skill_config.review":"not-json"}"#)
        .await
        .unwrap();
    let (status, body) = send(
        "GET",
        "/api/workspace/settings/virtual_skill_config.review",
        None,
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body["code"], "SETTINGS_INVALID");

    let (status, body) = send(
        "PUT",
        "/api/workspace/settings/virtual_skill_config.review",
        Some(json!({ "value": second, "expected_value": first })),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body["code"], "SETTINGS_INVALID");

    let (status, body) = send(
        "PUT",
        "/api/workspace/settings/virtual_skill_config.review",
        Some(json!({ "value": "{}" })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["value"], "{}");
    assert_eq!(
        settings_store::global_read("virtual_skill_config.review")
            .unwrap()
            .as_deref(),
        Some("{}")
    );
}
