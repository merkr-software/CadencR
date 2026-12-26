//! A mesh of three machines (this one, an online peer, an offline one),
//! a project with a remote, and a peer that records what it is sent.

use std::collections::HashMap;
use std::sync::Mutex;

use super::attempt::PeerSide;
use super::model::{NewLaunch, Requester};
use super::store::LaunchRow;
use crate::error::AppError;
use crate::models::{GitCapability, NodeCapabilities, ProviderCapability};
use crate::session_wire::{PeerBranch, PeerSpawnRequest, PeerSpawnResponse};
use crate::shared::cross_machine_id::new_uuid;
use crate::state::{MeshContext, MeshState};
use crate::wire::NodeAdvert;
use crate::{peers, repository};

pub const ONLINE: &str = "0b7d5c2e-6f1a-4c3b-9d8e-1a2b3c4d5e6f";
pub const OFFLINE: &str = "1b7d5c2e-6f1a-4c3b-9d8e-1a2b3c4d5e6f";
pub const ORIGIN: &str = "github.com/acme/app";

pub fn capabilities() -> NodeCapabilities {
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

/// [`populate`] on a fresh database: `(state, project_id)`.
pub async fn mesh() -> (MeshContext, i64) {
    let state = MeshContext::quiet(crate::shared::test_query_plan::migrated_pool().await);
    let project = populate(&state).await;
    (state, project)
}

/// This machine, `devbox` (online) and `laptop` (offline), and a
/// project with a remote, whose id it returns.
pub async fn populate(state: &MeshState) -> i64 {
    let me = state.node.self_id(&state.pools()).await.unwrap();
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
    project_with_origin(state, "queue", &format!("https://{ORIGIN}.git")).await
}

/// A project named `name` whose folder is a repository with `origin` at
/// `url`: a launch reads its origin there.
pub async fn project_with_origin(state: &MeshState, name: &str, url: &str) -> i64 {
    let dir = tempfile::tempdir().unwrap().keep();
    for args in [&["init", "-q"][..], &["remote", "add", "origin", url]] {
        crate::shared::git_cli::run_git(args, &dir).await.unwrap();
    }
    let project = cadencr_projects::projects::service::create_project(
        &state.write_pool,
        name,
        dir.to_str().unwrap(),
    )
    .await
    .unwrap();
    project.id
}

pub fn launch(target: &str, project_id: i64) -> NewLaunch {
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

pub async fn queued(state: &MeshState, launch: &NewLaunch) {
    let mut conn = state.write_pool.acquire().await.unwrap();
    super::store::insert(&mut conn, launch).await.unwrap();
}

/// What the fake machine does on the next spawn.
pub enum Next {
    Answer,
    /// It creates the conversation but the answer never comes back.
    LoseAnswer,
    /// It answers while the first prompt is still starting.
    Pending,
    Refuse(AppError),
}

pub fn refused(status: u16, code: &str) -> AppError {
    AppError::coded(
        axum::http::StatusCode::BAD_GATEWAY,
        "MESH_PEER_REFUSED",
        "refused",
    )
    .with_public_details(serde_json::json!({ "status": status, "code": code }))
}

/// A machine that creates one conversation per idempotency key.
pub struct FakePeer {
    pub next: Mutex<Vec<Next>>,
    /// Signal creation and hold the result until the sender loses its lease.
    pub hold_answer: Option<(tokio::sync::Notify, tokio::sync::Notify)>,
    /// The next lookup fails with this.
    pub lookup_error: Mutex<Option<AppError>>,
    pub project_error: Mutex<Option<AppError>>,
    pub created: Mutex<HashMap<String, PeerSpawnResponse>>,
    pub requests: Mutex<Vec<PeerSpawnRequest>>,
    /// Cancel this launch while the project is being found.
    pub cancel_during: Mutex<Option<(MeshState, String)>>,
    /// A CadencR that predates queued launches.
    pub predates: Mutex<bool>,
    /// Projects found or cloned for a launch.
    pub projects: Mutex<usize>,
    /// A pending first prompt's final outcome, by key (`Some` error).
    pub outcomes: Mutex<HashMap<String, Option<String>>>,
}

impl FakePeer {
    pub fn new(next: Vec<Next>) -> Self {
        Self {
            next: Mutex::new(next),
            hold_answer: None,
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

    pub fn conversations(&self) -> usize {
        self.created.lock().unwrap().len()
    }

    /// What the key made, as `POST /api/mesh/sessions` looks it up.
    pub fn look_up(&self, key: &str) -> Result<PeerSpawnResponse, AppError> {
        if *self.predates.lock().unwrap() {
            return Err(refused(404, "NOT_FOUND"));
        }
        if let Some(error) = self.lookup_error.lock().unwrap().take() {
            return Err(error);
        }
        let Some(mut answer) = self.created.lock().unwrap().get(key).cloned() else {
            return Err(refused(404, "MESH_SPAWN_KEY_UNKNOWN"));
        };
        if let Some(outcome) = self.outcomes.lock().unwrap().get(key) {
            answer.dispatch_pending = false;
            answer.dispatch_error = outcome.clone();
        }
        Ok(answer)
    }

    /// The conversation `request` asks for, made once per key.
    pub fn spawn_request(&self, request: &PeerSpawnRequest) -> Result<PeerSpawnResponse, AppError> {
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

#[async_trait::async_trait]
impl PeerSide for FakePeer {
    async fn lookup(&self, row: &LaunchRow) -> Result<PeerSpawnResponse, AppError> {
        self.look_up(&row.uuid)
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
        let result = self.spawn_request(request);
        if let Some((created, release)) = &self.hold_answer {
            created.notify_one();
            release.notified().await;
        }
        result
    }
}
