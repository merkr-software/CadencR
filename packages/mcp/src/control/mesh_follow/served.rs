//! `POST /api/mesh/sessions/{session_uuid}/follow` on the machine that runs
//! the conversation: its state, pending gates and the turn ends the calling
//! machine waits for. A long poll: with the `version` the caller holds, the
//! answer waits (at most [`FOLLOW_WAIT_MAX_MS`]) until something changes.

use std::time::Duration;

use tokio::sync::broadcast::error::RecvError;

use super::accept::spawned_by_node;
use super::peer_waits::{self, Waiter};
use crate::error::AppError;
use crate::shared::cross_machine_id::{require_canonical_uuid, session_by_uuid, session_not_found};
use crate::state::McpControlContext;
use cadencr_mesh::follow_wire::{
    FollowRequest, FollowSnapshot, FollowState, PeerGate, PeerReply, FOLLOW_WAIT_MAX_MS,
};

#[derive(sqlx::FromRow)]
struct Followed {
    session_id: i64,
    feature_id: i64,
    status: String,
    conversation_uuid: String,
    title: String,
    feature_status: String,
}

pub(crate) async fn follow_session(
    state: &McpControlContext,
    from_node: &str,
    session_uuid: &str,
    request: FollowRequest,
) -> Result<FollowSnapshot, AppError> {
    require_canonical_uuid(&request.source_session_uuid, "source_session_uuid")?;
    let (session_id, _) = session_by_uuid(&state.read_pool, session_uuid).await?;
    let waiter = Waiter {
        node_id: from_node,
        source_session_uuid: &request.source_session_uuid,
    };
    let wait = Duration::from_millis(request.wait_ms.min(FOLLOW_WAIT_MAX_MS));
    let deadline = tokio::time::Instant::now() + wait;
    // Subscribed before reading, so a change made meanwhile still wakes it.
    let mut statuses = state.conversations.session_status_tx.subscribe();
    let mut bumps = state.mesh.node.net().follow.subscribe_bumps();
    loop {
        let snapshot = snapshot(state, waiter, session_uuid, &request).await?;
        if request.version.as_deref() != Some(snapshot.version.as_str())
            || tokio::time::Instant::now() >= deadline
        {
            return Ok(snapshot);
        }
        tokio::select! {
            () = tokio::time::sleep_until(deadline) => {}
            () = changed_status(&mut statuses, session_id) => {}
            () = bumped(&mut bumps, session_id) => {}
        }
    }
}

async fn changed_status(
    rx: &mut tokio::sync::broadcast::Receiver<
        cadencr_conversations::session_status::SessionStatusEvent,
    >,
    session_id: i64,
) {
    loop {
        match rx.recv().await {
            Ok(event) if event.session_id != session_id => {}
            // A lag may have hidden this session's change: look again.
            Ok(_) | Err(RecvError::Lagged(_)) => return,
            Err(RecvError::Closed) => std::future::pending().await,
        }
    }
}

async fn bumped(rx: &mut tokio::sync::broadcast::Receiver<i64>, session_id: i64) {
    loop {
        match rx.recv().await {
            Ok(bumped) if bumped != session_id => {}
            Ok(_) | Err(RecvError::Lagged(_)) => return,
            Err(RecvError::Closed) => std::future::pending().await,
        }
    }
}

async fn load(state: &McpControlContext, session_uuid: &str) -> Result<Followed, AppError> {
    sqlx::query_as(
        "SELECT s.id AS session_id, s.feature_id, s.status, f.uuid AS conversation_uuid, f.title,
                f.status AS feature_status
         FROM agent_sessions s JOIN features f ON f.id = s.feature_id
         WHERE s.uuid = ?",
    )
    .bind(session_uuid)
    .fetch_optional(&state.read_pool)
    .await?
    .ok_or_else(|| session_not_found(session_uuid))
}

/// The conversation as `waiter` sees it now.
async fn snapshot(
    state: &McpControlContext,
    waiter: Waiter<'_>,
    session_uuid: &str,
    request: &FollowRequest,
) -> Result<FollowSnapshot, AppError> {
    let followed = load(state, session_uuid).await?;
    let session_id = followed.session_id;
    let can_see_gates =
        spawned_by_node(&state.read_pool, waiter.node_id, followed.feature_id).await?;
    let gates: Vec<PeerGate> = if can_see_gates {
        state
            .conversations
            .pending_gates
            .ensure_loaded(&state.read_pool, session_id)
            .await?;
        state
            .conversations
            .pending_gates
            .pending_all(session_id)
            .await
            .into_iter()
            .map(|gate| PeerGate {
                request_id: gate.request_id,
                kind: gate.kind.as_str().to_string(),
                payload: gate.payload,
            })
            .collect()
    } else {
        Vec::new()
    };
    let (armed, last_ended) =
        peer_waits::last_outcome(&state.read_pool, session_id, waiter).await?;
    let busy =
        followed.status == "running" || state.conversations.session_status_tx.is_busy(session_id);
    let last_failed = last_ended
        .as_ref()
        .is_some_and(|(_, status)| understood(status, request.waiting_replies) == "failed");
    let follow_state = derive_state(
        !gates.is_empty(),
        busy || armed,
        last_failed || followed.status == "error",
    );
    let page = peer_waits::ended_after(&state.read_pool, session_id, waiter, request.replies_after)
        .await?;
    let replies: Vec<PeerReply> = page
        .replies
        .into_iter()
        .map(|reply| as_understood(reply, request.waiting_replies))
        .collect();
    let archived = followed.feature_status == "archived";
    // A backlog comes one answer at a time: each answer's version names the
    // last turn end it carries, so the next one (asked with that version,
    // past those turn ends) differs and answers at once.
    let last_reply = replies
        .last()
        .map(|reply| reply.id)
        .or(last_ended.map(|(id, _)| id));
    let version = version(follow_state, archived, &gates, last_reply);
    Ok(FollowSnapshot {
        session_uuid: session_uuid.to_string(),
        conversation_uuid: followed.conversation_uuid,
        title: followed.title,
        state: follow_state,
        archived,
        gates,
        replies,
        more_replies: page.more,
        version,
    })
}

/// A partial update (`waiting`) reaches a follower that predates it as the
/// failure it used to get (its reply and the state it shows), with the same
/// body: why no further reply comes, then the partial text.
fn understood(status: &str, waiting_replies: bool) -> &str {
    if status == "waiting" && !waiting_replies {
        "failed"
    } else {
        status
    }
}

fn as_understood(reply: PeerReply, waiting_replies: bool) -> PeerReply {
    PeerReply {
        status: understood(&reply.status, waiting_replies).to_string(),
        ..reply
    }
}

fn derive_state(gated: bool, working: bool, failed: bool) -> FollowState {
    if gated {
        FollowState::Waiting
    } else if working {
        FollowState::Running
    } else if failed {
        FollowState::Failed
    } else {
        FollowState::Done
    }
}

/// Everything a follower acts on, in one comparable string.
fn version(
    state: FollowState,
    archived: bool,
    gates: &[PeerGate],
    last_reply: Option<i64>,
) -> String {
    let gates: Vec<&str> = gates.iter().map(|gate| gate.request_id.as_str()).collect();
    format!(
        "{}|{archived}|{}|{}",
        state.as_str(),
        gates.join(","),
        last_reply.unwrap_or(0)
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_gate_outranks_a_working_turn_and_a_failure_shows_once_idle() {
        assert_eq!(derive_state(true, true, true), FollowState::Waiting);
        assert_eq!(derive_state(false, true, true), FollowState::Running);
        assert_eq!(derive_state(false, false, true), FollowState::Failed);
        assert_eq!(derive_state(false, false, false), FollowState::Done);
    }

    #[test]
    fn only_a_follower_that_understands_partial_updates_gets_them() {
        let reply = |status: &str| PeerReply {
            id: 4,
            status: status.into(),
            body: "Still waiting. This is a partial update.".into(),
        };
        assert_eq!(as_understood(reply("waiting"), true), reply("waiting"));
        assert_eq!(as_understood(reply("waiting"), false), reply("failed"));
        assert_eq!(as_understood(reply("completed"), false), reply("completed"));
    }

    #[test]
    fn the_version_moves_with_gates_replies_and_state() {
        let gate = |id: &str| PeerGate {
            request_id: id.into(),
            kind: "permission".into(),
            payload: serde_json::Value::Null,
        };
        let base = version(FollowState::Running, false, &[], None);
        assert_ne!(
            base,
            version(FollowState::Running, false, &[gate("g1")], None)
        );
        assert_ne!(base, version(FollowState::Running, false, &[], Some(4)));
        assert_ne!(base, version(FollowState::Done, false, &[], None));
        assert_ne!(base, version(FollowState::Running, true, &[], None));
        assert_eq!(base, version(FollowState::Running, false, &[], None));
    }
}
