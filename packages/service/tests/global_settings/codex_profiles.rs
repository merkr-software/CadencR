use axum::body::{to_bytes, Body};
use axum::http::{request::Builder, Request, StatusCode};
use axum::Router;
use cadencr_service::{api::build_api_routes, app_state::AppState};
use serde_json::{json, Value};
use tower::ServiceExt;

use crate::{isolated_settings, support::mcp_control::seeded_control_pool};

const ACTIVE: &str = "/api/codex/profiles/active";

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
async fn rejected_activation_keeps_the_active_codex_profile_in_agent_profiles_and_catalog() {
    let _settings = isolated_settings().await;
    let app = build_api_routes().with_state(AppState::with_pool(seeded_control_pool().await));
    let created = request(
        &app,
        Request::post("/api/codex/profiles"),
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
