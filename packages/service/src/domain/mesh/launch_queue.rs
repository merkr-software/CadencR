//! Launches waiting for another machine of the mesh (`docs/MESH.md`,
//! "Offline queue"). The machine a device talks to when it queues holds the
//! launch (V1: no replication) and delivers it through the server-side
//! spawn path when the target is reachable: on its reachability events and
//! on a periodic backstop (`worker`). The launch's uuid is the spawn's
//! idempotency key, so a retried delivery never creates two conversations.
//! Every change is pushed as `app/mesh_queue_changed`.

pub mod attachments;
mod client_key;
pub mod deliver;
pub mod model;
mod outcome;
mod retry;
pub mod routes;
mod schedule_link;
pub mod store;
pub mod worker;

use axum::http::StatusCode;

use self::model::{
    EnqueueLaunchRequest, LaunchState, MeshQueueChanged, NewLaunch, QueuedLaunch, Requester,
};
pub(crate) use self::schedule_link::{settle_for_schedule, ScheduleLaunches};
use super::{directory, peers, MeshPools};
use crate::app_state::AppState;
use crate::domain::projects::remote_identity;
use crate::domain::projects::repository::get_project;
use crate::domain::schedules::machine_target::RunFence;
use crate::error::AppError;

pub(crate) fn notify(state: &AppState, uuid: &str, launch_state: LaunchState) {
    state.mesh.net().queue_changed(MeshQueueChanged {
        uuid: uuid.to_string(),
        state: launch_state,
    });
}

/// A paired machine other than this one, or why not.
pub(crate) async fn require_target(state: &AppState, node_id: &str) -> Result<(), AppError> {
    if node_id == state.mesh.self_id(&MeshPools::from(state)).await? {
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

/// `(remote_url, origin_identity)` of a project of this machine, for another
/// machine to find or clone. Refused when that machine could read the remote
/// as another repository: an SSH home path whose account the URL leaves to
/// each machine's login (`box:repo`).
pub(crate) async fn project_origin(
    state: &AppState,
    project_id: i64,
) -> Result<(String, String), AppError> {
    let project = get_project(&state.read_pool, project_id).await?;
    let (Some(url), Some(identity)) = (project.origin_url, project.origin_identity) else {
        return Err(AppError::coded(
            StatusCode::CONFLICT,
            "PROJECT_NO_ORIGIN",
            format!(
                "Project {} has no git remote `origin`, so no other machine can get it. Add \
                 one and push the branch, then retry.",
                project.name
            ),
        ));
    };
    let parsed = remote_identity::parse_identity(&identity).map_err(|error| {
        AppError::internal(format!("project {project_id}'s stored remote: {error}"))
    })?;
    if !parsed.same_on_every_machine() {
        return Err(AppError::coded(
            StatusCode::CONFLICT,
            "PROJECT_ORIGIN_NO_ACCOUNT",
            format!(
                "Project {}'s remote {url} names no SSH account: each machine would look for \
                 it in its own login's home and could reach another repository. Write the \
                 account in it (`git remote set-url origin user@host:path`), then retry.",
                project.name
            ),
        ));
    }
    Ok((url, identity))
}

/// Hold a launch a device (or this machine's app) asked for.
pub async fn enqueue(
    state: &AppState,
    request: EnqueueLaunchRequest,
    requester: Requester,
) -> Result<QueuedLaunch, AppError> {
    require_target(state, &request.target_node_id).await?;
    let (remote_url, origin_identity) = project_origin(state, request.project_id).await?;
    let prompt = request.prompt.trim().to_string();
    if prompt.is_empty() {
        return Err(AppError::BadRequest("prompt is required".into()));
    }
    // Held from the blobs written to the row committed (see `attachments`).
    let blobs = if request.attachments.is_empty() {
        None
    } else {
        Some(crate::domain::blobs::references::writing().await)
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
    state.mesh.net().wake_queue();
    store::get(&state.read_pool, &launch.uuid)
        .await?
        .ok_or_else(|| AppError::internal("queued launch vanished"))?
        .into_view()
}

async fn insert(state: &AppState, launch: &NewLaunch) -> Result<bool, AppError> {
    let mut conn = state.write_pool.acquire().await?;
    store::insert(&mut conn, launch).await
}

/// Hold a schedule's run: an earlier run still waiting and not yet sent is
/// recorded as skipped. A run already queued (same uuid) is left as it is.
/// `false` when `fence` no longer holds (the schedule was edited, paused or
/// deleted since the run was claimed): nothing is queued.
pub(crate) async fn enqueue_for_schedule(
    state: &AppState,
    launch: &NewLaunch,
    fence: &RunFence<'_>,
) -> Result<bool, AppError> {
    let schedule_id = launch
        .schedule_id
        .ok_or_else(|| AppError::internal("a schedule's launch without its schedule"))?;
    let mut tx = state.write_pool.begin().await?;
    if !fence.holds(&mut tx).await? {
        return Ok(false);
    }
    let skipped = store::skip_waiting_of_schedule(&mut tx, schedule_id, &launch.uuid).await?;
    store::insert(&mut tx, launch).await?;
    tx.commit().await?;
    if let Some(skipped) = skipped {
        notify(state, &skipped, LaunchState::Skipped);
    }
    notify(state, &launch.uuid, LaunchState::Waiting);
    Ok(true)
}

/// Apply the launch `uuid`'s outcome to its schedule's last run, when it
/// has settled.
pub(crate) async fn sync_schedule_run(state: &AppState, uuid: &str) -> Result<(), AppError> {
    let Some(row) = store::get(&state.read_pool, uuid).await? else {
        return Ok(());
    };
    schedule_link::resync(state, &row).await
}

/// Announce what a schedule's change did to its launches
/// ([`schedule_link::settle_for_schedule`], committed with the change); a
/// cancelled run is recorded skipped on the schedule.
pub(crate) async fn announce_schedule_launches(
    state: &AppState,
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
pub(crate) async fn on_node_unpaired(state: &AppState, node_id: &str) -> Result<(), AppError> {
    for uuid in store::fail_for_unpaired(&state.write_pool, node_id).await? {
        notify(state, &uuid, LaunchState::Failed);
        sync_schedule_run(state, &uuid).await?;
    }
    crate::domain::schedules::machine_target::pause_for_unpaired(state, node_id).await
}

/// `node_id`'s revocation is stored: what was delivered to it now leaves
/// the list (its conversation is out of reach). Sent only then, so the
/// refetch it prompts no longer finds them; one event is enough, clients
/// read the whole list again.
pub(crate) async fn on_unpairing_stored(state: &AppState, node_id: &str) -> Result<(), AppError> {
    if let Some(uuid) = store::last_delivered_to(&state.read_pool, node_id).await? {
        notify(state, &uuid, LaunchState::Delivered);
    }
    Ok(())
}

#[cfg(test)]
pub(crate) mod test_support {
    //! A mesh of three machines (this one, an online peer, an offline one),
    //! a project with a remote, and a peer that records what it is sent.

    use std::collections::HashMap;
    use std::sync::Mutex;

    use super::deliver::PeerSide;
    use super::model::{NewLaunch, Requester};
    use super::store::LaunchRow;
    use crate::app_state::AppState;
    use crate::domain::mesh::models::{GitCapability, NodeCapabilities, ProviderCapability};
    use crate::domain::mesh::session_wire::{PeerBranch, PeerSpawnRequest, PeerSpawnResponse};
    use crate::domain::mesh::wire::NodeAdvert;
    use crate::domain::mesh::{peers, repository, MeshPools};
    use crate::error::AppError;
    use crate::shared::cross_machine_id::new_uuid;

    pub(crate) const ONLINE: &str = "0b7d5c2e-6f1a-4c3b-9d8e-1a2b3c4d5e6f";
    pub(crate) const OFFLINE: &str = "1b7d5c2e-6f1a-4c3b-9d8e-1a2b3c4d5e6f";
    pub(crate) const ORIGIN: &str = "github.com/acme/app";

    pub(crate) fn capabilities() -> NodeCapabilities {
        NodeCapabilities {
            providers: vec![ProviderCapability {
                id: "claude_code".into(),
                label: "Claude Code".into(),
                installed: true,
                version: None,
                authenticated: Some(true),
                detail: None,
            }],
            git: GitCapability {
                available: true,
                version: None,
                detail: None,
            },
            can_execute: true,
            probed_at: "2026-12-11T00:00:00Z".into(),
        }
    }

    /// This machine, `devbox` (online) and `laptop` (offline), and a
    /// project with a remote: `(state, project_id)`.
    pub(crate) async fn mesh() -> (AppState, i64) {
        let state = AppState::with_pool(crate::shared::test_query_plan::migrated_pool().await);
        let me = state.mesh.self_id(&MeshPools::from(&state)).await.unwrap();
        repository::set_capabilities(&state.write_pool, &me, &capabilities())
            .await
            .unwrap();
        for (id, name, online) in [(ONLINE, "devbox", true), (OFFLINE, "laptop", false)] {
            let advert = NodeAdvert {
                id: id.into(),
                name: name.into(),
                os: "linux".into(),
                arch: "x86_64".into(),
                cadencr_version: "1.0.0".into(),
                headless: true,
                capabilities: Some(capabilities()),
                urls: vec![format!("https://{name}.example:5006")],
                fingerprint: Some("AB".into()),
                version: "v1".into(),
                key: None,
            };
            peers::merge_advert(&state.write_pool, &advert, true)
                .await
                .unwrap();
            if online {
                peers::touch_seen(&state.write_pool, id).await.unwrap();
            }
        }
        let dir = tempfile::tempdir().unwrap().keep();
        let project = crate::domain::projects::service::create_project(
            &state.write_pool,
            "queue",
            dir.to_str().unwrap(),
        )
        .await
        .unwrap();
        sqlx::query("UPDATE projects SET origin_url = ?, origin_identity = ? WHERE id = ?")
            .bind(format!("https://{ORIGIN}.git"))
            .bind(ORIGIN)
            .bind(project.id)
            .execute(&state.write_pool)
            .await
            .unwrap();
        (state, project.id)
    }

    pub(crate) fn launch(target: &str, project_id: i64) -> NewLaunch {
        NewLaunch {
            uuid: new_uuid(),
            target_node_id: target.into(),
            project_id: Some(project_id),
            origin_identity: ORIGIN.into(),
            remote_url: format!("https://{ORIGIN}.git"),
            title: None,
            prompt: "fix the build".into(),
            attachments: None,
            branch: PeerBranch::None,
            provider: Some("claude_code".into()),
            model: None,
            thinking_level: None,
            permission_mode: None,
            access_mode: None,
            placement: None,
            requester: Requester::Node("me".into()),
            schedule_id: None,
        }
    }

    pub(crate) async fn queued(state: &AppState, launch: &NewLaunch) {
        let mut conn = state.write_pool.acquire().await.unwrap();
        super::store::insert(&mut conn, launch).await.unwrap();
    }

    /// What the fake machine does on the next spawn.
    pub(crate) enum Next {
        Answer,
        /// It creates the conversation but the answer never comes back.
        LoseAnswer,
        /// It answers while the first prompt is still starting.
        Pending,
        Refuse(AppError),
    }

    pub(crate) fn refused(status: u16, code: &str) -> AppError {
        AppError::coded(
            axum::http::StatusCode::BAD_GATEWAY,
            "MESH_PEER_REFUSED",
            "refused",
        )
        .with_public_details(serde_json::json!({ "status": status, "code": code }))
    }

    /// A machine that creates one conversation per idempotency key.
    pub(crate) struct FakePeer {
        pub(crate) next: Mutex<Vec<Next>>,
        /// The next lookup fails with this.
        pub(crate) lookup_error: Mutex<Option<AppError>>,
        pub(crate) project_error: Mutex<Option<AppError>>,
        pub(crate) created: Mutex<HashMap<String, PeerSpawnResponse>>,
        pub(crate) requests: Mutex<Vec<PeerSpawnRequest>>,
        /// Cancel this launch while the project is being found.
        pub(crate) cancel_during: Mutex<Option<(AppState, String)>>,
        /// A CadencR that predates queued launches.
        pub(crate) predates: Mutex<bool>,
        /// Projects found or cloned for a launch.
        pub(crate) projects: Mutex<usize>,
        /// A pending first prompt's final outcome, by key (`Some` error).
        pub(crate) outcomes: Mutex<HashMap<String, Option<String>>>,
    }

    impl FakePeer {
        pub(crate) fn new(next: Vec<Next>) -> Self {
            Self {
                next: Mutex::new(next),
                lookup_error: Mutex::new(None),
                project_error: Mutex::new(None),
                created: Mutex::default(),
                requests: Mutex::default(),
                cancel_during: Mutex::new(None),
                predates: Mutex::new(false),
                projects: Mutex::new(0),
                outcomes: Mutex::default(),
            }
        }

        pub(crate) fn conversations(&self) -> usize {
            self.created.lock().unwrap().len()
        }
    }

    impl PeerSide for FakePeer {
        async fn lookup(&self, row: &LaunchRow) -> Result<PeerSpawnResponse, AppError> {
            if *self.predates.lock().unwrap() {
                return Err(refused(404, "NOT_FOUND"));
            }
            if let Some(error) = self.lookup_error.lock().unwrap().take() {
                return Err(error);
            }
            let Some(mut answer) = self.created.lock().unwrap().get(&row.uuid).cloned() else {
                return Err(refused(404, "MESH_SPAWN_KEY_UNKNOWN"));
            };
            if let Some(outcome) = self.outcomes.lock().unwrap().get(&row.uuid) {
                answer.dispatch_pending = false;
                answer.dispatch_error = outcome.clone();
            }
            Ok(answer)
        }

        async fn project(&self, _row: &LaunchRow) -> Result<i64, AppError> {
            *self.projects.lock().unwrap() += 1;
            let cancel = self.cancel_during.lock().unwrap().take();
            if let Some((state, uuid)) = cancel {
                assert!(super::store::cancel(&state.write_pool, &uuid)
                    .await
                    .unwrap());
            }
            match self.project_error.lock().unwrap().take() {
                Some(error) => Err(error),
                None => Ok(41),
            }
        }

        async fn spawn(
            &self,
            _row: &LaunchRow,
            request: &PeerSpawnRequest,
        ) -> Result<PeerSpawnResponse, AppError> {
            self.requests.lock().unwrap().push(request.clone());
            let next = {
                let mut next = self.next.lock().unwrap();
                if next.is_empty() {
                    Next::Answer
                } else {
                    next.remove(0)
                }
            };
            if let Next::Refuse(error) = next {
                return Err(error);
            }
            let key = request.idempotency_key.clone().unwrap();
            let response = self
                .created
                .lock()
                .unwrap()
                .entry(key)
                .or_insert_with(|| PeerSpawnResponse {
                    feature_id: 7,
                    feature_uuid: Some(new_uuid()),
                    session_id: 8,
                    session_uuid: new_uuid(),
                    project_id: request.project_id,
                    project_name: "app".into(),
                    branch: None,
                    worktree_path: None,
                    dispatch_error: None,
                    dispatch_pending: matches!(next, Next::Pending),
                    reply_wait_id: None,
                })
                .clone();
            match next {
                Next::LoseAnswer => Err(AppError::coded(
                    axum::http::StatusCode::GATEWAY_TIMEOUT,
                    "MESH_PEER_OUTCOME_UNKNOWN",
                    "no answer",
                )),
                _ => Ok(response),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::project_origin;
    use super::test_support::mesh;
    use crate::app_state::AppState;

    async fn set_remote(state: &AppState, project_id: i64, url: &str, identity: &str) {
        sqlx::query("UPDATE projects SET origin_url = ?, origin_identity = ? WHERE id = ?")
            .bind(url)
            .bind(identity)
            .bind(project_id)
            .execute(&state.write_pool)
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn a_remote_without_an_ssh_account_never_leaves_this_machine() {
        let (state, project_id) = mesh().await;
        assert!(project_origin(&state, project_id).await.is_ok());
        set_remote(&state, project_id, "box.lan:repo.git", "box.lan/~/repo").await;
        let error = project_origin(&state, project_id).await.unwrap_err();
        assert_eq!(error.code(), "PROJECT_ORIGIN_NO_ACCOUNT");
        let url = "alice@box.lan:repo.git";
        set_remote(&state, project_id, url, "box.lan/~alice/repo").await;
        let (sent, identity) = project_origin(&state, project_id).await.unwrap();
        assert_eq!(
            (sent.as_str(), identity.as_str()),
            (url, "box.lan/~alice/repo")
        );
    }
}
