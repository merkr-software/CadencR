//! A conversation on machine A follows one it started on machine B, both in
//! this process (A calls B's remote listener with its node token): B's gates
//! reach A's agent as `<cadencr-gate>`, A answers them with `node`, B's turn
//! ends come back as `<cadencr-reply>` (partial updates as `waiting`), and
//! nothing arrives twice across a restart of A or of B. Own test binary: the
//! agent CLI overrides and `settings_store::init` are process-wide, and no
//! real agent may start.

mod common;

use std::time::Duration;

use axum::http::StatusCode;
use cadencr_service::app_state::AppState;
use cadencr_service::domain::mcp::control::mesh_follow::resume_all;
use cadencr_service::domain::mesh::follow_wire::{gate_respond_path, PeerGateAnswer};
use cadencr_service::domain::mesh::peer_api::PeerApi;
use cadencr_service::shared::cross_machine_id::session_uuid;
use common::mesh::{exec, free_port, machine, post};
use common::mesh_follow::{
    count_in, ended_on_b, ended_on_b_as, isolate, mesh, on_b, plan_gate, restart_a, spawn_on_b,
    until_count_in, Mesh,
};
use serde_json::json;

async fn count(state: &AppState, pattern: &str) -> i64 {
    count_in(state, 100, pattern).await
}

/// Wait (30 s at most) until `pattern` matches `expected` messages of A's session.
async fn until_count(state: &AppState, pattern: &str, expected: i64) {
    until_count_in(state, 100, pattern, expected).await;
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

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_session_on_another_machine_is_followed_like_a_local_child() {
    let root = tempfile::tempdir().unwrap();
    isolate(root.path());
    let port = free_port();
    let Mesh { a, b, b_id, a_id } = mesh(root.path(), port).await;
    let (uuid, b_session) = spawn_on_b(&a, &b, &b_id).await;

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
    // A link the agent declares itself names any uuid: it authorizes nothing,
    // and it cannot pass for the link a spawn records.
    let declare = |link_type: &str| {
        json!({
            "source_feature_id": 11, "source_session_id": 101, "node": b_id,
            "target_session_uuid": uuid, "link_type": link_type,
        })
    };
    let (status, linked) = post(
        &a,
        "/internal/mcp/project/link-remote-session",
        declare("handoff"),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{linked}");
    let (status, refused) = post(&a, "/internal/mcp/project/respond-peer-gate", respond(101)).await;
    assert_eq!(
        status,
        StatusCode::BAD_REQUEST,
        "a declared link: {refused}"
    );
    let (status, refused) = post(
        &a,
        "/internal/mcp/project/link-remote-session",
        declare("spawned"),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{refused}");
    // Unlinked callers cannot list pending gates, and status hides gates.
    let (status, refused) = post(
        &a,
        "/internal/mcp/project/peer-session-status",
        json!({
            "source_session_id": 101, "node": b_id, "session_uuid": uuid, "require_linked": true,
        }),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{refused}");
    let (status, unlinked_status) = post(
        &a,
        "/internal/mcp/project/peer-session-status",
        json!({ "source_session_id": 101, "node": b_id, "session_uuid": uuid }),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{unlinked_status}");
    assert_eq!(unlinked_status["gates"], json!([]));
    let (status, linked_status) = post(
        &a,
        "/internal/mcp/project/peer-session-status",
        json!({
            "source_session_id": 100, "node": b_id, "session_uuid": uuid, "require_linked": true,
        }),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{linked_status}");
    assert_eq!(linked_status["gates"].as_array().unwrap().len(), 1);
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
    let b_session_text = b_session.to_string();
    ended_on_b(&b, b_session, &a_id, &other_uuid, "Not yours").await;
    ended_on_b(&b, b_session, &a_id, &lead_uuid, "All green").await;
    until_count(&a, "<cadencr-reply %status=\"completed\"%All green%", 1).await;
    // A partial update (B still waited for background work when a new prompt
    // came) reaches A as one, not as a failure.
    let partial = "A new prompt started while the child was waiting for background work. This is a partial update. No further reply is scheduled for this request.\nStill running";
    ended_on_b_as(&b, b_session, &a_id, &lead_uuid, "waiting", partial).await;
    until_count(&a, "<cadencr-reply %status=\"waiting\"%Still running%", 1).await;

    // A restarts: the next A resumes the follow and gets B's next gate, once.
    let a = restart_a(a, root.path(), 1).await;
    let gate = plan_gate("plan-10");
    let set_gate = "UPDATE agent_sessions SET pending_permission = ? WHERE id = ?";
    on_b(&b, b_session, set_gate, &[&gate, &b_session_text]).await;
    until_count(&a, "<cadencr-gate %request-id=\"plan-10\"%", 1).await;
    assert_eq!(until_pending(&a, "[\"plan-10\"]").await, "waiting");

    // B restarts behind its address: A resubscribes. The gate answered on B
    // itself leaves A, and B's next turn end arrives.
    b.mesh.remote.stop().await;
    let b = machine(&root.path().join("b"), Some(port)).await;
    let clear = "UPDATE agent_sessions SET pending_permission = NULL WHERE id = ?";
    on_b(&b, b_session, clear, &[&b_session_text]).await;
    assert_ne!(until_pending(&a, "[]").await, "waiting");
    ended_on_b(&b, b_session, &a_id, &lead_uuid, "Second run green").await;
    until_count(&a, "<cadencr-reply %Second run green%", 1).await;

    // Nothing was delivered twice across both restarts.
    assert_eq!(count(&a, "<cadencr-gate %").await, 2);
    assert_eq!(count(&a, "<cadencr-reply %").await, 4);
    assert_eq!(count(&a, "%Not yours%").await, 0);

    widened_while_polling(&a, &b_id, &uuid).await;
    assert_eq!(
        count(&a, "<cadencr-reply %").await,
        4,
        "the lead got none of it"
    );
    peer_message_and_gate_boundaries(&a, &b, &b_id, &uuid).await;
}

/// Messaging an unrelated session on B never grants gate-answering rights,
/// cross-project peer messages are refused, and B refuses peer gate answers
/// for sessions not spawned by that machine.
async fn peer_message_and_gate_boundaries(a: &AppState, b: &AppState, b_id: &str, uuid: &str) {
    // Session 101 messaged `uuid` above (and holds a follow row), yet did not
    // spawn it: answering its gates stays forbidden.
    let (status, refused) = post(
        a,
        "/internal/mcp/project/respond-peer-gate",
        json!({
            "source_session_id": 101, "node": b_id, "session_uuid": uuid,
            "request_id": "plan-99", "decision": { "type": "plan", "action": "reject" },
        }),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{refused}");

    // A conversation in another project on A cannot message a session of project 1 on B.
    exec(a, "INSERT INTO projects (id, name, path, origin_url, origin_identity) VALUES (2, 'other', '/tmp/other', 'https://example.test/acme/other.git', 'example.test/acme/other')", &[]).await;
    exec(a, "INSERT INTO features (id, project_id, title, status, type) VALUES (12, 2, 'Other project', 'active', 'ws-session')", &[]).await;
    exec(a, "INSERT INTO agent_sessions (id, feature_id, agent_type, status) VALUES (102, 12, 'session', 'running')", &[]).await;
    let (status, refused) = post(
        a,
        "/internal/mcp/project/send-peer-message",
        json!({
            "source_session_id": 102, "node": b_id, "target_session_uuid": uuid,
            "message": "cross project",
        }),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_GATEWAY, "{refused}");
    assert_eq!(refused["code"], "MESH_PEER_REFUSED", "{refused}");

    // Directly calling B's gate-respond route for a local session on B that A
    // never spawned is refused on B itself.
    exec(b, "INSERT INTO features (id, project_id, title, status, type) VALUES (99, 5, 'Local on B', 'active', 'ws-session')", &[]).await;
    let local_uuid = "11111111-2222-4333-8444-555555555555";
    exec(b, "INSERT INTO agent_sessions (id, feature_id, agent_type, status, uuid, pending_permission, runtime_provider) VALUES (999, 99, 'session', 'running', ?, ?, 'claude_code')", &[local_uuid, &plan_gate("local-gate")]).await;
    let peer = PeerApi::connect(&a.mesh, b_id).await.unwrap();
    let answer = PeerGateAnswer {
        request_id: "local-gate".into(),
        decision: json!({ "type": "plan", "action": "reject" }),
    };
    let error = peer
        .post::<_, serde_json::Value>(&gate_respond_path(local_uuid), &answer, None)
        .await
        .unwrap_err();
    assert!(
        error.to_string().contains("MESH_GATE_NOT_AUTHORIZED"),
        "{error}"
    );
}

/// Another conversation of A follows the same session for its gates only,
/// then messages it awaiting the turn's end while its poll waits there: the
/// reply reaches it (and it never sees the lead's).
async fn widened_while_polling(a: &AppState, b_id: &str, uuid: &str) {
    let gates_only = "INSERT INTO agent_session_remote_follows (source_session_id, node_id, session_uuid, follow_gates, follow_completion) VALUES (101, ?, ?, 1, 0)";
    exec(a, gates_only, &[b_id, uuid]).await;
    assert_eq!(resume_all(&a.mcp_control_context()).await.unwrap(), 2);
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
