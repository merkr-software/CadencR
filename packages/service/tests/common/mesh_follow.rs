//! Two machines of a mesh in one process for the cross-machine follow: A
//! (no listener: it only calls) follows conversations on B (listener on a
//! free port). A's conversations are sessions 100 (feature 10), 101 (11).

use std::path::Path;
use std::time::Duration;

use axum::http::StatusCode;
use cadencr_service::app_state::AppState;
use cadencr_service::domain::mcp::control::mesh_follow::resume_all;
use cadencr_service::domain::mesh::{pairing, view};
use serde_json::json;

use super::mesh::{exec, git, machine, post};

pub const IDENTITY: &str = "example.test/acme/app";

/// Process-wide setup: no agent CLI may start (a prompt's hand-over fails).
pub fn isolate(root: &Path) {
    cadencr_service::shared::app_paths::pin_roots(Some(root)).unwrap();
    cadencr_service::domain::settings_store::init(root.join("settings"));
    claude_agent_sdk_rs::set_binary_override(Some(root.join("no-claude")));
    opencode_sdk_rs::set_binary_override(Some(root.join("no-opencode")));
}

pub fn plan_gate(request_id: &str) -> String {
    json!({
        "request_id": request_id, "tool_name": "ExitPlanMode",
        "tool_input": { "plan": "Create hello.txt" },
        "description": "Plan is ready for approval", "options": []
    })
    .to_string()
}

pub async fn count_in(state: &AppState, session_id: i64, pattern: &str) -> i64 {
    sqlx::query_scalar(
        "SELECT COUNT(*) FROM agent_messages WHERE session_id = ? AND content LIKE ?",
    )
    .bind(session_id)
    .bind(pattern)
    .fetch_one(&state.read_pool)
    .await
    .unwrap()
}

/// Wait (30 s at most) until `pattern` matches `expected` messages of `session_id`.
pub async fn until_count_in(state: &AppState, session_id: i64, pattern: &str, expected: i64) {
    for _ in 0..300 {
        if count_in(state, session_id, pattern).await == expected {
            return;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    panic!(
        "{pattern}: {} messages, expected {expected}",
        count_in(state, session_id, pattern).await
    );
}

/// Something changed on B for the session: wake the follow request waiting there.
pub async fn on_b(b: &AppState, session_id: i64, sql: &str, binds: &[&str]) {
    exec(b, sql, binds).await;
    b.mesh.node.net().follow.bump(session_id);
}

pub struct Mesh {
    pub a: AppState,
    pub b: AppState,
    pub b_id: String,
    pub a_id: String,
}

pub async fn mesh(root: &Path, port: u16) -> Mesh {
    let b_repo = root.join("b-repo");
    std::fs::create_dir(&b_repo).unwrap();
    git(&b_repo, &["init", "-q"]);
    git(&b_repo, &["commit", "-q", "--allow-empty", "-m", "init"]);
    let forge = "https://example.test/acme/app.git";
    git(&b_repo, &["remote", "add", "origin", forge]);
    let a = machine(&root.join("a"), None).await;
    let b = machine(&root.join("b"), Some(port)).await;
    let code = pairing::mint_code(&b.mesh).await.unwrap();
    pairing::join(&a.mesh, &code.code).await.unwrap();
    let b_id = view::nodes(&b.mesh).await.unwrap()[0].id.clone();
    let a_id = view::nodes(&a.mesh).await.unwrap()[0].id.clone();
    exec(&a, "INSERT INTO projects (id, name, path, origin_url, origin_identity) VALUES (1, 'app', '/tmp/app', 'https://example.test/acme/app.git', ?)", &[IDENTITY]).await;
    exec(&a, "INSERT INTO features (id, project_id, title, status, type) VALUES (10, 1, 'Lead', 'active', 'ws-session'), (11, 1, 'Other', 'active', 'ws-session')", &[]).await;
    exec(&a, "INSERT INTO agent_sessions (id, feature_id, agent_type, status) VALUES (100, 10, 'session', 'running'), (101, 11, 'session', 'running')", &[]).await;
    exec(&b, "INSERT INTO projects (id, name, path, origin_url, origin_identity) VALUES (5, 'app', ?, 'https://example.test/acme/app.git', ?)", &[b_repo.to_str().unwrap(), IDENTITY]).await;
    Mesh { a, b, b_id, a_id }
}

/// Session 100 of A hands a conversation over to B: its uuid there and its
/// id on B. With no agent CLI on B, the brief's turn ends failed.
pub async fn spawn_on_b(a: &AppState, b: &AppState, b_id: &str) -> (String, i64) {
    let (status, spawned) = post(
        a,
        "/internal/mcp/project/spawn-session",
        json!({
            "source_feature_id": 10, "source_session_id": 100, "target_project_id": 1,
            "node": b_id, "title": "Run on B", "initial_message": "# Brief\nRun the tests.",
            "branch": { "mode": "none" }, "provider": "claude_code", "model": "opus",
            "permission_mode": "default", "follow": { "gates": true, "completion": true },
        }),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{spawned}");
    assert_eq!(spawned["followed"], true, "{spawned}");
    let uuid = spawned["session_uuid"].as_str().unwrap().to_string();
    let b_session: i64 = sqlx::query_scalar("SELECT id FROM agent_sessions WHERE uuid = ?")
        .bind(&uuid)
        .fetch_one(&b.read_pool)
        .await
        .unwrap();
    (uuid, b_session)
}

/// Record on B a turn end for `source_session_uuid` of A, as the turn-end
/// hook does (its place after every end before it).
pub async fn ended_on_b(b: &AppState, b_session: i64, a_id: &str, source: &str, body: &str) {
    ended_on_b_as(b, b_session, a_id, source, "completed", body).await;
}

/// [`ended_on_b`], ended `status` (`completed`, `waiting` or `failed`).
pub async fn ended_on_b_as(
    b: &AppState,
    b_session: i64,
    a_id: &str,
    source: &str,
    status: &str,
    body: &str,
) {
    let sql = "INSERT INTO mesh_peer_reply_waits (node_id, source_session_uuid, session_id, request_message_id, status, body, ended_at, reply_seq) VALUES (?, ?, ?, (SELECT COALESCE(MIN(request_message_id), 0) - 1 FROM mesh_peer_reply_waits), ?, ?, datetime('now'), (SELECT COALESCE(MAX(reply_seq), 0) + 1 FROM mesh_peer_reply_waits))";
    on_b(
        b,
        b_session,
        sql,
        &[a_id, source, &b_session.to_string(), status, body],
    )
    .await;
}

/// A stops (its database closes under its follow loops); the next A resumes
/// every open follow, `open` of them.
pub async fn restart_a(a: AppState, root: &Path, open: usize) -> AppState {
    a.write_pool.close().await;
    a.read_pool.close().await;
    let a = machine(&root.join("a"), None).await;
    assert_eq!(resume_all(&a.mcp_control_context()).await.unwrap(), open);
    a
}
