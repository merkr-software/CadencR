//! The real child reader ends what another machine waits for
//! (`mesh_peer_reply_waits`) as it ends local reply waits: a turn that leaves
//! background work running answers once its last wake turn ends, with every
//! text written since the request, a
//! new prompt or the ceiling or a close ends it as a partial update
//! (`waiting`), a Stop leaves it armed. No local requester waits here: the
//! other machine's wait alone defers the answer.
use super::stream_reader_background_tasks::background_snapshot as tasks;
use super::stream_reader_replies::Pair;
use super::support::*;
use crate::domain::ws_session::handler::session_control::stop_session;
use tokio::time::{advance, Duration};

impl Pair {
    /// A message from another machine awaiting its reply; the turn that
    /// answers it begins. Its wait's id.
    async fn peer_request(&self, content: &str) -> i64 {
        let wait = self.peer_message(content).await;
        self.app
            .active_turns
            .begin_turn(self.child, &self.sessions)
            .await;
        wait
    }

    /// A message from another machine awaiting its reply, recorded with no
    /// hand-over (as before hand-overs were tracked). Its wait's id.
    async fn peer_message(&self, content: &str) -> i64 {
        let pool = &self.app.write_pool;
        let message: i64 = sqlx::query_scalar(
            "INSERT INTO agent_messages (session_id, role, content, message_type)
             VALUES (?, 'user', ?, 'user_message') RETURNING id",
        )
        .bind(self.child)
        .bind(content)
        .fetch_one(pool)
        .await
        .unwrap();
        let wait = sqlx::query_scalar(
            "INSERT INTO mesh_peer_reply_waits
                 (node_id, source_session_uuid, session_id, request_message_id)
             VALUES ('node-a', '11111111-1111-4111-8111-111111111111', ?, ?) RETURNING id",
        )
        .bind(self.child)
        .bind(message)
        .fetch_one(pool)
        .await
        .unwrap();
        wait
    }

    /// The hand-over of the message of wait `id`, and whether the agent
    /// took it in (its receipt).
    async fn hand_over(&self, id: i64, received: bool) {
        let pool = &self.app.write_pool;
        sqlx::query(
            "INSERT INTO agent_message_dispatches (message_id, status)
             SELECT request_message_id, 'dispatched' FROM mesh_peer_reply_waits WHERE id = ?
             ON CONFLICT (message_id) DO NOTHING",
        )
        .bind(id)
        .execute(pool)
        .await
        .unwrap();
        sqlx::query(
            "UPDATE agent_messages SET delivery_state = ?
             WHERE id = (SELECT request_message_id FROM mesh_peer_reply_waits WHERE id = ?)",
        )
        .bind(if received {
            "received_agent"
        } else {
            "pending_agent"
        })
        .bind(id)
        .execute(pool)
        .await
        .unwrap();
    }

    /// The agent says it took in the message of wait `id`, through the
    /// reader, as Claude Code's receipt does.
    async fn receive(&mut self, id: i64) {
        let uuid: String = sqlx::query_scalar(
            "UPDATE agent_messages SET message_uuid = lower(hex(randomblob(16)))
             WHERE id = (SELECT request_message_id FROM mesh_peer_reply_waits WHERE id = ?)
             RETURNING message_uuid",
        )
        .bind(id)
        .fetch_one(&self.app.write_pool)
        .await
        .unwrap();
        self.send(RuntimeEvent::prompt_received_event(uuid)).await;
    }

    async fn peer_wait(&self, id: i64) -> (String, String) {
        sqlx::query_as("SELECT status, COALESCE(body, '') FROM mesh_peer_reply_waits WHERE id = ?")
            .bind(id)
            .fetch_one(&self.app.write_pool)
            .await
            .unwrap()
    }

    /// Wait until the wait `id` ends; how it ended. Bounded in real time:
    /// a frozen paused clock never wakes a timer.
    async fn peer_ended(&self, id: i64) -> (String, String) {
        let deadline = RealDeadline::new();
        loop {
            let wait = self.peer_wait(id).await;
            if wait.0 != "armed" {
                return wait;
            }
            deadline.check("the wait was never ended");
            tokio::task::yield_now().await;
        }
    }

    /// The turn launches a background shell and ends saying it waits.
    async fn launch_background(&mut self, wait: i64) {
        self.send(message_start("sonnet")).await;
        self.send(tasks(1)).await;
        self.finish("waiting for the background shell").await;
        assert_eq!(self.peer_wait(wait).await.0, "armed");
    }
}

#[tokio::test]
async fn another_machine_gets_every_text_of_a_deferred_turn() {
    let mut pair = Pair::start(None).await;
    let wait = pair.peer_request("sleep 90 then report").await;
    pair.launch_background(wait).await;
    // A wake turn that starts another background shell defers it again.
    pair.send(tasks(0)).await;
    pair.send(message_start("sonnet")).await;
    pair.send(tasks(1)).await;
    pair.finish("still waiting").await;
    assert_eq!(pair.peer_wait(wait).await.0, "armed");
    pair.send(tasks(0)).await;
    pair.send(message_start("sonnet")).await;
    pair.finish("FINAL-REPORT-42").await;
    let body = "waiting for the background shell\n\n---\n\nstill waiting\n\n---\n\nFINAL-REPORT-42";
    assert_eq!(
        pair.peer_wait(wait).await,
        ("completed".into(), body.into())
    );
}

/// A message handed over while the deferred turn ran, but not taken in yet,
/// is not answered by it: its wait stays armed through the last wake turn,
/// and the turn that answers it once received ends it with what the agent
/// wrote after taking it in.
#[tokio::test]
async fn a_message_still_on_its_way_waits_for_the_turn_that_answers_it() {
    let mut pair = Pair::start(None).await;
    let first = pair.peer_request("sleep 90 then report").await;
    let on_its_way = pair.peer_message("and then this").await;
    pair.hand_over(on_its_way, false).await;
    pair.launch_background(first).await;
    pair.send(tasks(0)).await;
    pair.send(message_start("sonnet")).await;
    pair.finish("FINAL-REPORT-7").await;
    let body = "waiting for the background shell\n\n---\n\nFINAL-REPORT-7";
    assert_eq!(
        pair.peer_wait(first).await,
        ("completed".into(), body.into())
    );
    assert_eq!(pair.peer_wait(on_its_way).await.0, "armed");

    pair.app
        .active_turns
        .begin_turn(pair.child, &pair.sessions)
        .await;
    pair.receive(on_its_way).await;
    pair.send(message_start("sonnet")).await;
    pair.finish("and then that").await;
    // Nothing the agent wrote before it took the message in.
    assert_eq!(
        pair.peer_wait(on_its_way).await,
        ("completed".into(), "and then that".into())
    );
}

/// A new prompt (here the other machine's next message) closes the older
/// request with its own partial text, and keeps its wait for its own turn.
#[tokio::test]
async fn a_new_prompt_ends_the_older_wait_as_a_partial_update() {
    let mut pair = Pair::start(None).await;
    let first = pair.peer_request("sleep 90 then report").await;
    pair.launch_background(first).await;
    let next = pair.peer_request("something else").await;
    pair.send(tasks(0)).await;
    pair.send(message_start("sonnet")).await;
    pair.finish("different report").await;
    let (status, body) = pair.peer_wait(first).await;
    assert_eq!(status, "waiting");
    assert!(body.contains("A new prompt started"), "{body}");
    assert!(body.contains("waiting for the background shell"), "{body}");
    assert!(!body.contains("different report"), "{body}");
    assert_eq!(
        pair.peer_wait(next).await,
        ("completed".into(), "different report".into())
    );
}

/// The notice opened the wake turn, but the provider takes minutes to
/// announce it: the other machine's wait outlasts the five-minute net and
/// gets that turn's report.
#[tokio::test(start_paused = true)]
async fn another_machine_waits_for_a_wake_turn_its_notice_opened() {
    let _clock = freeze_paused_clock();
    let mut pair = Pair::start(None).await;
    let wait = pair.peer_request("run the hook then report").await;
    pair.launch_background(wait).await;
    pair.send(tasks(0)).await;
    pair.send(RuntimeEvent::background_notice_signal(1)).await;
    pair.handled().await;
    advance(Duration::from_secs(6 * 60)).await;
    pair.send(tasks(0)).await;
    pair.handled().await;
    assert_eq!(pair.peer_wait(wait).await.0, "armed");
    pair.send(message_start("sonnet")).await;
    pair.finish("REPORT: hook passed").await;
    let body = "waiting for the background shell\n\n---\n\nREPORT: hook passed";
    assert_eq!(
        pair.peer_wait(wait).await,
        ("completed".into(), body.into())
    );
}

#[tokio::test(start_paused = true)]
async fn the_ceiling_ends_the_wait_as_a_partial_update() {
    let _clock = freeze_paused_clock();
    let mut pair = Pair::start(None).await;
    let wait = pair.peer_request("serve forever").await;
    pair.launch_background(wait).await;
    advance(Duration::from_secs(3600)).await;
    // A wake turn with the server still running does not reset the ceiling.
    pair.send(message_start("sonnet")).await;
    pair.finish("server still running").await;
    assert_eq!(pair.peer_wait(wait).await.0, "armed");
    advance(Duration::from_secs(3601)).await;
    // A snapshot drives the deadline on a continuously active stream.
    pair.send(tasks(1)).await;
    let (status, body) = pair.peer_ended(wait).await;
    assert_eq!(status, "waiting");
    assert!(body.contains("after two hours"), "{body}");
    assert!(body.contains("server still running"), "{body}");
}

#[tokio::test(start_paused = true)]
async fn a_stop_leaves_the_wait_armed_for_the_next_turn() {
    let _clock = freeze_paused_clock();
    let mut pair = Pair::start(None).await;
    let wait = pair.peer_request("sleep 90 then report").await;
    pair.launch_background(wait).await;
    pair.send(tasks(0)).await;
    pair.send(message_start("sonnet")).await;
    pair.frame("message").await;
    let (viewer, _inbox) = mpsc::unbounded_channel();
    pair.app
        .ws_feature_senders
        .register(pair.child, viewer)
        .await;
    stop_session(&pair.app, Some(&pair.sessions), pair.child)
        .await
        .unwrap();
    pair.send(result_event()).await;
    assert_eq!(pair.frame("ended").await["reason"], "turn_interrupted");
    advance(Duration::from_secs(7201)).await;
    assert_eq!(pair.peer_wait(wait).await.0, "armed");
    pair.app
        .active_turns
        .begin_turn(pair.child, &pair.sessions)
        .await;
    pair.send(message_start("sonnet")).await;
    pair.finish("resumed with guidance").await;
    let body = "waiting for the background shell\n\n---\n\nresumed with guidance";
    assert_eq!(
        pair.peer_wait(wait).await,
        ("completed".into(), body.into())
    );
}

#[tokio::test]
async fn a_close_ends_the_wait_as_a_partial_update() {
    let mut pair = Pair::start(None).await;
    let wait = pair.peer_request("sleep 90 then report").await;
    pair.launch_background(wait).await;
    // The runtime's stream closes (the reader holds its only receiver).
    drop(std::mem::replace(&mut pair.events, mpsc::channel(1).0));
    let (status, body) = pair.peer_ended(wait).await;
    assert_eq!(status, "waiting");
    assert!(body.contains("runtime closed"), "{body}");
    assert!(body.contains("waiting for the background shell"), "{body}");
}
