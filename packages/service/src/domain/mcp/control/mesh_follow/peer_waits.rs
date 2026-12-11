//! Turn ends another machine waits for on a conversation of this one
//! (`mesh_peer_reply_waits`): armed when that machine hands over a brief or
//! sends a message awaiting a reply, ended by the same turn-end hook as
//! local reply waits, and read back by its follow requests.

use crate::app_state::AppState;
use crate::domain::mcp::message_queries::latest_assistant_text_through;
use crate::domain::mesh::follow_wire::PeerReply;
use crate::error::AppError;

/// The conversation of another machine that waits: its machine and its own
/// session uuid there.
#[derive(Clone, Copy)]
pub(crate) struct Waiter<'a> {
    pub node_id: &'a str,
    pub source_session_uuid: &'a str,
}

/// How a turn another machine waits for ended.
pub(crate) enum PeerTurnEnd<'a> {
    Completed,
    Failed(&'a str),
}

pub(crate) async fn arm(
    pool: &sqlx::SqlitePool,
    waiter: Waiter<'_>,
    session_id: i64,
    request_message_id: i64,
) -> Result<i64, AppError> {
    Ok(sqlx::query_scalar(
        "INSERT INTO mesh_peer_reply_waits
             (node_id, source_session_uuid, session_id, request_message_id)
         VALUES (?, ?, ?, ?) RETURNING id",
    )
    .bind(waiter.node_id)
    .bind(waiter.source_session_uuid)
    .bind(session_id)
    .bind(request_message_id)
    .fetch_one(pool)
    .await?)
}

/// Whether another machine waits for a turn end of `session_id`.
pub(crate) async fn any_armed(pool: &sqlx::SqlitePool, session_id: i64) -> Result<bool, AppError> {
    Ok(sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM mesh_peer_reply_waits WHERE session_id = ? AND status = 'armed')",
    )
    .bind(session_id)
    .fetch_one(pool)
    .await?)
}

/// Record the end of every armed wait on `session_id`, then wake the
/// machines following it.
pub(crate) async fn end_turn(
    state: &AppState,
    session_id: i64,
    end: PeerTurnEnd<'_>,
) -> Result<(), AppError> {
    let armed: Vec<(i64, i64)> = sqlx::query_as(
        "SELECT id, request_message_id FROM mesh_peer_reply_waits
         WHERE session_id = ? AND status = 'armed' ORDER BY id",
    )
    .bind(session_id)
    .fetch_all(&state.read_pool)
    .await?;
    if armed.is_empty() {
        return Ok(());
    }
    for (id, request_message_id) in armed {
        let (status, body) = match end {
            PeerTurnEnd::Failed(reason) => ("failed", reason.to_string()),
            PeerTurnEnd::Completed => {
                match latest_text_after(&state.read_pool, session_id, request_message_id).await? {
                    Some(text) => ("completed", text),
                    None => (
                        "failed",
                        "The session completed without a final assistant text response."
                            .to_string(),
                    ),
                }
            }
        };
        sqlx::query(
            "UPDATE mesh_peer_reply_waits
             SET status = ?, body = ?, ended_at = datetime('now')
             WHERE id = ? AND status = 'armed'",
        )
        .bind(status)
        .bind(body)
        .bind(id)
        .execute(&state.write_pool)
        .await?;
    }
    state.mesh.net().follow.bump(session_id);
    Ok(())
}

/// End the armed wait `id` as failed (its prompt never reached the agent).
pub(crate) async fn fail(
    state: &AppState,
    session_id: i64,
    id: i64,
    reason: &str,
) -> Result<(), AppError> {
    sqlx::query(
        "UPDATE mesh_peer_reply_waits
         SET status = 'failed', body = ?, ended_at = datetime('now')
         WHERE id = ? AND status = 'armed'",
    )
    .bind(reason)
    .bind(id)
    .execute(&state.write_pool)
    .await?;
    state.mesh.net().follow.bump(session_id);
    Ok(())
}

/// The waits of `waiter` on `session_id` that ended after `after`.
pub(super) async fn ended_after(
    pool: &sqlx::SqlitePool,
    session_id: i64,
    waiter: Waiter<'_>,
    after: i64,
) -> Result<Vec<PeerReply>, AppError> {
    let rows: Vec<(i64, String, Option<String>)> = sqlx::query_as(
        "SELECT id, status, body FROM mesh_peer_reply_waits
         WHERE session_id = ? AND node_id = ? AND source_session_uuid = ?
           AND id > ? AND status != 'armed'
         ORDER BY id",
    )
    .bind(session_id)
    .bind(waiter.node_id)
    .bind(waiter.source_session_uuid)
    .bind(after)
    .fetch_all(pool)
    .await?;
    Ok(rows
        .into_iter()
        .map(|(id, status, body)| PeerReply {
            id,
            status,
            body: body.unwrap_or_default(),
        })
        .collect())
}

/// What the waits of `waiter` on `session_id` say about its last turn:
/// whether one is still armed, and how the latest ended one ended.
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
        "SELECT id, status FROM mesh_peer_reply_waits
         WHERE session_id = ? AND node_id = ? AND source_session_uuid = ?
           AND status != 'armed'
         ORDER BY id DESC LIMIT 1",
    )
    .bind(session_id)
    .bind(waiter.node_id)
    .bind(waiter.source_session_uuid)
    .fetch_optional(pool)
    .await?;
    Ok((armed, ended))
}

/// The newest top-level assistant text after `after`, as local replies read it.
async fn latest_text_after(
    pool: &sqlx::SqlitePool,
    session_id: i64,
    after: i64,
) -> Result<Option<String>, sqlx::Error> {
    Ok(latest_assistant_text_through(pool, session_id, i64::MAX)
        .await?
        .filter(|(id, _)| *id > after)
        .map(|(_, text)| text))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shared::migrate::{run_migrations, MigrationContext};

    async fn state() -> AppState {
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
                    (2, 888, 'assistant', 'Done: tests pass', 'text');",
        )
        .execute(&pool)
        .await
        .unwrap();
        AppState::with_pool(pool)
    }

    const S1: &str = "11111111-1111-4111-8111-111111111111";
    const S2: &str = "22222222-2222-4222-8222-222222222222";

    fn from(node_id: &'static str, source_session_uuid: &'static str) -> Waiter<'static> {
        Waiter {
            node_id,
            source_session_uuid,
        }
    }

    #[tokio::test]
    async fn a_turn_end_settles_each_armed_wait_once() {
        let state = state().await;
        let first = arm(&state.write_pool, from("node-a", S1), 888, 1)
            .await
            .unwrap();
        assert_eq!(
            last_outcome(&state.read_pool, 888, from("node-a", S1))
                .await
                .unwrap(),
            (true, None)
        );

        end_turn(&state, 888, PeerTurnEnd::Completed).await.unwrap();
        let replies = ended_after(&state.read_pool, 888, from("node-a", S1), 0)
            .await
            .unwrap();
        assert_eq!(
            replies,
            [PeerReply {
                id: first,
                status: "completed".into(),
                body: "Done: tests pass".into()
            }]
        );
        // A later failure leaves the ended wait as it was.
        end_turn(&state, 888, PeerTurnEnd::Failed("crashed"))
            .await
            .unwrap();
        let again = ended_after(&state.read_pool, 888, from("node-a", S1), 0)
            .await
            .unwrap();
        assert_eq!(again, replies);
        assert!(
            ended_after(&state.read_pool, 888, from("node-a", S1), first)
                .await
                .unwrap()
                .is_empty()
        );
        // Another machine's waits, and another conversation's, are their own.
        assert!(ended_after(&state.read_pool, 888, from("node-b", S1), 0)
            .await
            .unwrap()
            .is_empty());
        assert!(ended_after(&state.read_pool, 888, from("node-a", S2), 0)
            .await
            .unwrap()
            .is_empty());

        let second = arm(&state.write_pool, from("node-a", S1), 888, 2)
            .await
            .unwrap();
        end_turn(&state, 888, PeerTurnEnd::Failed("crashed"))
            .await
            .unwrap();
        assert_eq!(
            last_outcome(&state.read_pool, 888, from("node-a", S1))
                .await
                .unwrap(),
            (false, Some((second, "failed".into())))
        );
    }
}
