//! Launches waiting for another machine of the mesh (`docs/MESH.md`,
//! "Offline queue"). The machine a device talks to when it queues holds the
//! launch (V1: no replication) and delivers it through the server-side
//! spawn path when the target is reachable: on its reachability events and
//! on a periodic backstop (`worker`). The launch's uuid is the spawn's
//! idempotency key, so a retried delivery never creates two conversations.
//! Every change is pushed as `app/mesh_queue_changed`.

pub mod attachments;
mod attempt;
mod client_key;
pub mod deliver;
pub mod model;
pub mod outcome;
mod retry;
pub mod routes;
mod schedule_link;
pub mod store;
#[cfg(any(test, feature = "test-support"))]
pub mod test_support;
pub mod worker;

use crate::state::{MeshContext, MeshState};
use axum::http::StatusCode;
use sqlx::SqliteConnection;

use self::model::{
    EnqueueLaunchRequest, LaunchState, MeshQueueChanged, NewLaunch, QueuedLaunch, Requester,
};
pub use self::schedule_link::{settle_for_schedule, ScheduleLaunches};
use super::launch_origin::project_origin;
use super::{directory, peers};
use crate::error::AppError;

pub(crate) fn notify(state: &MeshState, uuid: &str, launch_state: LaunchState) {
    state.node.net().queue_changed(MeshQueueChanged {
        uuid: uuid.to_string(),
        state: launch_state,
    });
}

/// A paired machine other than this one, or why not.
pub(crate) async fn require_target(state: &MeshState, node_id: &str) -> Result<(), AppError> {
    if node_id == state.node.self_id(&state.pools()).await? {
        return Err(AppError::coded(
            StatusCode::BAD_REQUEST,
            "MESH_QUEUE_TARGET_IS_SELF",
            "This machine is the target: start the task here instead of queueing it",
        ));
    }
    if peers::get(&state.read_pool, node_id).await?.is_none() {
        let machines = directory::known_machines(&state.read_pool).await?;
        return Err(directory::unknown_machine(node_id, &machines));
    }
    Ok(())
}

/// Hold a launch a device (or this machine's app) asked for.
pub async fn enqueue(
    state: &MeshState,
    request: EnqueueLaunchRequest,
    requester: Requester,
) -> Result<QueuedLaunch, AppError> {
    require_target(state, &request.target_node_id).await?;
    let prompt = request.prompt.trim().to_string();
    if prompt.is_empty() {
        return Err(AppError::BadRequest("prompt is required".into()));
    }
    let (remote_url, origin_identity) = project_origin(state, request.project_id).await?;
    // Held from the blobs written to the row committed (see `attachments`).
    let blobs = if request.attachments.is_empty() {
        None
    } else {
        Some(cadencr_conversations::blobs::references::writing().await)
    };
    let launch = NewLaunch {
        uuid: client_key::launch_uuid(request.uuid.as_deref())?,
        target_node_id: request.target_node_id,
        project_id: Some(request.project_id),
        origin_identity,
        remote_url,
        title: request.title.filter(|title| !title.trim().is_empty()),
        prompt,
        attachments: attachments::offload(request.attachments).await?,
        branch: request.branch,
        provider: request.provider,
        model: request.model,
        thinking_level: request.thinking_level,
        permission_mode: request.permission_mode,
        access_mode: request.access_mode,
        placement: request.placement,
        requester,
        schedule_id: None,
    };
    let inserted = insert(state, &launch).await;
    drop(blobs);
    if !matches!(inserted, Ok(true)) {
        // Not queued now: what this request stored is reclaimed unless in use.
        let written = attachments::blobs(launch.attachments.as_deref())?;
        attachments::reclaim_later(&state.read_pool, written);
    }
    // A repeat of a request whose answer was lost: the launch it queued.
    if !inserted? {
        return client_key::existing(state, &launch).await;
    }
    notify(state, &launch.uuid, LaunchState::Waiting);
    state.node.net().wake_queue();
    store::get(&state.read_pool, &launch.uuid)
        .await?
        .ok_or_else(|| AppError::internal("queued launch vanished"))?
        .into_view()
}

async fn insert(state: &MeshState, launch: &NewLaunch) -> Result<bool, AppError> {
    let mut conn = state.write_pool.acquire().await?;
    store::insert(&mut conn, launch).await
}

/// Hold a schedule's run, in the transaction that checked the schedule still
/// wants it: an earlier run still waiting and not yet sent is recorded as
/// skipped, and returned. A run already queued (same uuid) is left as it is.
pub async fn hold_scheduled(
    conn: &mut SqliteConnection,
    schedule_id: i64,
    launch: &NewLaunch,
) -> Result<Option<String>, AppError> {
    let skipped = store::skip_waiting_of_schedule(conn, schedule_id, &launch.uuid).await?;
    store::insert(conn, launch).await?;
    Ok(skipped)
}

/// Announce a run held by [`hold_scheduled`], once committed.
pub fn announce_scheduled(state: &MeshState, launch: &NewLaunch, skipped: Option<&str>) {
    if let Some(skipped) = skipped {
        notify(state, skipped, LaunchState::Skipped);
    }
    notify(state, &launch.uuid, LaunchState::Waiting);
}

/// Apply the launch `uuid`'s outcome to its schedule's last run, when it
/// has settled.
pub async fn sync_schedule_run(state: &MeshContext, uuid: &str) -> Result<(), AppError> {
    let Some(row) = store::get(&state.read_pool, uuid).await? else {
        return Ok(());
    };
    schedule_link::resync(state, &row).await
}

/// Announce what a schedule's change did to its launches
/// ([`schedule_link::settle_for_schedule`], committed with the change); a
/// cancelled run is recorded skipped on the schedule.
pub async fn announce_schedule_launches(
    state: &MeshContext,
    launches: &ScheduleLaunches,
) -> Result<(), AppError> {
    for uuid in &launches.cancelled {
        notify(state, uuid, LaunchState::Cancelled);
        sync_schedule_run(state, uuid).await?;
    }
    for uuid in &launches.dismissed {
        notify(state, uuid, LaunchState::Cancelled);
    }
    Ok(())
}

/// `node_id` was unpaired: what waits for it fails, and the schedules
/// targeting it pause with a visible reason instead of running elsewhere.
pub(crate) async fn on_node_unpaired(state: &MeshContext, node_id: &str) -> Result<(), AppError> {
    fail_unpaired_launches(state, node_id).await?;
    state.host.pause_schedules_on(node_id).await
}

async fn fail_unpaired_launches(state: &MeshContext, node_id: &str) -> Result<(), AppError> {
    for uuid in store::fail_for_unpaired(&state.write_pool, node_id).await? {
        notify(state, &uuid, LaunchState::Failed);
        sync_schedule_run(state, &uuid).await?;
    }
    Ok(())
}

/// `node_id`'s revocation is stored: what was delivered to it now leaves
/// the list (its conversation is out of reach). Sent only then, so the
/// refetch it prompts no longer finds them; one event is enough, clients
/// read the whole list again. A delivery that put its launch back to
/// waiting before the revocation was stored fails it now.
pub(crate) async fn on_unpairing_stored(
    state: &MeshContext,
    node_id: &str,
) -> Result<(), AppError> {
    fail_unpaired_launches(state, node_id).await?;
    if let Some(uuid) = store::last_delivered_to(&state.read_pool, node_id).await? {
        notify(state, &uuid, LaunchState::Delivered);
    }
    Ok(())
}
