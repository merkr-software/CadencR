//! A conversation handed from machine A to machine B of the mesh, both in
//! this process: A calls B's remote listener with its node token. Covers the
//! spawn on the pushed branch, the link kept on A, reading the session on B
//! from A, and the typed failures (unknown machine, branch not pushed, a
//! project B has to clone and cannot).
//! Own test binary: the agent CLI overrides and `settings_store::init` are
//! process-wide, and the brief's delivery must never start a real agent.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use cadencr_service::app_state::AppState;
use cadencr_service::domain::mcp::control::control_router;
use cadencr_service::domain::mesh::{pairing, view, MeshSelf};
use cadencr_service::remote::{RemoteConfig, RemoteController};
use cadencr_service::shared::migrate::{run_migrations, MigrationContext};
use serde_json::{json, Value};
use sqlx::sqlite::SqlitePoolOptions;
use tower::ServiceExt;

const IDENTITY: &str = "example.test/acme/app";

/// A machine over `dir`; with `port`, its remote listener runs there.
async fn machine(dir: &Path, port: Option<u16>) -> AppState {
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
    state.remote = Arc::new(RemoteController::new(RemoteConfig {
        renderer_dir: Some(renderer),
        remote_port: port.unwrap_or(0),
        data_dir: dir.join("remote"),
    }));
    state.mesh = Arc::new(
        MeshSelf::builder()
            .node_file(dir.join("node.json"))
            .headless(port.is_some())
            .cadencr_version("9.9.9".to_string())
            .extra_urls(
                port.map(|port| vec![format!("https://127.0.0.1:{port}")])
                    .unwrap_or_default(),
            )
            .build(),
    );
    if port.is_some() {
        state.remote.start(&state).await.unwrap();
    }
    state
}

fn free_port() -> u16 {
    std::net::TcpListener::bind("0.0.0.0:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port()
}

fn git(dir: &Path, args: &[&str]) -> String {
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

/// A bare origin, A's clone with `feat/x` pushed (its sha), and B's clone.
fn repositories(root: &Path) -> (PathBuf, PathBuf, PathBuf, String) {
    let origin = root.join("origin.git");
    std::fs::create_dir(&origin).unwrap();
    git(&origin, &["init", "-q", "--bare"]);
    let url = origin.to_str().unwrap();
    git(root, &["clone", "-q", url, "a-repo"]);
    let a_repo = root.join("a-repo");
    git(&a_repo, &["commit", "-q", "--allow-empty", "-m", "init"]);
    git(&a_repo, &["push", "-q", "origin", "HEAD:main"]);
    git(&a_repo, &["switch", "-q", "-c", "feat/x"]);
    git(&a_repo, &["commit", "-q", "--allow-empty", "-m", "work"]);
    git(&a_repo, &["push", "-q", "-u", "origin", "feat/x"]);
    let sha = git(&a_repo, &["rev-parse", "HEAD"]);
    git(root, &["clone", "-q", url, "b-repo"]);
    // B's origin reads as the forge URL (its identity) and fetches from the
    // bare repository.
    let b_repo = root.join("b-repo");
    let forge = "https://example.test/acme/app.git";
    git(&b_repo, &["remote", "set-url", "origin", forge]);
    git(&b_repo, &["config", &format!("url.{url}.insteadOf"), forge]);
    (origin, a_repo, b_repo, sha)
}

async fn exec(state: &AppState, sql: &str, binds: &[&str]) {
    let mut query = sqlx::query(sqlx::AssertSqlSafe(sql.to_string()));
    for bind in binds {
        query = query.bind(*bind);
    }
    query.execute(&state.write_pool).await.unwrap();
}

async fn post(state: &AppState, path: &str, body: Value) -> (StatusCode, Value) {
    let request = Request::builder()
        .method("POST")
        .uri(path)
        .header("content-type", "application/json")
        .body(Body::from(body.to_string()))
        .unwrap();
    let response = control_router()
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

fn spawn_body(node: &str, project_id: i64, branch: Value) -> Value {
    json!({
        "source_feature_id": 10, "source_session_id": 100,
        "target_project_id": project_id, "node": node,
        "title": "Continue on B", "initial_message": "# Handoff brief\nRun the tests.",
        "branch": branch, "provider": "claude_code", "model": "opus",
        "permission_mode": "default",
    })
}

#[tokio::test]
async fn a_conversation_moves_to_another_machine_on_its_pushed_branch() {
    let root = tempfile::tempdir().unwrap();
    cadencr_service::shared::app_paths::pin_roots(Some(root.path())).unwrap();
    cadencr_service::domain::settings_store::init(root.path().join("settings"));
    claude_agent_sdk_rs::set_binary_override(Some(root.path().join("no-claude")));
    opencode_sdk_rs::set_binary_override(Some(root.path().join("no-opencode")));
    let (origin, a_repo, b_repo, pushed) = repositories(root.path());

    let a = machine(&root.path().join("a"), None).await;
    let b = machine(&root.path().join("b"), Some(free_port())).await;
    let code = pairing::mint_code(&b).await.unwrap();
    pairing::join(&a, &code.code).await.unwrap();
    let b_id = view::nodes(&b).await.unwrap()[0].id.clone();

    let a_path = a_repo.to_str().unwrap();
    exec(&a, "INSERT INTO projects (id, name, path, origin_url, origin_identity) VALUES (1, 'app', ?, 'https://example.test/acme/app.git', ?)", &[a_path, IDENTITY]).await;
    exec(&a, "INSERT INTO features (id, project_id, title, status, type) VALUES (10, 1, 'Work', 'active', 'ws-session')", &[]).await;
    exec(&a, "INSERT INTO agent_sessions (id, feature_id, agent_type, status) VALUES (100, 10, 'session', 'running')", &[]).await;
    exec(&b, "INSERT INTO projects (id, name, path, origin_url, origin_identity) VALUES (5, 'app', ?, 'https://example.test/acme/app.git', ?)", &[b_repo.to_str().unwrap(), IDENTITY]).await;

    // Handed over on the pushed branch: B fetched it and runs the session.
    let branch = json!({ "mode": "pushed_branch", "reuse_branch": "feat/x" });
    let (status, spawned) = post(
        &a,
        "/internal/mcp/project/spawn-session",
        spawn_body(&b_id, 1, branch),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{spawned}");
    assert_eq!(spawned["node_id"], b_id.as_str());
    assert_eq!(spawned["followed"], false);
    assert_eq!(spawned["project"]["id"], 5);
    assert_eq!(spawned["project"]["cloned"], false);
    assert_eq!(spawned["branch"], "feat/x");
    let uuid = spawned["session_uuid"].as_str().unwrap().to_string();
    assert_eq!(git(&b_repo, &["rev-parse", "feat/x"]), pushed);
    let on_b: (String, String) = sqlx::query_as(
        "SELECT f.title, fs.value FROM agent_sessions s JOIN features f ON f.id = s.feature_id
         JOIN feature_settings fs ON fs.feature_id = f.id AND fs.key = 'worktree_reuse_branch'
         WHERE s.uuid = ?",
    )
    .bind(&uuid)
    .fetch_one(&b.read_pool)
    .await
    .unwrap();
    assert_eq!(on_b, ("Continue on B".into(), "feat/x".into()));
    // The client opens it on B by the conversation's own uuid.
    let conversation: String = sqlx::query_scalar(
        "SELECT f.uuid FROM features f JOIN agent_sessions s ON s.feature_id = f.id WHERE s.uuid = ?",
    )
    .bind(&uuid)
    .fetch_one(&b.read_pool)
    .await
    .unwrap();
    assert_eq!(spawned["conversation_uuid"], conversation.as_str());

    // A keeps the link, by machine and uuid; a handoff link joins it.
    let link = json!({
        "source_feature_id": 10, "source_session_id": 100, "node": b_id,
        "target_session_uuid": uuid, "link_type": "handoff", "note": "cadencr:handoff",
    });
    let (status, linked) = post(&a, "/internal/mcp/project/link-remote-session", link).await;
    assert_eq!(status, StatusCode::OK, "{linked}");
    let links: Vec<String> = sqlx::query_scalar(
        "SELECT link_type FROM agent_session_remote_links
         WHERE source_session_id = 100 AND target_node_id = ? AND target_session_uuid = ?
         ORDER BY link_type",
    )
    .bind(&b_id)
    .bind(&uuid)
    .fetch_all(&a.read_pool)
    .await
    .unwrap();
    assert_eq!(links, ["handoff", "spawned"]);

    // A reads the session on B through B's `sessions.read` route.
    let read = json!({ "source_session_id": 100, "node": b_id, "session_uuid": uuid, "args": {} });
    let (status, transcript) = post(&a, "/internal/mcp/project/read-peer-session", read).await;
    assert_eq!(status, StatusCode::OK, "{transcript}");
    assert_eq!(transcript["machine"]["id"], b_id.as_str());
    assert_eq!(transcript["session"]["uuid"], uuid.as_str());
    let first = transcript["messages"][0]["content"].as_str().unwrap();
    assert!(first.contains("Handoff brief"), "{transcript}");

    assert_typed_failures(&a, &b_id, &origin).await;
}

/// Unknown machine, branch never pushed, a follow that cannot cross, a read
/// of this machine by uuid, and a project B lacks and may not clone from a
/// local path: each comes back with its code.
async fn assert_typed_failures(a: &AppState, b_id: &str, origin: &Path) {
    let unknown = "0b9f3c4e-9999-4aaa-8bbb-000000000009";
    let (status, error) = post(
        a,
        "/internal/mcp/project/spawn-session",
        spawn_body(unknown, 1, json!({ "mode": "none" })),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(error["code"], "MESH_UNKNOWN_MACHINE");
    assert!(error["error"].as_str().unwrap().contains(b_id), "{error}");

    let branch = json!({ "mode": "pushed_branch", "reuse_branch": "never-pushed" });
    let (status, error) = post(
        a,
        "/internal/mcp/project/spawn-session",
        spawn_body(b_id, 1, branch),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_GATEWAY);
    assert_eq!(error["code"], "MESH_PEER_REFUSED");
    assert_eq!(
        error["details"]["code"], "MESH_BRANCH_NOT_FETCHED",
        "{error}"
    );

    // What only this machine can do is refused before B is called.
    let mut follow = spawn_body(b_id, 1, json!({ "mode": "none" }));
    follow["follow"] = json!({ "completion": true });
    let (status, error) = post(a, "/internal/mcp/project/spawn-session", follow).await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{error}");
    assert!(error["error"]
        .as_str()
        .unwrap()
        .contains("project_read_session"));

    // This machine's own sessions are read by id, inside the project scope.
    let self_id: String = sqlx::query_scalar("SELECT id FROM mesh_nodes WHERE is_self = 1")
        .fetch_one(&a.read_pool)
        .await
        .unwrap();
    let read = json!({
        "source_session_id": 100, "node": self_id,
        "session_uuid": "0b9f3c4e-9999-4aaa-8bbb-000000000001", "args": {},
    });
    let (status, error) = post(a, "/internal/mcp/project/read-peer-session", read).await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{error}");
    assert_eq!(error["code"], "MESH_NODE_IS_SELF");

    let same = json!({ "mode": "reuse_worktree", "reuse_branch": "feat/x" });
    let (_, error) = post(
        a,
        "/internal/mcp/project/spawn-session",
        spawn_body(b_id, 1, same),
    )
    .await;
    assert_eq!(error["code"], "MESH_SAME_WORKTREE_IMPOSSIBLE");

    exec(a, "INSERT INTO projects (id, name, path, origin_url, origin_identity) VALUES (2, 'other', '/tmp/other', ?, 'example.test/acme/other')", &[origin.to_str().unwrap()]).await;
    let (status, error) = post(
        a,
        "/internal/mcp/project/spawn-session",
        spawn_body(b_id, 2, json!({ "mode": "none" })),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_GATEWAY);
    assert_eq!(
        error["details"]["code"], "CLONE_LOCAL_SOURCE_FORBIDDEN",
        "{error}"
    );
}
