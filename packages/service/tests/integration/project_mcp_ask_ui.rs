//! `project_ask_ui` end to end: the agent's call blocks in the service, the
//! desktop lists the ask and answers it over REST, and the call returns the
//! answer.

use std::time::Duration;

use cadencr_service::domain::mcp::control_grant::McpControlServer;
use cadencr_service::domain::mcp::tools::project::run_project_tool;
use serde_json::{json, Value};

use crate::support::mcp_control::seeded_control_pool;
use crate::support::mcp_service::{mcp_context, serve};

/// `AppState::with_pool`'s desktop token.
const DESKTOP_TOKEN: &str = "test-token";

fn result_text(result: rmcp::model::CallToolResult) -> (bool, String) {
    let value = serde_json::to_value(result).expect("serialize result");
    let text = value["content"][0]["text"]
        .as_str()
        .expect("text content")
        .to_string();
    (value["isError"] == true, text)
}

/// The asks the desktop sees, polled until the agent's call registered one.
async fn listed_asks(client: &reqwest::Client, url: &str) -> Vec<Value> {
    for _ in 0..200 {
        let asks: Vec<Value> = client
            .get(format!("{url}/api/features/42/ui-asks"))
            .header("x-cadencr-token", DESKTOP_TOKEN)
            .send()
            .await
            .unwrap()
            .error_for_status()
            .unwrap()
            .json()
            .await
            .unwrap();
        if !asks.is_empty() {
            return asks;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("the ask was never listed");
}

#[tokio::test]
async fn the_users_answer_returns_from_the_agents_call() {
    let pool = seeded_control_pool().await;
    let url = serve(pool.clone()).await;
    let ctx = mcp_context(pool, url.clone(), McpControlServer::Project, 42, 777);
    let spec = json!({
        "root": "main",
        "state": { "engine": "sqlite" },
        "elements": { "main": { "type": "Text", "props": { "text": "Pick" }, "children": [] } }
    });
    let call = tokio::spawn(run_project_tool(
        "project_ask_ui",
        json!({ "spec": spec, "title": "Storage engine" }),
        ctx,
    ));
    let client = reqwest::Client::new();

    let asks = listed_asks(&client, &url).await;
    assert_eq!(asks.len(), 1);
    assert_eq!(asks[0]["session_id"], 777);
    assert_eq!(asks[0]["title"], "Storage engine");
    assert_eq!(asks[0]["spec"], spec);
    let request_id = asks[0]["request_id"].as_str().unwrap();

    let answered = client
        .post(format!("{url}/api/features/42/ui-asks/{request_id}"))
        .header("x-cadencr-token", DESKTOP_TOKEN)
        .json(&json!({ "outcome": "submitted", "button": "approve", "values": { "engine": "sqlite" } }))
        .send()
        .await
        .unwrap();
    assert_eq!(answered.status(), reqwest::StatusCode::NO_CONTENT);

    let (is_error, text) = result_text(call.await.unwrap());
    assert!(!is_error, "{text}");
    assert_eq!(
        serde_json::from_str::<Value>(&text).unwrap(),
        json!({ "outcome": "submitted", "button": "approve", "values": { "engine": "sqlite" } })
    );
    let left: Vec<Value> = client
        .get(format!("{url}/api/features/42/ui-asks"))
        .header("x-cadencr-token", DESKTOP_TOKEN)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(left.is_empty());
}

#[tokio::test]
async fn the_ui_catalog_is_returned_as_plain_markdown() {
    let pool = seeded_control_pool().await;
    let url = serve(pool.clone()).await;
    let ctx = mcp_context(pool, url, McpControlServer::Project, 42, 777);

    let (is_error, text) =
        result_text(run_project_tool("project_get_ui_catalog", json!({}), ctx).await);

    assert!(!is_error);
    assert!(text.starts_with("# `cadencr-ui`"), "{text}");
    assert!(text.contains("```cadencr-ui"));
}

#[tokio::test]
async fn a_malformed_spec_fails_the_call_without_asking() {
    let pool = seeded_control_pool().await;
    let url = serve(pool.clone()).await;
    let ctx = mcp_context(pool, url, McpControlServer::Project, 42, 777);

    let (is_error, text) = result_text(
        run_project_tool("project_ask_ui", json!({ "spec": { "root": "main" } }), ctx).await,
    );

    assert!(is_error);
    assert!(text.contains("`spec.elements`"), "{text}");
}

#[tokio::test]
async fn a_cancelled_call_withdraws_its_ask() {
    let pool = seeded_control_pool().await;
    let url = serve(pool.clone()).await;
    let ctx = mcp_context(pool, url.clone(), McpControlServer::Project, 42, 777);
    let spec = json!({ "root": "main", "elements": {} });
    let call = tokio::spawn(run_project_tool(
        "project_ask_ui",
        json!({ "spec": spec }),
        ctx,
    ));
    let client = reqwest::Client::new();
    listed_asks(&client, &url).await;

    // The agent's CLI cancelled the tool call: its HTTP request goes away.
    call.abort();
    assert!(call.await.unwrap_err().is_cancelled());

    for _ in 0..200 {
        let asks: Vec<Value> = client
            .get(format!("{url}/api/features/42/ui-asks"))
            .header("x-cadencr-token", DESKTOP_TOKEN)
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        if asks.is_empty() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("the abandoned ask stayed listed");
}
