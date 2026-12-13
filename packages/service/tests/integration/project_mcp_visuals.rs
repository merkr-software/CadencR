//! The visual tools end to end: the agent creates, edits and reads back a
//! visual through its MCP tools, and the desktop fetches each version the
//! tool calls produced over REST.

use std::sync::Arc;

use cadencr_service::domain::mcp::control_grant::McpControlServer;
use cadencr_service::domain::mcp::tools::project::run_project_tool;
use cadencr_service::domain::mcp::McpContext;
use serde_json::{json, Value};

use crate::support::mcp_control::seeded_control_pool;
use crate::support::mcp_service::{mcp_context, serve};

/// `AppState::with_pool`'s desktop token.
const DESKTOP_TOKEN: &str = "test-token";

/// The tool's JSON result, or its error text.
async fn call(ctx: &Arc<McpContext>, tool: &str, args: Value) -> Result<Value, String> {
    let result = serde_json::to_value(run_project_tool(tool, args, ctx.clone()).await).unwrap();
    let text = result["content"][0]["text"].as_str().unwrap().to_string();
    if result["isError"] == true {
        Err(text)
    } else {
        Ok(serde_json::from_str(&text).unwrap())
    }
}

async fn fetch(url: &str, visual_id: i64, version: i64) -> (reqwest::StatusCode, Value) {
    let response = reqwest::Client::new()
        .get(format!("{url}/api/visuals/{visual_id}/versions/{version}"))
        .header("x-cadencr-token", DESKTOP_TOKEN)
        .send()
        .await
        .unwrap();
    (response.status(), response.json().await.unwrap())
}

#[tokio::test]
async fn an_agent_draws_and_edits_a_visual_the_desktop_fetches() {
    let pool = seeded_control_pool().await;
    let url = serve(pool.clone()).await;
    let ctx = mcp_context(pool, url.clone(), McpControlServer::Project, 42, 777);

    let created = call(
        &ctx,
        "project_visual_create",
        json!({ "title": "Build times", "html": "<h1>Builds</h1><p>p50 1.2s</p>" }),
    )
    .await
    .unwrap();
    let visual_id = created["visual_id"].as_i64().unwrap();
    assert_eq!(created["version"], 1);
    assert!(created.get("html").is_none(), "{created}");
    assert!(created["next"]
        .as_str()
        .unwrap()
        .contains("project_visual_edit"));

    let edited = call(
        &ctx,
        "project_visual_edit",
        json!({ "visual_id": visual_id, "base_version": 1,
                "edits": [{ "old_text": "1.2s", "new_text": "0.9s" }] }),
    )
    .await
    .unwrap();
    assert_eq!(edited["version"], 2);
    assert_eq!(edited["bytes"], "<h1>Builds</h1><p>p50 0.9s</p>".len());

    let refused = call(
        &ctx,
        "project_visual_edit",
        json!({ "visual_id": visual_id, "base_version": 2,
                "edits": [{ "old_text": "1.2s", "new_text": "1s" }] }),
    )
    .await
    .unwrap_err();
    assert!(refused.contains("INVALID_VISUAL_EDIT"), "{refused}");
    assert!(
        refused.contains("edit 1: old_text not found in version 2"),
        "{refused}"
    );

    let read = call(
        &ctx,
        "project_visual_read",
        json!({ "visual_id": visual_id }),
    )
    .await
    .unwrap();
    assert_eq!(read["version"], 2);
    assert_eq!(read["latest_version"], 2);
    assert_eq!(read["html"], "<h1>Builds</h1><p>p50 0.9s</p>");

    let (status, first) = fetch(&url, visual_id, 1).await;
    assert_eq!(status, reqwest::StatusCode::OK);
    assert_eq!(first["html"], "<h1>Builds</h1><p>p50 1.2s</p>");
    assert_eq!(first["title"], "Build times");
    let (status, missing) = fetch(&url, visual_id, 3).await;
    assert_eq!(status, reqwest::StatusCode::NOT_FOUND);
    assert_eq!(missing["code"], "VISUAL_VERSION_NOT_FOUND");
}

#[tokio::test]
async fn a_malformed_call_fails_without_storing_anything() {
    let pool = seeded_control_pool().await;
    let url = serve(pool.clone()).await;
    let ctx = mcp_context(pool.clone(), url, McpControlServer::Project, 42, 777);

    let error = call(&ctx, "project_visual_create", json!({ "title": "t" }))
        .await
        .unwrap_err();

    assert!(
        error.contains("Missing required parameter: html"),
        "{error}"
    );
    let stored: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM visual_artifacts")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(stored, 0);
}
