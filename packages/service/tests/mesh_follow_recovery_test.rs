//! The cross-machine follow across stops, retries and archives: machine A
//! follows conversations of its own (sessions 102 to 107) handed to B, both
//! in this process. A prompt B recorded but never handed over is handed over
//! on a retry or at B's start, and its turn end reaches A once; a backlog of
//! long turn ends reaches A across a restart of A, each once; a wait still
//! armed when B restarts stays armed, and its later partial update reaches A
//! once (a follower that predates them reads it as a failure); a
//! conversation archived on A while its poll waits gets nothing more; one
//! archived on B still delivers its whole backlog. Own test binary: the
//! agent CLI overrides and `settings_store::init` are process-wide.

mod common;

use std::path::Path;
use std::time::Duration;

use axum::http::StatusCode;
use cadencr_service::app_state::AppState;
use cadencr_service::domain::mcp::control::mesh_follow::{recover_peer_deliveries, resume_all};
use cadencr_service::domain::mesh::follow_wire::{follow_path, FollowRequest, FollowSnapshot};
use cadencr_service::domain::mesh::peer_api::PeerApi;
use cadencr_service::domain::sessions::message_dispatch::recover_orphaned_claims;
use cadencr_service::shared::cross_machine_id::session_uuid;
use common::mesh::{exec, free_port, machine, post};
use common::mesh_follow::{
    count_in, ended_on_b, isolate, mesh, on_b, plan_gate, restart_a, spawn_on_b, until_count_in,
    Mesh,
};
use serde_json::json;

/// The followed conversation on B.
struct Followed {
    b_id: String,
    a_id: String,
    uuid: String,
    b_session: i64,
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_follow_survives_stops_retries_and_archives() {
    let root = tempfile::tempdir().unwrap();
    isolate(root.path());
    let port = free_port();
    let Mesh { a, b, b_id, a_id } = mesh(root.path(), port).await;
    for id in 2..=7 {
        let sql = format!(
            "INSERT INTO features (id, project_id, title, status, type) VALUES (1{id}, 1, 'Source {id}', 'active', 'ws-session');
             INSERT INTO agent_sessions (id, feature_id, agent_type, status) VALUES (10{id}, 1{id}, 'session', 'running')"
        );
        sqlx::raw_sql(sqlx::AssertSqlSafe(sql))
            .execute(&a.write_pool)
            .await
            .unwrap();
    }
    let (uuid, b_session) = spawn_on_b(&a, &b, &b_id).await;
    let followed = Followed {
        b_id,
        a_id,
        uuid,
        b_session,
    };

    a_retry_hands_over_a_prompt_cut_before_its_hand_over(&a, &b, &followed).await;
    let b = b_start_settles_cut_hand_overs(&a, b, &followed, root.path(), port).await;
    let b =
        a_wait_armed_across_a_restart_of_b_ends_partial(&a, b, &followed, root.path(), port).await;
    let a = a_backlog_too_large_for_one_answer_arrives_once(a, &b, &followed, root.path()).await;
    nothing_reaches_a_conversation_archived_during_its_poll(&a, &b, &followed).await;
    a_backlog_of_a_conversation_archived_there_arrives_whole(&a, &b, &followed).await;
}

/// What a stop left on B: the prompt `message_uuid` from `source` of A, its
/// wait, and its hand-over in `dispatch` state.
async fn cut_on_b(
    b: &AppState,
    followed: &Followed,
    source: &str,
    message_uuid: &str,
    dispatch: &str,
) {
    let message_id: i64 = sqlx::query_scalar(
        "INSERT INTO agent_messages (session_id, role, content, message_type, message_uuid)
         VALUES (?, 'user', 'Run them again.', 'user_message', ?) RETURNING id",
    )
    .bind(followed.b_session)
    .bind(message_uuid)
    .fetch_one(&b.write_pool)
    .await
    .unwrap();
    let id = message_id.to_string();
    exec(
        b,
        "INSERT INTO agent_message_dispatches (message_id, status, claim_token) VALUES (?, ?, 'cut')",
        &[&id, dispatch],
    )
    .await;
    let wait = "INSERT INTO mesh_peer_reply_waits (node_id, source_session_uuid, session_id, request_message_id) VALUES (?, ?, ?, ?)";
    let b_session = followed.b_session.to_string();
    exec(b, wait, &[&followed.a_id, source, &b_session, &id]).await;
}

/// A conversation of A follows the one on B (gates, and turn ends when `completion`).
async fn follow_from(a: &AppState, followed: &Followed, source_session_id: i64, completion: bool) {
    let sql = "INSERT INTO agent_session_remote_follows (source_session_id, node_id, session_uuid, follow_gates, follow_completion) VALUES (?, ?, ?, 1, ?)";
    let source = source_session_id.to_string();
    let completion = i64::from(completion).to_string();
    exec(
        a,
        sql,
        &[&source, &followed.b_id, &followed.uuid, &completion],
    )
    .await;
    resume_all(&a.mcp_control_context()).await.unwrap();
}

/// B stopped after recording a message from A, before handing it over. A
/// sends it again: B hands it over then (no agent CLI: it fails), and the
/// failure reaches A once; sent once more, it reports that failure again.
async fn a_retry_hands_over_a_prompt_cut_before_its_hand_over(
    a: &AppState,
    b: &AppState,
    followed: &Followed,
) {
    let source = session_uuid(&a.read_pool, 102).await.unwrap();
    let message_uuid = uuid::Uuid::new_v4().to_string();
    cut_on_b(b, followed, &source, &message_uuid, "pending").await;
    let send = json!({
        "source_session_id": 102, "node": followed.b_id, "target_session_uuid": followed.uuid,
        "message": "Run them again.", "message_uuid": message_uuid, "reply": "on_turn_end",
    });
    let (status, sent) = post(a, "/internal/mcp/project/send-peer-message", send.clone()).await;
    assert_eq!(status, StatusCode::OK, "{sent}");
    let error = sent["dispatchError"]
        .as_str()
        .expect("handed over, and failed");
    let failed = "<cadencr-reply %status=\"failed\"%could not be delivered%";
    until_count_in(a, 102, failed, 1).await;

    let (status, again) = post(a, "/internal/mcp/project/send-peer-message", send).await;
    assert_eq!(status, StatusCode::OK, "{again}");
    assert_eq!(again["dispatchError"], error, "{again}");
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert_eq!(count_in(a, 102, "<cadencr-reply %").await, 1);
    let (messages, attempts): (i64, i64) = sqlx::query_as(
        "SELECT COUNT(*), MAX(d.attempt_count) FROM agent_messages m
         JOIN agent_message_dispatches d ON d.message_id = m.id WHERE m.message_uuid = ?",
    )
    .bind(&message_uuid)
    .fetch_one(&b.read_pool)
    .await
    .unwrap();
    assert_eq!(
        (messages, attempts),
        (1, 1),
        "recorded and handed over once"
    );
}

/// B stops with one prompt recorded but not handed over and one cut during
/// its hand-over. At its start, the first is handed over (and fails), the
/// second's wait ends failed: A hears of both, once, and of nothing more
/// after another restart of B.
async fn b_start_settles_cut_hand_overs(
    a: &AppState,
    b: AppState,
    followed: &Followed,
    root: &Path,
    port: u16,
) -> AppState {
    let source = session_uuid(&a.read_pool, 103).await.unwrap();
    let never_begun = uuid::Uuid::new_v4().to_string();
    let cut = uuid::Uuid::new_v4().to_string();
    cut_on_b(&b, followed, &source, &never_begun, "pending").await;
    cut_on_b(&b, followed, &source, &cut, "dispatching").await;
    follow_from(a, followed, 103, true).await;
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert_eq!(
        count_in(a, 103, "<cadencr-reply %").await,
        0,
        "still waiting"
    );

    let b = restart_b(b, root, port, 2).await;
    until_count_in(a, 103, "<cadencr-reply %status=\"failed\"%", 2).await;
    assert_eq!(
        count_in(a, 103, "%service restarted during dispatch%").await,
        1
    );

    let b = restart_b(b, root, port, 0).await;
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert_eq!(count_in(a, 103, "<cadencr-reply %").await, 2);
    b
}

/// B stops and starts again behind its address, recovering as the service
/// does at startup: `settled` prompts from A are settled.
async fn restart_b(b: AppState, root: &Path, port: u16, settled: usize) -> AppState {
    b.mesh.remote.stop().await;
    let b = machine(&root.join("b"), Some(port)).await;
    recover_orphaned_claims(&b.write_pool).await.unwrap();
    assert_eq!(
        recover_peer_deliveries(&b.mcp_control_context())
            .await
            .unwrap(),
        settled
    );
    b
}

/// B's conversation still waits for background work when B restarts: the
/// wait of A's session 106 stays armed (A shows the conversation running).
/// A partial update recorded afterwards, placed as B's turn end places it
/// (the reader tests cover B ending it), reaches A once as `waiting`. A
/// follower that predates partial updates reads the same end as `failed`,
/// with the same body.
async fn a_wait_armed_across_a_restart_of_b_ends_partial(
    a: &AppState,
    b: AppState,
    followed: &Followed,
    root: &Path,
    port: u16,
) -> AppState {
    follow_from(a, followed, 106, true).await;
    let source = session_uuid(&a.read_pool, 106).await.unwrap();
    let message: i64 = sqlx::query_scalar(
        "INSERT INTO agent_messages (session_id, role, content, message_type, delivery_state)
         VALUES (?, 'user', 'sleep 90 then report', 'user_message', 'received_agent')
         RETURNING id",
    )
    .bind(followed.b_session)
    .fetch_one(&b.write_pool)
    .await
    .unwrap();
    let message = message.to_string();
    exec(
        &b,
        "INSERT INTO agent_message_dispatches (message_id, status) VALUES (?, 'dispatched')",
        &[&message],
    )
    .await;
    let b_session = followed.b_session.to_string();
    let arm = "INSERT INTO mesh_peer_reply_waits (node_id, source_session_uuid, session_id, request_message_id) VALUES (?, ?, ?, ?)";
    on_b(
        &b,
        followed.b_session,
        arm,
        &[&followed.a_id, &source, &b_session, &message],
    )
    .await;
    until_follow_state(a, 106, "running").await;

    let b = restart_b(b, root, port, 0).await;
    let armed: String =
        sqlx::query_scalar("SELECT status FROM mesh_peer_reply_waits WHERE request_message_id = ?")
            .bind(&message)
            .fetch_one(&b.read_pool)
            .await
            .unwrap();
    assert_eq!(armed, "armed", "a restart keeps the wait");

    // Its runtime closes while it still waits: a partial update, placed as
    // a turn end places it.
    let body = "The runtime closed while the child was waiting for background work. This is a partial update. No further reply is scheduled for this request.\nPARTIAL-7";
    let end = "UPDATE mesh_peer_reply_waits SET status = 'waiting', body = ?, ended_at = datetime('now'), reply_seq = MAX((SELECT COALESCE(MAX(reply_seq), 0) FROM mesh_peer_reply_waits), (SELECT COALESCE(MAX(seq), 0) FROM sqlite_sequence WHERE name = 'mesh_peer_reply_waits')) + 1 WHERE request_message_id = ?";
    on_b(&b, followed.b_session, end, &[body, &message]).await;
    until_count_in(a, 106, "<cadencr-reply %status=\"waiting\"%PARTIAL-7%", 1).await;
    // The state follows the delivery: no longer running once nothing is armed.
    until_follow_state_leaves(a, 106, "running").await;

    let peer = PeerApi::connect(&a.mesh, &followed.b_id).await.unwrap();
    for (waiting_replies, status) in [(false, "failed"), (true, "waiting")] {
        let request = FollowRequest {
            source_session_uuid: source.clone(),
            waiting_replies,
            ..FollowRequest::default()
        };
        let snapshot: FollowSnapshot = peer
            .post(&follow_path(&followed.uuid), &request, None)
            .await
            .unwrap();
        let reply = snapshot
            .replies
            .iter()
            .find(|r| r.body.contains("PARTIAL-7"));
        let reply = reply.expect("the partial update");
        assert_eq!(reply.status, status);
        assert_eq!(reply.body, body);
    }
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert_eq!(
        count_in(a, 106, "<cadencr-reply %").await,
        1,
        "delivered once"
    );
    b
}

async fn follow_state(a: &AppState, source_session_id: i64) -> String {
    sqlx::query_scalar("SELECT state FROM agent_session_remote_follows WHERE source_session_id = ?")
        .bind(source_session_id)
        .fetch_one(&a.read_pool)
        .await
        .unwrap()
}

/// Wait (30 s at most) until A's follow from `source_session_id` is in `state`.
async fn until_follow_state(a: &AppState, source_session_id: i64, state: &str) {
    until_follow_state_is(a, source_session_id, |now| now == state).await;
}

/// Wait (30 s at most) until A's follow from `source_session_id` leaves `state`.
async fn until_follow_state_leaves(a: &AppState, source_session_id: i64, state: &str) {
    until_follow_state_is(a, source_session_id, |now| now != state).await;
}

async fn until_follow_state_is(
    a: &AppState,
    source_session_id: i64,
    wanted: impl Fn(&str) -> bool,
) {
    for _ in 0..300 {
        if wanted(&follow_state(a, source_session_id).await) {
            return;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    panic!(
        "follow is still {}",
        follow_state(a, source_session_id).await
    );
}

/// Twenty long turn ends wait for A on B, more than one answer carries (one
/// of them too long on its own): they arrive over several answers, across a
/// restart of A, each once; the longest keeps its end, saying how much of
/// its start it left out.
async fn a_backlog_too_large_for_one_answer_arrives_once(
    a: AppState,
    b: &AppState,
    followed: &Followed,
    root: &Path,
) -> AppState {
    let source = session_uuid(&a.read_pool, 104).await.unwrap();
    for n in 1..=19 {
        let body = format!("{} backlog-{n} end", "x".repeat(60_000));
        ended_on_b(b, followed.b_session, &followed.a_id, &source, &body).await;
    }
    let longest = format!("{} backlog-20 end", "y".repeat(5 * 1024 * 1024));
    ended_on_b(b, followed.b_session, &followed.a_id, &source, &longest).await;
    follow_from(&a, followed, 104, true).await;
    until_count_in(&a, 104, "<cadencr-reply %backlog-1 end%", 1).await;

    let open: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM agent_session_remote_follows WHERE ended_at IS NULL",
    )
    .fetch_one(&a.read_pool)
    .await
    .unwrap();
    let a = restart_a(a, root, usize::try_from(open).unwrap()).await;
    for n in 1..=20 {
        until_count_in(&a, 104, &format!("<cadencr-reply %backlog-{n} end%"), 1).await;
    }
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert_eq!(count_in(&a, 104, "<cadencr-reply %").await, 20);
    assert_eq!(
        count_in(
            &a,
            104,
            "%… (% earlier characters omitted; read the session for the full text)%backlog-20 end%"
        )
        .await,
        1
    );
    a
}

/// B's conversation is archived with more turn ends waiting for A than one
/// answer carries: A reads every page before it ends the follow.
async fn a_backlog_of_a_conversation_archived_there_arrives_whole(
    a: &AppState,
    b: &AppState,
    followed: &Followed,
) {
    let source = session_uuid(&a.read_pool, 107).await.unwrap();
    for n in 1..=20 {
        let body = format!("{} archived-{n} end", "z".repeat(60_000));
        ended_on_b(b, followed.b_session, &followed.a_id, &source, &body).await;
    }
    let archive = "UPDATE features SET status = 'archived'
                   WHERE id = (SELECT feature_id FROM agent_sessions WHERE id = ?)";
    let b_session = followed.b_session.to_string();
    on_b(b, followed.b_session, archive, &[&b_session]).await;
    follow_from(a, followed, 107, true).await;
    until_count_in(a, 107, "<cadencr-reply %archived-20 end%", 1).await;
    for _ in 0..100 {
        let ended: Option<String> = sqlx::query_scalar(
            "SELECT ended_at FROM agent_session_remote_follows WHERE source_session_id = 107",
        )
        .fetch_one(&a.read_pool)
        .await
        .unwrap();
        if ended.is_some() {
            assert_eq!(count_in(a, 107, "<cadencr-reply %").await, 20);
            return;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    panic!("the follow of the archived conversation did not end");
}

/// A conversation of A following B's gates is archived while its poll
/// waits there: the gate B raises next reaches the lead, not it, and its
/// follow ends.
async fn nothing_reaches_a_conversation_archived_during_its_poll(
    a: &AppState,
    b: &AppState,
    followed: &Followed,
) {
    follow_from(a, followed, 105, false).await;
    tokio::time::sleep(Duration::from_millis(1500)).await;
    exec(
        a,
        "UPDATE features SET status = 'archived' WHERE id = 15",
        &[],
    )
    .await;

    let gate = plan_gate("plan-20");
    let b_session = followed.b_session.to_string();
    let set_gate = "UPDATE agent_sessions SET pending_permission = ? WHERE id = ?";
    on_b(b, followed.b_session, set_gate, &[&gate, &b_session]).await;
    until_count_in(a, 100, "<cadencr-gate %request-id=\"plan-20\"%", 1).await;
    for _ in 0..100 {
        let ended: Option<String> = sqlx::query_scalar(
            "SELECT ended_at FROM agent_session_remote_follows WHERE source_session_id = 105",
        )
        .fetch_one(&a.read_pool)
        .await
        .unwrap();
        if ended.is_some() {
            assert_eq!(count_in(a, 105, "<cadencr-gate %").await, 0);
            return;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    panic!("the archived conversation's follow did not end");
}
