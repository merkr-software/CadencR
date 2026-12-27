//! The loop that follows one conversation on another machine: a long poll
//! of its follow route, each answer applied here (new gates and turn ends
//! delivered to the agent, the state clients show recorded). One loop per
//! follow in this process; after a restart, [`resume_all`] starts them again
//! and the recorded deliveries keep anything from arriving twice. Like a
//! local child's link, a follow lasts until either conversation is archived
//! or gone; an idle one costs one long poll a minute.

use std::time::Duration;

use axum::http::StatusCode;
use tokio::sync::broadcast;

use super::deliver::{self, Delivered, Origin, Target};
use super::follows::{self, FollowRow, FollowWants};
use crate::domain::mcp::control::scope::SessionScope;
use crate::domain::mcp::state::McpControlContext;
use crate::domain::mesh::follow_wire::{
    follow_path, FollowRequest, FollowSnapshot, FOLLOW_WAIT_MAX_MS,
};
use crate::domain::mesh::peer_api::PeerApi;
use crate::error::AppError;

const FIRST_RETRY: Duration = Duration::from_secs(2);
const LAST_RETRY: Duration = Duration::from_secs(60);
/// The follow request's own wait, plus room for the answer.
const POLL_TIMEOUT: Duration = Duration::from_millis(FOLLOW_WAIT_MAX_MS + 10_000);

/// Follow `session_uuid` on `node_id` from conversation `source` (or ask
/// more of its follow and reopen it), and tell clients.
pub(in crate::domain::mcp::control) async fn begin(
    state: &McpControlContext,
    source: &SessionScope,
    node_id: &str,
    session_uuid: &str,
    wants: FollowWants,
) -> Result<(), AppError> {
    let id = follows::upsert(
        &state.write_pool,
        source.session_id,
        node_id,
        session_uuid,
        wants,
    )
    .await?;
    start(state, id);
    state.mesh.node.net().follow.changed(source.feature_id);
    Ok(())
}

/// Start the loop of follow `id`; when one runs already, wake it from a
/// retry backoff so a new request is not left waiting on it.
fn start(state: &McpControlContext, id: i64) {
    if !state.mesh.node.net().follow.claim(id) {
        state.mesh.node.net().follow.nudge(id);
        return;
    }
    let state = state.clone();
    tokio::spawn(async move {
        loop {
            run(&state, id).await;
            state.mesh.node.net().follow.release(id);
            // Reopened while this loop stopped: that start found it claimed.
            if !reopened(&state, id).await || !state.mesh.node.net().follow.claim(id) {
                return;
            }
        }
    });
}

async fn reopened(state: &McpControlContext, id: i64) -> bool {
    match follows::load(&state.read_pool, id).await {
        Ok(row) => row.is_some_and(|row| row.ended_at.is_none() && !row.source_archived),
        // Run again: its first step reads the row too, and reports the
        // failure on the follow while it retries.
        Err(_) => true,
    }
}

/// Start every follow still open, at service startup.
pub async fn resume_all(state: &McpControlContext) -> Result<usize, AppError> {
    let ids = follows::open_ids(&state.read_pool).await?;
    for id in &ids {
        start(state, *id);
    }
    Ok(ids.len())
}

enum Step {
    Continue(Option<String>),
    Stop,
}

async fn run(state: &McpControlContext, id: i64) {
    let mut nudges = state.mesh.node.net().follow.subscribe_nudges();
    let mut version = None;
    let mut retry = FIRST_RETRY;
    loop {
        match step(state, id, version.take()).await {
            Ok(Step::Stop) => return,
            Ok(Step::Continue(next)) => {
                version = next;
                retry = FIRST_RETRY;
            }
            Err(error) => {
                report(state, id, &error).await;
                retry = if backoff(&mut nudges, id, retry).await {
                    FIRST_RETRY
                } else {
                    (retry * 2).min(LAST_RETRY)
                };
            }
        }
    }
}

/// Wait `retry` before the next attempt; true when a nudge for follow `id`
/// cut it short. A lagged channel may have dropped that nudge: retry now.
async fn backoff(nudges: &mut broadcast::Receiver<i64>, id: i64, retry: Duration) -> bool {
    let sleep = tokio::time::sleep(retry);
    tokio::pin!(sleep);
    loop {
        tokio::select! {
            () = &mut sleep => return false,
            nudge = nudges.recv() => match nudge {
                Ok(nudged) if nudged == id => return true,
                Ok(_) => {}
                Err(broadcast::error::RecvError::Lagged(_)) => return true,
                Err(broadcast::error::RecvError::Closed) => {
                    sleep.await;
                    return false;
                }
            },
        }
    }
}

/// One poll, applied. Stops when the follow is gone or ended here, or the
/// conversation is gone there.
async fn step(
    state: &McpControlContext,
    id: i64,
    version: Option<String>,
) -> Result<Step, AppError> {
    let Some(row) = follows::load(&state.read_pool, id).await? else {
        return Ok(Step::Stop);
    };
    if row.ended_at.is_some() {
        return Ok(Step::Stop);
    }
    if row.source_archived {
        return stop(state, &row, false).await;
    }
    let peer = match PeerApi::connect(&state.mesh, &row.node_id).await {
        Ok(peer) => peer,
        Err(error) if error.code() == "MESH_UNKNOWN_MACHINE" => {
            return stop(state, &row, true).await;
        }
        Err(error) => return Err(error),
    };
    let request = FollowRequest {
        version: version.clone(),
        wait_ms: FOLLOW_WAIT_MAX_MS,
        replies_after: row.replies_through,
        source_session_uuid: row.source_session_uuid.clone(),
        waiting_replies: true,
    };
    let path = follow_path(&row.session_uuid);
    let snapshot: FollowSnapshot = match peer.post(&path, &request, Some(POLL_TIMEOUT)).await {
        Ok(snapshot) => snapshot,
        Err(error) => return refused(state, &row, peer.name(), error).await,
    };
    if version.as_deref() == Some(snapshot.version.as_str()) {
        return Ok(Step::Continue(version));
    }
    // Asked more of, ended or archived here while the poll waited: act on
    // the follow as it is now.
    let Some(row) = follows::load(&state.read_pool, id).await? else {
        return Ok(Step::Stop);
    };
    if row.ended_at.is_some() {
        return Ok(Step::Stop);
    }
    if row.source_archived
        || apply(state, &row, peer.name(), &snapshot).await? == Delivered::TargetArchived
    {
        return stop(state, &row, false).await;
    }
    // The turn ends it ran before its archive are read to the last page.
    if snapshot.archived && !snapshot.more_replies {
        return stop(state, &row, true).await;
    }
    Ok(Step::Continue(Some(snapshot.version)))
}

/// The follow request failed: the conversation is gone there, the machine
/// cannot be followed (it predates following), or the call is retried.
async fn refused(
    state: &McpControlContext,
    row: &FollowRow,
    machine_name: &str,
    error: AppError,
) -> Result<Step, AppError> {
    match peer_code(&error) {
        Some("SESSION_NOT_FOUND") => stop(state, row, true).await,
        Some("MESH_SCOPE_DENIED") => {
            let unsupported = AppError::coded(
                StatusCode::CONFLICT,
                "MESH_FOLLOW_UNSUPPORTED",
                format!("{machine_name} runs a CadencR that cannot be followed: update it"),
            );
            report(state, row.id, &unsupported).await;
            stop(state, row, false).await
        }
        _ => Err(error),
    }
}

/// What the other machine refused with.
fn peer_code(error: &AppError) -> Option<&str> {
    error.public_details()?.get("code")?.as_str()
}

async fn stop(state: &McpControlContext, row: &FollowRow, gone: bool) -> Result<Step, AppError> {
    follows::end(&state.write_pool, row.id, gone).await?;
    state.mesh.node.net().follow.changed(row.source_feature_id);
    Ok(Step::Stop)
}

/// Deliver what is new, then record the state clients show. Stops at the
/// first delivery the archive of the conversation here refused.
async fn apply(
    state: &McpControlContext,
    row: &FollowRow,
    machine_name: &str,
    snapshot: &FollowSnapshot,
) -> Result<Delivered, AppError> {
    let target = Target {
        session_id: row.source_session_id,
        feature_id: row.source_feature_id,
    };
    let origin = Origin {
        node_id: &row.node_id,
        machine_name,
        session_uuid: &row.session_uuid,
        conversation_uuid: &snapshot.conversation_uuid,
        title: &snapshot.title,
    };
    if row.follow_gates {
        let mut delivered = row.delivered()?;
        for gate in &snapshot.gates {
            if delivered.contains(&gate.request_id) {
                continue;
            }
            let envelope = deliver::gate_envelope(&origin, gate)?;
            let uuid = deliver::delivery_uuid(&origin, &format!("gate:{}", gate.request_id));
            let outcome = deliver::deliver(state, &target, &envelope, deliver::GATE_NOTE, uuid);
            if outcome.await? == Delivered::TargetArchived {
                return Ok(Delivered::TargetArchived);
            }
            delivered.push(gate.request_id.clone());
            follows::mark_gates_delivered(&state.write_pool, row.id, delivered.clone()).await?;
        }
    }
    for reply in snapshot
        .replies
        .iter()
        .filter(|reply| reply.id > row.replies_through)
    {
        if row.follow_completion {
            let envelope = deliver::reply_envelope(&origin, reply);
            let uuid = deliver::delivery_uuid(&origin, &format!("reply:{}", reply.id));
            let outcome = deliver::deliver(state, &target, &envelope, deliver::REPLY_NOTE, uuid);
            if outcome.await? == Delivered::TargetArchived {
                return Ok(Delivered::TargetArchived);
            }
        }
        follows::mark_reply_delivered(&state.write_pool, row.id, reply.id).await?;
    }
    let pending: Vec<String> = snapshot
        .gates
        .iter()
        .map(|gate| gate.request_id.clone())
        .collect();
    if follows::record_snapshot(
        &state.write_pool,
        row.id,
        snapshot.state.as_str(),
        &snapshot.title,
        &pending,
    )
    .await?
    {
        state.mesh.node.net().follow.changed(row.source_feature_id);
    }
    Ok(Delivered::Yes)
}

/// The call failed: shown on the follow (the machine may be offline), and
/// retried.
async fn report(state: &McpControlContext, id: i64, error: &AppError) {
    let source: Result<Option<i64>, AppError> = async {
        if follows::record_error(&state.write_pool, id, &error.to_string()).await? {
            return Ok(follows::load(&state.read_pool, id)
                .await?
                .map(|row| row.source_feature_id));
        }
        Ok(None)
    }
    .await;
    match source {
        Ok(Some(feature_id)) => state.mesh.node.net().follow.changed(feature_id),
        Ok(None) => {}
        Err(cause) => {
            tracing::error!(id, error = %error, cause = %cause, "could not record a follow failure");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::mesh::follow_runtime::FollowNet;

    #[tokio::test]
    async fn a_nudge_cuts_only_its_own_follows_backoff() {
        let net = FollowNet::default();
        let mut nudges = net.subscribe_nudges();
        net.nudge(8);
        assert!(!backoff(&mut nudges, 7, Duration::from_millis(50)).await);

        net.nudge(7);
        let started = std::time::Instant::now();
        assert!(backoff(&mut nudges, 7, Duration::from_secs(30)).await);
        assert!(started.elapsed() < Duration::from_secs(5));
    }
}
