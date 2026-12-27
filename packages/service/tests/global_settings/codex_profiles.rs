use axum::body::{to_bytes, Body};
use axum::http::{request::Builder, Request, StatusCode};
use axum::Router;
use cadencr_service::domain::projects::clone::CloneCaller;
use cadencr_service::{api::build_api_routes, app_state::AppState};
use serde_json::{json, Value};
use tower::ServiceExt;

use crate::{isolated_settings, support::mcp_control::seeded_control_pool};

const ACTIVE: &str = "/api/codex/profiles/active";
const PROFILES: &str = "/api/codex/profiles";

async fn request(app: &Router, builder: Builder, body: Option<Value>, status: StatusCode) -> Value {
    let request = builder
        .header("content-type", "application/json")
        .body(body.map_or_else(Body::empty, |value| Body::from(value.to_string())))
        .unwrap();
    let response = app.clone().oneshot(request).await.unwrap();
    let actual = response.status();
    let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    assert_eq!(actual, status, "{}", String::from_utf8_lossy(&bytes));
    serde_json::from_slice(&bytes).unwrap()
}

#[tokio::test]
async fn profile_edits_preserve_secrets_and_referenced_profiles_cannot_move_or_disappear() {
    let _settings = isolated_settings().await;
    let pool = seeded_control_pool().await;
    let state = AppState::with_pool(pool.clone());
    let app = build_api_routes(&state, CloneCaller::Local).with_state(state);
    let invalid = request(
        &app,
        Request::post(format!("{PROFILES}/validate")),
        Some(json!({"name":"Invalid", "env":{"CODEX_HOME":"other"}})),
        StatusCode::OK,
    )
    .await;
    assert_eq!(invalid["valid"], false);
    assert_eq!(invalid["errors"][0]["code"], "INVALID_CODEX_PROFILE");
    let profile = request(
        &app,
        Request::post(PROFILES),
        Some(json!({"name":"Work", "env":{"TOKEN":"fixture-value"}})),
        StatusCode::OK,
    )
    .await;
    let id = profile["id"].as_str().unwrap();
    let path = format!("{PROFILES}/{id}");
    sqlx::query(
        "UPDATE agent_sessions SET runtime_provider = 'codex_cli', profile = ? WHERE id = 777",
    )
    .bind(id)
    .execute(&pool)
    .await
    .unwrap();
    let updated = request(
        &app,
        Request::put(&path),
        Some(
            json!({"name":"Renamed", "env":{}, "preserve_env_keys":["TOKEN"], "env_unset":["OLD"]}),
        ),
        StatusCode::OK,
    )
    .await;
    assert_eq!(updated["name"], "Renamed");
    assert_eq!(updated["env_keys"], json!(["TOKEN"]));
    assert!(updated.get("env").is_none());
    let adapter = cadencr_service::domain::agents::runtime_adapter("codex_cli").unwrap();
    let resolved = adapter
        .resolve_profile_for_selection(Some(id), std::path::Path::new("/tmp/proj"))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(resolved.identity, id);
    assert_eq!(resolved.revision, updated["revision"]);
    assert_eq!(resolved.env["TOKEN"], "fixture-value");
    assert_eq!(resolved.env_unset, ["OLD"]);
    let moved = request(
        &app,
        Request::put(&path),
        Some(json!({"config_path":"/tmp/other/config.toml"})),
        StatusCode::CONFLICT,
    )
    .await;
    assert_eq!(moved["code"], "CONFLICT");
    let rejected = request(&app, Request::delete(&path), None, StatusCode::CONFLICT).await;
    assert!(rejected["error"]
        .as_str()
        .unwrap()
        .contains("1 session(s) and 0 schedule(s)"));
    let listed = request(&app, Request::get(PROFILES), None, StatusCode::OK).await;
    assert_eq!(listed["profiles"], json!([updated]));
    sqlx::query("UPDATE agent_sessions SET profile = NULL WHERE id = 777")
        .execute(&pool)
        .await
        .unwrap();
    let deleted = request(&app, Request::delete(&path), None, StatusCode::OK).await;
    assert_eq!(deleted, json!({"ok":true}));
}

#[tokio::test]
async fn rejected_activation_keeps_the_active_codex_profile_in_agent_profiles_and_catalog() {
    let _settings = isolated_settings().await;
    let state = AppState::with_pool(seeded_control_pool().await);
    let app = build_api_routes(&state, CloneCaller::Local).with_state(state);
    let created = request(
        &app,
        Request::post(PROFILES),
        Some(json!({"name": "Work", "env": {"OPENAI_API_KEY": "fixture-value"}})),
        StatusCode::OK,
    )
    .await;
    let id = created["id"].as_str().unwrap();
    assert_eq!(created["env_keys"], json!(["OPENAI_API_KEY"]));
    assert!(created.get("env").is_none());
    assert_eq!(created["is_active"], false);

    let activated = request(
        &app,
        Request::put(ACTIVE),
        Some(json!({"profile_id": id})),
        StatusCode::OK,
    )
    .await;
    assert_eq!(activated["active_profile_id"], id);
    assert_eq!(activated["profiles"][0]["id"], id);
    assert_eq!(activated["profiles"][0]["is_active"], true);
    assert!(activated["profiles"][0].get("env").is_none());

    let rejected = request(
        &app,
        Request::put(ACTIVE),
        Some(json!({"profile_id": "missing"})),
        StatusCode::NOT_FOUND,
    )
    .await;
    assert_eq!(rejected["code"], "NOT_FOUND");
    assert!(rejected["error"].as_str().unwrap().contains("missing"));

    let profiles = request(
        &app,
        Request::get("/api/agent-profiles?provider=codex_cli"),
        None,
        StatusCode::OK,
    )
    .await;
    assert_eq!(profiles["provider"], "codex_cli");
    assert_eq!(profiles["active_profile"], id);
    assert_eq!(profiles["default_profile"], "default");
    assert_eq!(profiles["profiles"][0]["id"], "default");
    assert_eq!(profiles["profiles"][0]["is_default"], true);
    assert_eq!(profiles["profiles"][1]["id"], id);
    assert_eq!(profiles["profiles"][1]["label"], "Work");
    assert_eq!(profiles["profiles"][1]["is_default"], false);

    let catalog = request(
        &app,
        Request::get("/api/agent-catalog"),
        None,
        StatusCode::OK,
    )
    .await;
    assert_eq!(catalog["default_provider"], "claude_code");
    let [claude, codex] = catalog["providers"].as_array().unwrap().as_slice() else {
        panic!("expected the two available built-ins: {catalog}");
    };
    assert_eq!(claude["id"], "claude_code");
    assert_eq!(claude["origin"], "built_in");
    assert_eq!(codex["id"], "codex_cli");
    let capability = &codex["profile_capability"];
    assert_eq!(capability["active_profile"], id);
    assert_eq!(capability["default_profile"], "default");
    assert_eq!(capability["supports_config_inheritance"], true);
}
