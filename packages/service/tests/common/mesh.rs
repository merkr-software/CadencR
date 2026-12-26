//! Machines of a mesh in one test process: each an `AppState` over its own
//! folder, the remote listener of one on a free port so another can call it
//! with its node token.

use std::path::Path;
use std::sync::Arc;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use axum::Router;
use cadencr_service::app_state::AppState;
use cadencr_service::domain::mcp::control::control_router;
use cadencr_service::domain::mesh::MeshSelf;
use cadencr_service::domain::remote::{RemoteConfig, RemoteController};
use cadencr_service::shared::migrate::{run_migrations, MigrationContext};
use serde_json::Value;
use sqlx::sqlite::SqlitePoolOptions;
use tower::ServiceExt;

/// A machine over `dir`; with `port`, its remote listener runs there. The
/// same `dir` again is that machine after a restart.
pub async fn machine(dir: &Path, port: Option<u16>) -> AppState {
    std::fs::create_dir_all(dir).unwrap();
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect(&format!(
            "sqlite:{}?mode=rwc",
            dir.join("cadencr.db").display()
        ))
        .await
        .unwrap();
    run_migrations(&MigrationContext {
        pool: &pool,
        db_path: None,
        app_version: None,
    })
    .await
    .unwrap();
    let renderer = dir.join("renderer");
    std::fs::create_dir_all(&renderer).unwrap();
    std::fs::write(renderer.join("index.html"), "<!doctype html>").unwrap();
    let mut state = AppState::with_pool(pool);
    state.mesh.remote = Arc::new(RemoteController::new(RemoteConfig {
        renderer_dir: Some(renderer),
        remote_port: port.unwrap_or(0),
        data_dir: dir.join("remote"),
    }));
    state.mesh.node = Arc::new(
        MeshSelf::builder()
            .node_file(dir.join("node.json"))
            .headless(port.is_some())
            .cadencr_version("9.9.9".to_string())
            .allow_loopback_peers(true)
            .extra_urls(
                port.map(|port| vec![format!("https://127.0.0.1:{port}")])
                    .unwrap_or_default(),
            )
            .build(),
    );
    if port.is_some() {
        state
            .mesh
            .remote
            .start(&state.mesh_context())
            .await
            .unwrap();
    }
    state
}

pub fn free_port() -> u16 {
    std::net::TcpListener::bind("0.0.0.0:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port()
}

pub fn git(dir: &Path, args: &[&str]) -> String {
    let output = std::process::Command::new("git")
        .args(["-c", "user.name=t", "-c", "user.email=t@t"])
        .args(["-c", "init.defaultBranch=main"])
        .args(args)
        .current_dir(dir)
        .output()
        .unwrap();
    assert!(output.status.success(), "git {args:?}: {output:?}");
    String::from_utf8(output.stdout).unwrap().trim().to_string()
}

pub async fn exec(state: &AppState, sql: &str, binds: &[&str]) {
    let mut query = sqlx::query(sqlx::AssertSqlSafe(sql.to_string()));
    for bind in binds {
        query = query.bind(*bind);
    }
    query.execute(&state.write_pool).await.unwrap();
}

/// A control-plane call, as the MCP server makes it.
pub async fn post(state: &AppState, path: &str, body: Value) -> (StatusCode, Value) {
    post_to(control_router(), state, path, body).await
}

/// A JSON `POST` to `router` over `state`: its status and JSON answer.
pub async fn post_to(
    router: Router<AppState>,
    state: &AppState,
    path: &str,
    body: Value,
) -> (StatusCode, Value) {
    let request = Request::builder()
        .method("POST")
        .uri(path)
        .header("content-type", "application/json")
        .body(Body::from(body.to_string()))
        .unwrap();
    let response = router
        .with_state(state.clone())
        .oneshot(request)
        .await
        .unwrap();
    let status = response.status();
    let bytes = axum::body::to_bytes(response.into_body(), usize::MAX)
        .await
        .unwrap();
    (
        status,
        serde_json::from_slice(&bytes).unwrap_or(Value::Null),
    )
}
