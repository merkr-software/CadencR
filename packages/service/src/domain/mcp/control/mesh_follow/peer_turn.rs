//! The end of a turn other machines wait for (`mesh_peer_reply_waits`), seen
//! as the local reply waits see it (`reply_wait::TurnReplies`): the waits a
//! turn answers are fixed when it ends, so a prompt that comes later (one
//! that cuts a deferred answer short, say) keeps its wait for its own turn;
//! and each machine gets the answer a local requester gets, read through the
//! same transcript boundary.

use super::peer_waits::{settle, WITHDRAWN};
use crate::domain::mcp::state::McpControlContext;
use crate::error::AppError;

#[derive(Debug, sqlx::FromRow)]
struct Answerable {
    id: i64,
    /// The answer is what the agent wrote after this message: past the
    /// request, and past whatever it was busy with when it took it in.
    answers_after: i64,
    /// The message was withdrawn or dropped before the agent took it in (a
    /// Stop): it has no turn of its own.
    withdrawn: bool,
    /// The agent took the message in, or it was withdrawn (see above), or
    /// it was recorded before hand-overs were tracked.
    received: bool,
}

/// The armed waits of other machines a turn that just ended may answer, as
/// they stood when it ended. A message still on its way is not one of them.
#[derive(Debug, Default)]
pub(crate) struct PeerWaits(Vec<Answerable>);

impl PeerWaits {
    pub(crate) async fn capture(
        pool: &sqlx::SqlitePool,
        session_id: i64,
    ) -> Result<Self, AppError> {
        Ok(Self(
            sqlx::query_as(
                "SELECT w.id, MAX(w.request_message_id, COALESCE(m.received_through, 0))
                            AS answers_after,
                        COALESCE(m.delivery_state = 'delivery_failed', FALSE) AS withdrawn,
                        COALESCE(d.message_id IS NULL
                                 OR m.delivery_state IN ('received_agent', 'delivery_failed'),
                                 FALSE) AS received
                 FROM mesh_peer_reply_waits w
                 LEFT JOIN agent_message_dispatches d ON d.message_id = w.request_message_id
                 LEFT JOIN agent_messages m ON m.id = w.request_message_id
                 WHERE w.session_id = ? AND w.status = 'armed'
                   AND (d.message_id IS NULL
                        OR m.delivery_state IN ('received_agent', 'delivery_failed')
                        OR d.status NOT IN ('pending', 'dispatching'))
                 ORDER BY w.id",
            )
            .bind(session_id)
            .fetch_all(pool)
            .await?,
        ))
    }

    pub(crate) fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    /// The messages after which each wait's answer starts.
    pub(crate) fn answers_after(&self) -> impl Iterator<Item = i64> + '_ {
        self.0.iter().map(|wait| wait.answers_after)
    }

    /// End the waits this turn answers, then wake the machines following
    /// `session_id`. A turn answers a message the agent received; a failed
    /// turn also the ones handed over without a receipt (the failure took
    /// them). A withdrawn message's wait ends failed, whatever the turn did.
    /// `report` gives the status (`completed`, `waiting` or `failed`) and
    /// body of the answer written after a message (see `answers_after`).
    /// Every wait is tried even when one cannot be recorded; the first error
    /// is returned.
    pub(crate) async fn end(
        &self,
        state: &McpControlContext,
        session_id: i64,
        failed: bool,
        report: impl Fn(i64) -> (&'static str, String),
    ) -> Result<(), AppError> {
        let mut first_error = None;
        let mut ended = false;
        for wait in self.0.iter().filter(|wait| wait.received || failed) {
            let (status, body) = if wait.withdrawn {
                ("failed", WITHDRAWN.to_string())
            } else {
                report(wait.answers_after)
            };
            match settle(&state.write_pool, wait.id, status, &body).await {
                Ok(()) => ended = true,
                Err(error) => {
                    first_error.get_or_insert(error);
                }
            }
        }
        if ended {
            state.mesh.node.net().follow.bump(session_id);
        }
        first_error.map_or(Ok(()), Err)
    }
}

#[cfg(test)]
mod tests {
    use super::super::peer_waits::{arm, Waiter};
    use super::*;
    use crate::shared::migrate::{run_migrations, MigrationContext};

    const S1: &str = "11111111-1111-4111-8111-111111111111";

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
                    (2, 888, 'user', 'Next', 'user_message');",
        )
        .execute(&pool)
        .await
        .unwrap();
        McpControlContext::quiet(pool)
    }

    async fn arm_on(state: &McpControlContext, message: i64) -> i64 {
        let waiter = Waiter {
            node_id: "node-a",
            source_session_uuid: S1,
        };
        arm(&state.write_pool, waiter, 888, message).await.unwrap()
    }

    async fn ended(state: &McpControlContext, id: i64) -> (String, Option<String>) {
        sqlx::query_as("SELECT status, body FROM mesh_peer_reply_waits WHERE id = ?")
            .bind(id)
            .fetch_one(&state.read_pool)
            .await
            .unwrap()
    }

    /// A wait armed after the turn ended (the prompt that cut a deferred
    /// answer short) is not that turn's: it stays armed for its own turn.
    /// Each wait gets the answer to its own request.
    #[tokio::test]
    async fn a_turn_ends_only_the_waits_armed_when_it_ended() {
        let state = state().await;
        let brief = arm_on(&state, 1).await;
        let waits = PeerWaits::capture(&state.read_pool, 888).await.unwrap();
        let next = arm_on(&state, 2).await;

        waits
            .end(&state, 888, false, |request| {
                ("waiting", format!("partial answer to {request}"))
            })
            .await
            .unwrap();
        assert_eq!(
            ended(&state, brief).await,
            ("waiting".into(), Some("partial answer to 1".into()))
        );
        assert_eq!(ended(&state, next).await, ("armed".into(), None));
        // Ending it again changes nothing.
        waits
            .end(&state, 888, true, |_| ("failed", "late".into()))
            .await
            .unwrap();
        assert_eq!(ended(&state, brief).await.0, "waiting");
    }

    /// A message handed over without a receipt is answered only by a failed
    /// turn; nothing is captured while it is still on its way.
    #[tokio::test]
    async fn only_a_failed_turn_takes_an_unconfirmed_message() {
        let state = state().await;
        let unconfirmed = arm_on(&state, 1).await;
        sqlx::raw_sql(
            "INSERT INTO agent_message_dispatches (message_id, status) VALUES (1, 'dispatched'),
                                                                        (2, 'dispatching');",
        )
        .execute(&state.write_pool)
        .await
        .unwrap();
        let on_its_way = arm_on(&state, 2).await;
        let waits = PeerWaits::capture(&state.read_pool, 888).await.unwrap();
        assert_eq!(waits.0.len(), 1);

        waits
            .end(&state, 888, false, |_| ("completed", "done".into()))
            .await
            .unwrap();
        assert_eq!(ended(&state, unconfirmed).await.0, "armed");
        waits
            .end(&state, 888, true, |_| ("failed", "crashed".into()))
            .await
            .unwrap();
        assert_eq!(
            ended(&state, unconfirmed).await,
            ("failed".into(), Some("crashed".into()))
        );
        assert_eq!(ended(&state, on_its_way).await.0, "armed");
    }
}
