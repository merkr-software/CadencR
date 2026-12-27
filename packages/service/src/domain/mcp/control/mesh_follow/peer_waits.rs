//! Turn ends another machine waits for on a conversation of this one
//! (`mesh_peer_reply_waits`): armed with the message that machine hands over
//! or sends awaiting a reply, ended with the turn that answers it
//! ([`super::peer_turn`]) or when its message never reaches the agent, and
//! read back by its follow requests in the order they ended (`reply_seq`).

use sqlx::SqliteConnection;

use super::reply_page;
use crate::domain::mcp::state::McpControlContext;
use crate::domain::mesh::follow_wire::PeerReply;
use crate::error::AppError;

/// The conversation of another machine that waits: its machine and its own
/// session uuid there.
#[derive(Clone, Copy)]
pub(crate) struct Waiter<'a> {
    pub node_id: &'a str,
    pub source_session_uuid: &'a str,
}

/// Arm the wait of `waiter` on that message; the one armed already when the
/// message is sent again. Outside tests a wait is armed only with its
/// message ([`arm_in`]), so a stop never leaves one without the other.
#[cfg(test)]
pub(crate) async fn arm(
    pool: &sqlx::SqlitePool,
    waiter: Waiter<'_>,
    session_id: i64,
    request_message_id: i64,
) -> Result<i64, AppError> {
    let mut connection = pool.acquire().await?;
    let wait = Armed {
        session_id,
        request_message_id,
        deliver_reply: true,
    };
    arm_in(&mut connection, waiter, wait).await
}

/// A wait to arm: the turn of `session_id` that answers its message.
pub(super) struct Armed {
    pub(super) session_id: i64,
    pub(super) request_message_id: i64,
    /// Its end goes back as a reply; otherwise it only keeps the turn
    /// followed, and follow requests never carry it.
    pub(super) deliver_reply: bool,
}

/// Arm the wait of `waiter` on that message, in the caller's transaction
/// (the one that records the message); the one armed already when the
/// message is sent again.
pub(super) async fn arm_in(
    connection: &mut SqliteConnection,
    waiter: Waiter<'_>,
    wait: Armed,
) -> Result<i64, AppError> {
    Ok(sqlx::query_scalar(
        "INSERT INTO mesh_peer_reply_waits
             (node_id, source_session_uuid, session_id, request_message_id, deliver_reply)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (node_id, request_message_id) DO UPDATE SET node_id = excluded.node_id
         RETURNING id",
    )
    .bind(waiter.node_id)
    .bind(waiter.source_session_uuid)
    .bind(wait.session_id)
    .bind(wait.request_message_id)
    .bind(wait.deliver_reply)
    .fetch_one(connection)
    .await?)
}

/// Why a prompt withdrawn before the agent took it in has no turn end.
pub(super) const WITHDRAWN: &str =
    "The prompt did not reach the agent: it was withdrawn or dropped first.";

/// End the armed wait `id` as failed (its prompt never reached the agent).
pub(crate) async fn fail(
    state: &McpControlContext,
    session_id: i64,
    id: i64,
    reason: &str,
) -> Result<(), AppError> {
    settle(&state.write_pool, id, "failed", reason).await?;
    state.mesh.node.net().follow.bump(session_id);
    Ok(())
}

/// End the armed wait `id`, placing it after every wait ended before it: the
/// follow cursor counts ends, so one armed early and ended late is not
/// skipped. One statement, so no other end takes the same place. The place
/// also comes after every wait id ever issued (`sqlite_sequence`): cursors
/// followers hold from before ends were placed are wait ids, and a wait the
/// migration dropped may have been the latest one they have.
pub(super) async fn settle(
    pool: &sqlx::SqlitePool,
    id: i64,
    status: &str,
    body: &str,
) -> Result<(), AppError> {
    sqlx::query(
        "UPDATE mesh_peer_reply_waits
         SET status = ?, body = ?, ended_at = datetime('now'),
             reply_seq = MAX(
                 (SELECT COALESCE(MAX(reply_seq), 0) FROM mesh_peer_reply_waits
                  WHERE reply_seq IS NOT NULL),
                 (SELECT COALESCE(MAX(seq), 0) FROM sqlite_sequence
                  WHERE name = 'mesh_peer_reply_waits')) + 1
         WHERE id = ? AND status = 'armed'",
    )
    .bind(status)
    .bind(body)
    .bind(id)
    .execute(pool)
    .await?;
    Ok(())
}

/// Turn ends for one answer, and whether more wait past them.
pub(super) struct RepliesPage {
    pub(super) replies: Vec<PeerReply>,
    pub(super) more: bool,
}

/// The waits of `waiter` on `session_id` that ended after `after` and
/// deliver a reply, oldest first, as many as one answer carries ([`reply_page`]). Only the end of a
/// body is read, as much as an answer could carry; its full size in
/// characters says how much of its start was left. One row more is read,
/// to tell whether any are left for the next answer.
pub(super) async fn ended_after(
    pool: &sqlx::SqlitePool,
    session_id: i64,
    waiter: Waiter<'_>,
    after: i64,
) -> Result<RepliesPage, AppError> {
    let rows: Vec<(i64, String, Option<String>, Option<i64>)> = sqlx::query_as(
        "SELECT reply_seq, status, substr(body, -?), length(body)
         FROM mesh_peer_reply_waits
         WHERE session_id = ? AND node_id = ? AND source_session_uuid = ?
           AND reply_seq > ? AND deliver_reply = 1
         ORDER BY reply_seq LIMIT ?",
    )
    .bind(reply_page::BODY_CHARS_READ)
    .bind(session_id)
    .bind(waiter.node_id)
    .bind(waiter.source_session_uuid)
    .bind(after)
    .bind(reply_page::ROWS_READ + 1)
    .fetch_all(pool)
    .await?;
    let read = rows.len();
    let rows = rows.into_iter().take(reply_page::ROWS_READ as usize);
    let replies = reply_page::page(rows.map(|(id, status, body, chars)| {
        let body = body.unwrap_or_default();
        let total = chars.map_or(0, |c| usize::try_from(c).unwrap_or(usize::MAX));
        (PeerReply { id, status, body }, total)
    }));
    Ok(RepliesPage {
        more: read > replies.len(),
        replies,
    })
}

/// What the waits of `waiter` on `session_id` say about its last turn:
/// whether one is still armed, and how the latest ended one ended (its place).
pub(super) async fn last_outcome(
    pool: &sqlx::SqlitePool,
    session_id: i64,
    waiter: Waiter<'_>,
) -> Result<(bool, Option<(i64, String)>), AppError> {
    let armed: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM mesh_peer_reply_waits
         WHERE session_id = ? AND node_id = ? AND source_session_uuid = ?
           AND status = 'armed')",
    )
    .bind(session_id)
    .bind(waiter.node_id)
    .bind(waiter.source_session_uuid)
    .fetch_one(pool)
    .await?;
    let ended: Option<(i64, String)> = sqlx::query_as(
        "SELECT reply_seq, status FROM mesh_peer_reply_waits
         WHERE session_id = ? AND node_id = ? AND source_session_uuid = ?
           AND reply_seq IS NOT NULL
         ORDER BY reply_seq DESC LIMIT 1",
    )
    .bind(session_id)
    .bind(waiter.node_id)
    .bind(waiter.source_session_uuid)
    .fetch_optional(pool)
    .await?;
    Ok((armed, ended))
}

#[cfg(test)]
mod tests {
    use super::super::peer_turn::PeerWaits;
    use super::*;
    use crate::shared::migrate::{run_migrations, MigrationContext};

    async fn state() -> McpControlContext {
        let pool = sqlx::SqlitePool::connect("sqlite::memory:").await.unwrap();
        run_migrations(&MigrationContext::pool_only(&pool))
            .await
            .unwrap();
        sqlx::raw_sql(
            "INSERT INTO projects (id, name, path) VALUES (7, 'P', '/tmp/p');
             INSERT INTO features (id, project_id, title, status, type)
             VALUES (43, 7, 'Child', 'active', 'ws-session');
             INSERT INTO agent_sessions (id, feature_id, agent_type, status)
             VALUES (888, 43, 'session', 'running');
             INSERT INTO agent_messages (id, session_id, role, content, message_type)
             VALUES (1, 888, 'user', 'Brief', 'user_message'),
                    (2, 888, 'user', 'Again', 'user_message'),
                    (3, 888, 'assistant', 'Done: tests pass', 'text');",
        )
        .execute(&pool)
        .await
        .unwrap();
        McpControlContext::quiet(pool)
    }

    /// The turn running on 888 ends: completed with its text, or failed.
    async fn end_turn(state: &McpControlContext, failed: Option<&str>) {
        let waits = PeerWaits::capture(&state.read_pool, 888).await.unwrap();
        let report = |_| match failed {
            Some(reason) => ("failed", reason.to_string()),
            None => ("completed", "Done: tests pass".to_string()),
        };
        waits
            .end(state, 888, failed.is_some(), report)
            .await
            .unwrap();
    }

    const S1: &str = "11111111-1111-4111-8111-111111111111";
    const S2: &str = "22222222-2222-4222-8222-222222222222";

    fn from(node_id: &'static str, source_session_uuid: &'static str) -> Waiter<'static> {
        Waiter {
            node_id,
            source_session_uuid,
        }
    }

    async fn replies(state: &McpControlContext, after: i64) -> Vec<(i64, String)> {
        ended_after(&state.read_pool, 888, from("node-a", S1), after)
            .await
            .unwrap()
            .replies
            .into_iter()
            .map(|reply| (reply.id, reply.status))
            .collect()
    }

    async fn status(state: &McpControlContext, id: i64) -> String {
        sqlx::query_scalar("SELECT status FROM mesh_peer_reply_waits WHERE id = ?")
            .bind(id)
            .fetch_one(&state.read_pool)
            .await
            .unwrap()
    }

    /// The message's hand-over, as `agent_message_dispatches` records it.
    async fn handed_over(
        state: &McpControlContext,
        message_id: i64,
        dispatch: &str,
        received: bool,
    ) {
        sqlx::query(
            "INSERT INTO agent_message_dispatches (message_id, status) VALUES (?, ?)
             ON CONFLICT (message_id) DO UPDATE SET status = excluded.status",
        )
        .bind(message_id)
        .bind(dispatch)
        .execute(&state.write_pool)
        .await
        .unwrap();
        sqlx::query("UPDATE agent_messages SET delivery_state = ? WHERE id = ?")
            .bind(received.then_some("received_agent"))
            .bind(message_id)
            .execute(&state.write_pool)
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn a_turn_end_settles_each_armed_wait_once() {
        let state = state().await;
        let first = arm(&state.write_pool, from("node-a", S1), 888, 1)
            .await
            .unwrap();
        assert_eq!(
            arm(&state.write_pool, from("node-a", S1), 888, 1)
                .await
                .unwrap(),
            first,
            "a message sent again shares its wait"
        );
        assert_eq!(
            last_outcome(&state.read_pool, 888, from("node-a", S1))
                .await
                .unwrap(),
            (true, None)
        );

        end_turn(&state, None).await;
        let ended = ended_after(&state.read_pool, 888, from("node-a", S1), 0)
            .await
            .unwrap()
            .replies;
        assert_eq!(
            ended,
            [PeerReply {
                // Its place comes after every wait id issued: the retry's
                // insert took id 2 before it found the wait.
                id: 3,
                status: "completed".into(),
                body: "Done: tests pass".into()
            }]
        );
        // A later failure leaves the ended wait as it was.
        end_turn(&state, Some("crashed")).await;
        assert_eq!(replies(&state, 0).await, [(3, "completed".into())]);
        assert!(replies(&state, 3).await.is_empty());
        // Another machine's waits, and another conversation's, are their own.
        assert!(ended_after(&state.read_pool, 888, from("node-b", S1), 0)
            .await
            .unwrap()
            .replies
            .is_empty());
        assert!(ended_after(&state.read_pool, 888, from("node-a", S2), 0)
            .await
            .unwrap()
            .replies
            .is_empty());

        arm(&state.write_pool, from("node-a", S1), 888, 2)
            .await
            .unwrap();
        end_turn(&state, Some("crashed")).await;
        assert_eq!(
            last_outcome(&state.read_pool, 888, from("node-a", S1))
                .await
                .unwrap(),
            (false, Some((4, "failed".into())))
        );
    }

    /// The cursor counts ends: a wait armed first and ended last comes after
    /// the one the follower already has.
    #[tokio::test]
    async fn a_long_body_travels_with_its_end() {
        let state = state().await;
        let id = arm(&state.write_pool, from("node-a", S1), 888, 1)
            .await
            .unwrap();
        let body = format!("{}LATEST-WORD", "é".repeat(200_000));
        settle(&state.write_pool, id, "completed", &body)
            .await
            .unwrap();
        let ended = ended_after(&state.read_pool, 888, from("node-a", S1), 0)
            .await
            .unwrap()
            .replies;
        let (marker, kept) = ended[0].body.split_once(")\n\n").unwrap();
        let omitted = 200_000 + "LATEST-WORD".len() - kept.chars().count();
        assert_eq!(
            marker,
            format!("… ({omitted} earlier characters omitted; read the session for the full text")
        );
        assert!(kept.ends_with("éLATEST-WORD"));
    }

    #[tokio::test]
    async fn a_wait_ended_late_is_not_skipped() {
        let state = state().await;
        arm(&state.write_pool, from("node-a", S1), 888, 1)
            .await
            .unwrap();
        let second = arm(&state.write_pool, from("node-a", S1), 888, 2)
            .await
            .unwrap();
        fail(&state, 888, second, "not delivered").await.unwrap();
        assert_eq!(replies(&state, 0).await, [(3, "failed".into())]);

        end_turn(&state, None).await;
        assert_eq!(replies(&state, 3).await, [(4, "completed".into())]);
    }

    /// A turn ends the waits whose message the agent received; a failed one
    /// also those handed over without a receipt. One still on its way waits.
    #[tokio::test]
    async fn a_turn_ends_only_the_waits_it_answers() {
        let state = state().await;
        let on_its_way = arm(&state.write_pool, from("node-a", S1), 888, 1)
            .await
            .unwrap();
        handed_over(&state, 1, "dispatching", false).await;
        let unconfirmed = arm(&state.write_pool, from("node-a", S1), 888, 2)
            .await
            .unwrap();
        handed_over(&state, 2, "dispatched", false).await;

        // The turn running when they arrived ends: neither reached the agent.
        end_turn(&state, None).await;
        assert_eq!(status(&state, on_its_way).await, "armed");
        assert_eq!(status(&state, unconfirmed).await, "armed");

        // The agent takes the first in; the turn that answers it ends.
        handed_over(&state, 1, "dispatched", true).await;
        end_turn(&state, None).await;
        assert_eq!(status(&state, on_its_way).await, "completed");
        assert_eq!(status(&state, unconfirmed).await, "armed");

        // A failed turn takes the unconfirmed one with it, not one on its way.
        let later = arm(&state.write_pool, from("node-a", S1), 888, 3)
            .await
            .unwrap();
        handed_over(&state, 3, "pending", false).await;
        end_turn(&state, Some("crashed")).await;
        assert_eq!(status(&state, unconfirmed).await, "failed");
        assert_eq!(status(&state, later).await, "armed");
    }

    /// A message a Stop withdrew before the agent took it in has no turn of
    /// its own: the next turn end ends its wait as failed, even when the Stop
    /// came while its hand-over was still running.
    #[tokio::test]
    async fn a_withdrawn_message_ends_its_wait_as_failed() {
        let state = state().await;
        let withdrawn = arm(&state.write_pool, from("node-a", S1), 888, 1)
            .await
            .unwrap();
        handed_over(&state, 1, "dispatching", false).await;
        sqlx::query("UPDATE agent_messages SET delivery_state = 'delivery_failed' WHERE id = 1")
            .execute(&state.write_pool)
            .await
            .unwrap();

        end_turn(&state, None).await;
        let ended = ended_after(&state.read_pool, 888, from("node-a", S1), 0)
            .await
            .unwrap()
            .replies;
        assert_eq!(status(&state, withdrawn).await, "failed");
        assert_eq!(ended.len(), 1);
        assert_eq!(ended[0].body, WITHDRAWN);
    }

    /// A message sent with `reply: none` keeps its turn followed, but its end
    /// never travels as a reply, even after one that asked for its reply.
    #[tokio::test]
    async fn a_wait_armed_without_reply_never_comes_back() {
        let state = state().await;
        arm(&state.write_pool, from("node-a", S1), 888, 1)
            .await
            .unwrap();
        fail(&state, 888, 1, "not delivered").await.unwrap();
        let mut connection = state.write_pool.acquire().await.unwrap();
        let silent = Armed {
            session_id: 888,
            request_message_id: 2,
            deliver_reply: false,
        };
        let silent = arm_in(&mut connection, from("node-a", S1), silent)
            .await
            .unwrap();
        drop(connection);
        // Armed, it keeps the turn followed.
        let (armed, _) = last_outcome(&state.read_pool, 888, from("node-a", S1))
            .await
            .unwrap();
        assert!(armed);
        fail(&state, 888, silent, "not delivered").await.unwrap();
        assert_eq!(status(&state, silent).await, "failed");
        assert_eq!(replies(&state, 0).await, [(2, "failed".into())]);
    }

    /// Places come after every wait id issued: a follower's cursor from
    /// before ends were placed (a wait id) never hides a later end.
    #[tokio::test]
    async fn an_end_is_placed_after_every_wait_id() {
        let state = state().await;
        sqlx::query("INSERT INTO sqlite_sequence (name, seq) VALUES ('mesh_peer_reply_waits', 40)")
            .execute(&state.write_pool)
            .await
            .unwrap();
        let wait = arm(&state.write_pool, from("node-a", S1), 888, 1)
            .await
            .unwrap();
        assert_eq!(wait, 41);
        fail(&state, 888, wait, "not delivered").await.unwrap();
        assert_eq!(replies(&state, 41).await, [(42, "failed".into())]);
    }
}
