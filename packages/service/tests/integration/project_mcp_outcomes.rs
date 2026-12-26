//! A parent reads how its children ended and what they changed, one call each.

use cadencr_service::domain::mcp::control_grant::McpControlServer;
use cadencr_service::domain::mcp::tools::project::run_project_tool;
use cadencr_service::shared::migrate::{run_migrations, MigrationContext};
use serde_json::{json, Value};
use sqlx::sqlite::SqlitePoolOptions;
use sqlx::SqlitePool;

use crate::support::mcp_service::served_mcp_context;

/// Project 1 with a parent (session 1) and two children (2, 3) whose
/// worktrees are gone, and a session of another project (4).
async fn seeded() -> SqlitePool {
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect("sqlite::memory:")
        .await
        .unwrap();
    run_migrations(&MigrationContext {
        pool: &pool,
        db_path: None,
        app_version: None,
    })
    .await
    .unwrap();
    sqlx::raw_sql(
        r#"
        INSERT INTO projects (id, name, path) VALUES (1, 'here', '/tmp/here'), (2, 'there', '/tmp/there');
        INSERT INTO features (id, project_id, title) VALUES (1, 1, 'Parent'), (2, 1, 'API'), (3, 1, 'UI'), (4, 2, 'Far');
        INSERT INTO feature_settings (feature_id, key, value) VALUES
            (2, 'worktree_path', '/gone/api'), (2, 'worktree_branch', 'feature/api'),
            (3, 'worktree_branch', 'feature/ui');
        INSERT INTO agent_sessions (id, feature_id, agent_type, status) VALUES
            (1, 1, 'session', 'running'), (2, 2, 'session', 'completed'),
            (3, 3, 'session', 'completed'), (4, 4, 'session', 'completed');
        INSERT INTO agent_messages (session_id, role, message_type, content, tool_name, tool_use_id) VALUES
            (2, 'assistant', 'tool_call', '{"file_path":"/gone/api/src/a.rs"}', 'Write', 't1'),
            (2, 'tool', 'tool_result', 'ok', NULL, 't1'),
            (2, 'assistant', 'text', 'API done', NULL, NULL),
            (3, 'assistant', 'text', 'UI done', NULL, NULL);
        "#,
    )
    .execute(&pool)
    .await
    .unwrap();
    pool
}

async fn call(pool: &SqlitePool, tool: &str, args: Value) -> Result<Value, String> {
    let ctx = served_mcp_context(pool.clone(), McpControlServer::Project, 1, 1).await;
    let result = serde_json::to_value(run_project_tool(tool, args, ctx).await).unwrap();
    let text = result["content"][0]["text"].as_str().unwrap().to_string();
    if result["isError"] == true {
        Err(text)
    } else {
        Ok(serde_json::from_str(&text).unwrap())
    }
}

#[tokio::test]
async fn one_call_reads_the_last_word_of_every_child() {
    let pool = seeded().await;
    let args = json!({ "session_ids": [3, 2, 4] });
    let body = call(&pool, "project_read_session_outcomes", args)
        .await
        .unwrap();
    assert_eq!(
        body["sessions"][0]["latest_assistant_text"]["text"],
        "UI done"
    );
    assert_eq!(
        body["sessions"][1]["latest_assistant_text"]["text"],
        "API done"
    );
    assert_eq!(body["sessions"][1]["session"]["lifecycle"], "completed");
    assert!(body["sessions"][2]["error"].is_string());

    let audited: (String, Option<i64>) = sqlx::query_as(
        "SELECT status, target_session_id FROM mcp_tool_audit_log
         WHERE tool_name = 'project_read_session_outcomes'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(audited, ("ok".to_string(), None));
}

#[tokio::test]
async fn one_call_reads_the_files_of_every_child() {
    let pool = seeded().await;
    let args = json!({ "session_ids": [3, 4, 2] });
    let body = call(&pool, "project_get_worktree_status", args)
        .await
        .unwrap();
    let sessions = &body["sessions"];
    assert_eq!(sessions[0]["session"]["id"], 3);
    assert_eq!(sessions[0]["worktree"]["branch"], "feature/ui");
    assert_eq!(sessions[0]["files"], json!([]));
    assert_eq!(sessions[1]["session"]["id"], 4);
    assert!(sessions[1]["error"].is_string());
    assert_eq!(sessions[2]["worktree"]["path"], "/gone/api");
    assert_eq!(sessions[2]["worktree"]["checkout"], "unavailable");
    assert_eq!(sessions[2]["files"][0]["path"], "src/a.rs");
    assert_eq!(sessions[2]["files"][0]["sources"], json!(["tool_call"]));
}

#[tokio::test]
async fn a_call_that_names_its_sessions_badly_is_refused() {
    let pool = seeded().await;
    for args in [
        json!({ "session_id": 2, "session_ids": [3] }),
        json!({ "session_id": 4 }),
        json!({ "session_id": "2" }),
        json!({ "session_ids": [] }),
    ] {
        let refused = call(&pool, "project_get_worktree_status", args.clone()).await;
        assert!(refused.is_err(), "{args}");
    }
}
