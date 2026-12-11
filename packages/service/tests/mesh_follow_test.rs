//! A conversation on machine A follows one it started on machine B, both in
//! this process (A calls B's remote listener with its node token): B's gates
//! reach A's agent as `<cadencr-gate>`, A answers them with `node`, B's turn
//! ends come back as `<cadencr-reply>`, and nothing arrives twice across a
//! restart of A or of B. Own test binary: the agent CLI overrides and
//! `settings_store::init` are process-wide, and no real agent may start.

mod common;

use std::path::Path;
use std::time::Duration;

use axum::http::StatusCode;
use cadencr_service::app_state::AppState;
use cadencr_service::domain::mcp::control::mesh_follow::resume_all;
use cadencr_service::domain::mesh::{pairing, view};
use cadencr_service::shared::cross_machine_id::session_uuid;
use common::mesh::{exec, free_port, git, machine, post};
use serde_json::json;

const IDENTITY: &str = "example.test/acme/app";

fn plan_gate(request_id: &str) -> String {
    json!({
        "request_id": request_id, "tool_name": "ExitPlanMode",
        "tool_input": { "plan": "Create hello.txt" },
        "description": "Plan is ready for approval", "options": []
    })
    .to_string()
}

async fn count(state: &AppState, pattern: &str) -> i64 {
    count_in(state, 100, pattern).await
}

async fn count_in(state: &AppState, session_id: i64, pattern: &str) -> i64 {
    sqlx::query_scalar(
        "SELECT COUNT(*) FROM agent_messages WHERE session_id = ? AND content LIKE ?",
    )
    .bind(session_id)
    .bind(pattern)
    .fetch_one(&state.read_pool)
    .await
    .unwrap()
}

/// Wait (30 s at most) until `pattern` matches `expected` messages of A's session.
async fn until_count(state: &AppState, pattern: &str, expected: i64) {
    until_count_in(state, 100, pattern, expected).await;
}

async fn until_count_in(state: &AppState, session_id: i64, pattern: &str, expected: i64) {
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

async fn follow_row(state: &AppState) -> (String, String) {
    sqlx::query_as(
        "SELECT state, pending_gates FROM agent_session_remote_follows
         WHERE source_session_id = 100",
    )
    .fetch_one(&state.read_pool)
    .await
    .unwrap()
}

/// Wait (30 s at most) until A's follow lists `pending` gates; its state.
async fn until_pending(state: &AppState, pending: &str) -> String {
    for _ in 0..300 {
        let (follow_state, listed) = follow_row(state).await;
        if listed == pending {
            return follow_state;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    panic!(
        "follow is {:?}, expected {pending}",
        follow_row(state).await
    );
}

/// Something changed on B for the session: wake the follow request waiting there.
async fn on_b(b: &AppState, session_id: i64, sql: &str, binds: &[&str]) {
    exec(b, sql, binds).await;
    b.mesh.net().follow.bump(session_id);
}

struct Mesh {
    a: AppState,
    b: AppState,
    b_id: String,
    a_id: String,
}

async fn mesh(root: &Path, port: u16) -> Mesh {
    let b_repo = root.join("b-repo");
    std::fs::create_dir(&b_repo).unwrap();
    git(&b_repo, &["init", "-q"]);
    git(&b_repo, &["commit", "-q", "--allow-empty", "-m", "init"]);
    let forge = "https://example.test/acme/app.git";
    git(&b_repo, &["remote", "add", "origin", forge]);
    let a = machine(&root.join("a"), None).await;
    let b = machine(&root.join("b"), Some(port)).await;
    let code = pairing::mint_code(&b).await.unwrap();
    pairing::join(&a, &code.code).await.unwrap();
    let b_id = view::nodes(&b).await.unwrap()[0].id.clone();
    let a_id = view::nodes(&a).await.unwrap()[0].id.clone();
    exec(&a, "INSERT INTO projects (id, name, path, origin_url, origin_identity) VALUES (1, 'app', '/tmp/app', 'https://example.test/acme/app.git', ?)", &[IDENTITY]).await;
    exec(&a, "INSERT INTO features (id, project_id, title, status, type) VALUES (10, 1, 'Lead', 'active', 'ws-session'), (11, 1, 'Other', 'active', 'ws-session')", &[]).await;
    exec(&a, "INSERT INTO agent_sessions (id, feature_id, agent_type, status) VALUES (100, 10, 'session', 'running'), (101, 11, 'session', 'running')", &[]).await;
    exec(&b, "INSERT INTO projects (id, name, path, origin_url, origin_identity) VALUES (5, 'app', ?, 'https://example.test/acme/app.git', ?)", &[b_repo.to_str().unwrap(), IDENTITY]).await;
    Mesh { a, b, b_id, a_id }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_session_on_another_machine_is_followed_like_a_local_child() {
    let root = tempfile::tempdir().unwrap();
    cadencr_service::shared::app_paths::pin_roots(Some(root.path())).unwrap();
    cadencr_service::domain::settings_store::init(root.path().join("settings"));
    claude_agent_sdk_rs::set_binary_override(Some(root.path().join("no-claude")));
    opencode_sdk_rs::set_binary_override(Some(root.path().join("no-opencode")));
    let port = free_port();
    let Mesh { a, b, b_id, a_id } = mesh(root.path(), port).await;

    let (status, spawned) = post(
        &a,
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
    assert_eq!(spawned["follow"]["completion"], true);
    let uuid = spawned["session_uuid"].as_str().unwrap().to_string();
    let b_session: i64 = sqlx::query_scalar("SELECT id FROM agent_sessions WHERE uuid = ?")
        .bind(&uuid)
        .fetch_one(&b.read_pool)
        .await
        .unwrap();

    // No agent CLI on B: the brief's turn ends failed, and A hears it.
    until_count(&a, "<cadencr-reply %status=\"failed\"%", 1).await;
    let reply: String = sqlx::query_scalar(
        "SELECT content FROM agent_messages WHERE session_id = 100 AND content LIKE '<cadencr-reply %'",
    )
    .fetch_one(&a.read_pool)
    .await
    .unwrap();
    assert!(reply.contains(&format!("from-node=\"{b_id}\"")), "{reply}");
    assert!(
        reply.contains(&format!("from-session-uuid=\"{uuid}\"")),
        "{reply}"
    );
    assert!(reply.contains("could not be delivered"), "{reply}");

    // A gate on B reaches A, which answers it there with `node`.
    let gate = plan_gate("plan-9");
    on_b(&b, b_session, "UPDATE agent_sessions SET pending_permission = ?, runtime_provider = 'claude_code' WHERE uuid = ?", &[&gate, &uuid]).await;
    until_count(&a, "<cadencr-gate %request-id=\"plan-9\"%", 1).await;
    assert_eq!(until_pending(&a, "[\"plan-9\"]").await, "waiting");
    let respond = |source: i64| {
        json!({
            "source_session_id": source, "node": b_id, "session_uuid": uuid,
            "request_id": "plan-9", "decision": { "type": "plan", "action": "reject" },
        })
    };
    let (status, refused) = post(&a, "/internal/mcp/project/respond-peer-gate", respond(101)).await;
    assert_eq!(
        status,
        StatusCode::BAD_REQUEST,
        "an unrelated session: {refused}"
    );
    let (status, answered) =
        post(&a, "/internal/mcp/project/respond-peer-gate", respond(100)).await;
    assert_eq!(status, StatusCode::OK, "{answered}");
    assert_eq!(answered["resolved"], true);
    let stored: Option<String> =
        sqlx::query_scalar("SELECT pending_permission FROM agent_sessions WHERE id = ?")
            .bind(b_session)
            .fetch_one(&b.read_pool)
            .await
            .unwrap();
    assert_eq!(stored, None, "the gate is closed on B");
    assert_ne!(until_pending(&a, "[]").await, "waiting");

    // A turn that ends with a text answer comes back completed; one another
    // conversation of A waited for does not.
    let lead_uuid = session_uuid(&a.read_pool, 100).await.unwrap();
    let other_uuid = session_uuid(&a.read_pool, 101).await.unwrap();
    let completed = "INSERT INTO mesh_peer_reply_waits (node_id, source_session_uuid, session_id, request_message_id, status, body, ended_at) VALUES (?, ?, ?, 0, 'completed', ?, datetime('now'))";
    let b_session_text = b_session.to_string();
    let not_yours = [a_id.as_str(), &other_uuid, &b_session_text, "Not yours"];
    on_b(&b, b_session, completed, &not_yours).await;
    let all_green = [a_id.as_str(), &lead_uuid, &b_session_text, "All green"];
    on_b(&b, b_session, completed, &all_green).await;
    until_count(&a, "<cadencr-reply %status=\"completed\"%All green%", 1).await;

    // A restarts: the next A resumes the follow and gets B's next gate, once.
    let a = restart_a(a, root.path()).await;
    let gate = plan_gate("plan-10");
    let set_gate = "UPDATE agent_sessions SET pending_permission = ? WHERE id = ?";
    on_b(&b, b_session, set_gate, &[&gate, &b_session_text]).await;
    until_count(&a, "<cadencr-gate %request-id=\"plan-10\"%", 1).await;
    assert_eq!(until_pending(&a, "[\"plan-10\"]").await, "waiting");

    // B restarts behind its address: A resubscribes. The gate answered on B
    // itself leaves A, and B's next turn end arrives.
    b.remote.stop().await;
    let b = machine(&root.path().join("b"), Some(port)).await;
    let clear = "UPDATE agent_sessions SET pending_permission = NULL WHERE id = ?";
    on_b(&b, b_session, clear, &[&b_session_text]).await;
    assert_ne!(until_pending(&a, "[]").await, "waiting");
    let second = [
        a_id.as_str(),
        &lead_uuid,
        &b_session_text,
        "Second run green",
    ];
    on_b(&b, b_session, completed, &second).await;
    until_count(&a, "<cadencr-reply %Second run green%", 1).await;

    // Nothing was delivered twice across both restarts.
    assert_eq!(count(&a, "<cadencr-gate %").await, 2);
    assert_eq!(count(&a, "<cadencr-reply %").await, 3);
    assert_eq!(count(&a, "%Not yours%").await, 0);

    widened_while_polling(&a, &b_id, &uuid).await;
    assert_eq!(
        count(&a, "<cadencr-reply %").await,
        3,
        "the lead got none of it"
    );
}

/// Another conversation of A follows the same session for its gates only,
/// then messages it awaiting the turn's end while its poll waits there: the
/// reply reaches it (and it never sees the lead's).
async fn widened_while_polling(a: &AppState, b_id: &str, uuid: &str) {
    let gates_only = "INSERT INTO agent_session_remote_follows (source_session_id, node_id, session_uuid, follow_gates, follow_completion) VALUES (101, ?, ?, 1, 0)";
    exec(a, gates_only, &[b_id, uuid]).await;
    assert_eq!(resume_all(a).await.unwrap(), 2);
    tokio::time::sleep(Duration::from_millis(500)).await;
    let (status, sent) = post(
        a,
        "/internal/mcp/project/send-peer-message",
        json!({
            "source_session_id": 101, "node": b_id, "target_session_uuid": uuid,
            "message": "Run them again.", "reply": "on_turn_end",
        }),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{sent}");
    assert_eq!(sent["reply"], "on_turn_end", "{sent}");
    // No agent CLI on B: that turn ends failed.
    until_count_in(a, 101, "<cadencr-reply %status=\"failed\"%", 1).await;
    assert_eq!(count_in(a, 101, "%All green%").await, 0);
}

/// A stops (its database closes under its follow loop); the next A resumes
/// every open follow.
async fn restart_a(a: AppState, root: &Path) -> AppState {
    a.write_pool.close().await;
    a.read_pool.close().await;
    let a = machine(&root.join("a"), None).await;
    assert_eq!(resume_all(&a).await.unwrap(), 1);
    a
}
