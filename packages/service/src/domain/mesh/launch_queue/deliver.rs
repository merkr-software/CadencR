//! One delivery of a queued launch: the shared server-side spawn path (find
//! or clone the project there, then `POST /api/mesh/sessions`) under the
//! launch's uuid as idempotency key. Transient failures put it back to
//! waiting with a bounded backoff; typed ones fail it.

use std::time::Duration;

use chrono::Utc;

use super::model::{LaunchError, LaunchState};
use super::store::{self, LaunchRow, Lease};
use super::{attachments, notify, schedule_link};
use crate::app_state::AppState;
use crate::domain::mcp::control::{find_or_clone_origin, ProjectOrigin};
use crate::domain::mesh::peer_api::PeerApi;
use crate::domain::mesh::session_routes::SPAWN_PATH;
use crate::domain::mesh::session_wire::{PeerSpawnRequest, PeerSpawnResponse};
use crate::error::AppError;

/// The other machine may fetch a branch and set up a worktree first.
const SPAWN_TIMEOUT: Duration = Duration::from_secs(120);
/// Asking what became of a launch is a read there.
const LOOKUP_TIMEOUT: Duration = Duration::from_secs(30);
const BASE_BACKOFF_SECS: i64 = 30;
const MAX_BACKOFF_SECS: i64 = 5 * 60;

/// How a delivery ended.
#[derive(Debug, Clone, PartialEq)]
pub enum Delivery {
    /// Not waiting (another delivery took it, or it settled), or this
    /// delivery's lease ran out: what it learnt is left to the next one.
    NotClaimed,
    Delivered {
        conversation_uuid: Option<String>,
        /// The conversation exists there but its first prompt did not start.
        warning: Option<LaunchError>,
    },
    /// It waits again: the machine could not take it now.
    Retrying(LaunchError),
    Failed(LaunchError),
    /// Cancelled while it was being prepared: nothing was sent.
    Cancelled,
}

/// The other machine, as a delivery talks to it.
pub(crate) trait PeerSide {
    /// What it already made of the launch ([`PeerSpawnRequest::lookup`]).
    async fn lookup(&self, row: &LaunchRow) -> Result<PeerSpawnResponse, AppError>;
    /// The project's id there, found by origin or cloned.
    async fn project(&self, row: &LaunchRow) -> Result<i64, AppError>;
    async fn spawn(
        &self,
        row: &LaunchRow,
        request: &PeerSpawnRequest,
    ) -> Result<PeerSpawnResponse, AppError>;
}

/// The paired machine itself, called with this machine's node token.
pub(crate) struct LivePeer<'a>(pub(crate) &'a AppState);

impl PeerSide for LivePeer<'_> {
    async fn lookup(&self, row: &LaunchRow) -> Result<PeerSpawnResponse, AppError> {
        let peer = PeerApi::connect(self.0, &row.target_node_id).await?;
        let request = PeerSpawnRequest::lookup(&row.uuid);
        peer.post(SPAWN_PATH, &request, Some(LOOKUP_TIMEOUT)).await
    }

    async fn project(&self, row: &LaunchRow) -> Result<i64, AppError> {
        let peer = PeerApi::connect(self.0, &row.target_node_id).await?;
        let origin = ProjectOrigin {
            url: &row.remote_url,
            identity: &row.origin_identity,
            settings_from: row.project_id,
        };
        Ok(find_or_clone_origin(self.0, &peer, &origin).await?.id)
    }

    async fn spawn(
        &self,
        row: &LaunchRow,
        request: &PeerSpawnRequest,
    ) -> Result<PeerSpawnResponse, AppError> {
        let peer = PeerApi::connect(self.0, &row.target_node_id).await?;
        peer.post(SPAWN_PATH, request, Some(SPAWN_TIMEOUT)).await
    }
}

/// Deliver the launch `uuid` if it is waiting. Only a failure to read or
/// write the queue itself is an error (the launch then waits again); the
/// attempt's own failure is kept on the launch.
pub async fn deliver(state: &AppState, uuid: &str) -> Result<Delivery, AppError> {
    deliver_through(state, uuid, &LivePeer(state)).await
}

pub(crate) async fn deliver_through(
    state: &AppState,
    uuid: &str,
    peer: &impl PeerSide,
) -> Result<Delivery, AppError> {
    let Some(lease) = store::claim(&state.write_pool, uuid).await? else {
        return Ok(Delivery::NotClaimed);
    };
    notify(state, uuid, LaunchState::Delivering);
    match deliver_claimed(state, uuid, &lease, peer).await {
        Ok(delivery) => Ok(delivery),
        Err(error) => {
            // Hand it back now rather than when its lease runs out.
            let released =
                store::release_lease(&state.write_pool, uuid, &lease, &retry_at(1)).await;
            match released {
                Ok(true) => notify(state, uuid, LaunchState::Waiting),
                Ok(false) => {}
                Err(release_error) => {
                    return Err(AppError::internal(format!(
                        "{error}; the launch waits for its lease to run out: {release_error}"
                    )))
                }
            }
            Err(error)
        }
    }
}

async fn deliver_claimed(
    state: &AppState,
    uuid: &str,
    lease: &Lease,
    peer: &impl PeerSide,
) -> Result<Delivery, AppError> {
    let row = store::get(&state.read_pool, uuid)
        .await?
        .ok_or_else(|| AppError::internal(format!("queued launch {uuid} vanished")))?;
    let delivery = match attempt(state, &row, lease, peer).await {
        Ok(Sent::Unsent) => unsent(state, uuid).await?,
        Ok(Sent::Answered(answer)) => record_delivered(state, &row, lease, answer).await?,
        Err(error) => record_failure(state, &row, lease, &error).await?,
    };
    let settled = match &delivery {
        Delivery::Delivered { .. } => LaunchState::Delivered,
        Delivery::Retrying(_) => LaunchState::Waiting,
        Delivery::Failed(_) => LaunchState::Failed,
        Delivery::Cancelled => LaunchState::Cancelled,
        // Its lease ran out: the next delivery owns it.
        Delivery::NotClaimed => return Ok(delivery),
    };
    notify(state, uuid, settled);
    schedule_link::launch_settled(state, &row, &delivery).await?;
    Ok(delivery)
}

/// What an attempt got to.
enum Sent {
    /// Nothing left: cancelled meanwhile, or the lease ran out.
    Unsent,
    Answered(PeerSpawnResponse),
}

/// The spawn there. First what the machine already made of the launch: an
/// earlier attempt whose answer was lost may have created it, and a
/// machine that predates queued launches refuses the question before
/// anything is cloned for it.
async fn attempt(
    state: &AppState,
    row: &LaunchRow,
    lease: &Lease,
    peer: &impl PeerSide,
) -> Result<Sent, AppError> {
    match peer.lookup(row).await {
        Ok(answer) => {
            return Ok(
                match store::mark_sent(&state.write_pool, &row.uuid, lease).await? {
                    true => Sent::Answered(answer),
                    false => Sent::Unsent,
                },
            )
        }
        Err(error) if refused_with(&error, "MESH_SPAWN_KEY_UNKNOWN") => {}
        Err(error) if predates_launches(&error) => return Err(upgrade_required(row)),
        Err(error) => return Err(error),
    }
    let project_id = peer.project(row).await?;
    let request = PeerSpawnRequest {
        project_id,
        title: row.title.clone(),
        initial_message: row.prompt.clone(),
        branch: row.branch()?,
        provider: row.provider.clone(),
        model: row.model.clone(),
        thinking_level: row.thinking_level.clone(),
        permission_mode: row.permission_mode.clone(),
        codex_permission_mode: row.access_mode.clone(),
        source_session_uuid: None,
        idempotency_key: Some(row.uuid.clone()),
        attachments: attachments::restore(row.attachments.as_deref()).await?,
        placement: row.placement()?,
        lookup: false,
    };
    if !store::mark_sent(&state.write_pool, &row.uuid, lease).await? {
        return Ok(Sent::Unsent);
    }
    peer.spawn(row, &request).await.map(Sent::Answered)
}

/// Nothing was sent: cancelled meanwhile, or the lease ran out.
async fn unsent(state: &AppState, uuid: &str) -> Result<Delivery, AppError> {
    let cancelled = store::get(&state.read_pool, uuid)
        .await?
        .is_some_and(|row| row.state == LaunchState::Cancelled);
    Ok(if cancelled {
        Delivery::Cancelled
    } else {
        Delivery::NotClaimed
    })
}

async fn record_delivered(
    state: &AppState,
    row: &LaunchRow,
    lease: &Lease,
    answer: PeerSpawnResponse,
) -> Result<Delivery, AppError> {
    let warning = answer.dispatch_error.as_deref().map(prompt_not_started);
    let to = store::DeliveredTo {
        session_uuid: &answer.session_uuid,
        conversation_uuid: answer.feature_uuid.as_deref(),
        warning: warning.as_ref(),
        outcome_pending: answer.dispatch_pending,
    };
    if !store::delivered(&state.write_pool, &row.uuid, lease, &to).await? {
        // A sent launch is never cancelled: its lease ran out, and the
        // next delivery gets the same answer under its key.
        return Ok(Delivery::NotClaimed);
    }
    Ok(Delivery::Delivered {
        conversation_uuid: answer.feature_uuid,
        warning,
    })
}

async fn record_failure(
    state: &AppState,
    row: &LaunchRow,
    lease: &Lease,
    error: &AppError,
) -> Result<Delivery, AppError> {
    let launch_error = launch_error(error);
    let retry_at = is_transient(error).then(|| retry_at(row.attempts));
    tracing::warn!(
        uuid = %row.uuid, target = %row.target_node_id, code = %launch_error.code,
        retrying = retry_at.is_some(), "queued launch delivery failed: {error}"
    );
    if !store::attempt_failed(
        &state.write_pool,
        &row.uuid,
        lease,
        &launch_error,
        retry_at.as_deref(),
    )
    .await?
    {
        // Cancelled while the attempt ran, or its lease ran out.
        return unsent(state, &row.uuid).await;
    }
    Ok(match retry_at {
        Some(_) => Delivery::Retrying(launch_error),
        None => Delivery::Failed(launch_error),
    })
}

pub(super) fn prompt_not_started(message: &str) -> LaunchError {
    LaunchError {
        code: "MESH_LAUNCH_PROMPT_NOT_STARTED".into(),
        message: format!(
            "The conversation exists there, but its first prompt did not start: {message}"
        ),
        details: None,
    }
}

pub(super) fn launch_error(error: &AppError) -> LaunchError {
    let details = match error {
        AppError::WithPublicDetails { details, .. } => Some(details.clone()),
        _ => None,
    };
    LaunchError {
        code: error.code().to_string(),
        message: error.to_string(),
        details,
    }
}

/// Worth trying again later: the machine was out of reach, busy starting,
/// or answered with a server error; anything it refused for a reason (a
/// clone error, a signed-out provider, an older CadencR) is final.
pub(super) fn is_transient(error: &AppError) -> bool {
    match error.code() {
        "MESH_PEER_UNREACHABLE"
        | "MESH_PEER_OUTCOME_UNKNOWN"
        | "MESH_PEER_CLONE_TIMEOUT"
        | "MESH_PEER_CLONE_INTERRUPTED"
        | "MESH_PEER_NOT_LINKED" => true,
        "MESH_PEER_REFUSED" => {
            let AppError::WithPublicDetails { details, .. } = error else {
                return false;
            };
            let status = details["status"].as_u64().unwrap_or_default();
            let code = details["code"].as_str().unwrap_or_default();
            status >= 500
                || status == 429
                || matches!(code, "MESH_GATE_CLOSED" | "MESH_SPAWN_IN_PROGRESS")
        }
        _ => false,
    }
}

/// The machine refused with `code` as its own error code.
pub(super) fn refused_with(error: &AppError, code: &str) -> bool {
    error.code() == "MESH_PEER_REFUSED"
        && error
            .public_details()
            .is_some_and(|details| details["code"].as_str() == Some(code))
}

/// The machine refused the launch question as a CadencR that predates
/// queued launches does: as a spawn of no project, without a brief.
fn predates_launches(error: &AppError) -> bool {
    if error.code() != "MESH_PEER_REFUSED" {
        return false;
    }
    let Some(details) = error.public_details() else {
        return false;
    };
    let code = details["code"].as_str().unwrap_or_default();
    matches!(details["status"].as_u64(), Some(400 | 404 | 405 | 422)) && !code.starts_with("MESH_")
}

fn upgrade_required(row: &LaunchRow) -> AppError {
    let machine = row.target_name.as_deref().unwrap_or(&row.target_node_id);
    AppError::coded(
        axum::http::StatusCode::CONFLICT,
        "MESH_PEER_UPGRADE_REQUIRED",
        format!(
            "{machine} runs a CadencR too old to take queued launches. Update it, then retry \
             the launch."
        ),
    )
    .with_public_details(serde_json::json!({ "node_id": row.target_node_id }))
}

/// 30 s doubling per attempt, 5 min at most.
pub(super) fn backoff_secs(attempts: i64) -> i64 {
    let doublings = u32::try_from(attempts.saturating_sub(1).clamp(0, 10)).unwrap_or(10);
    (BASE_BACKOFF_SECS << doublings).min(MAX_BACKOFF_SECS)
}

pub(super) fn retry_at(attempts: i64) -> String {
    (Utc::now() + chrono::Duration::seconds(backoff_secs(attempts)))
        .format("%Y-%m-%dT%H:%M:%SZ")
        .to_string()
}

#[cfg(test)]
mod tests {
    use axum::http::StatusCode;
    use serde_json::json;

    use super::*;

    fn refused(status: u64, code: &str) -> AppError {
        AppError::coded(StatusCode::BAD_GATEWAY, "MESH_PEER_REFUSED", "refused")
            .with_public_details(json!({ "node_id": "b", "status": status, "code": code }))
    }

    #[test]
    fn reach_and_server_trouble_retry_while_refusals_fail() {
        for transient in [
            AppError::coded(StatusCode::BAD_GATEWAY, "MESH_PEER_UNREACHABLE", "x"),
            AppError::coded(
                StatusCode::GATEWAY_TIMEOUT,
                "MESH_PEER_OUTCOME_UNKNOWN",
                "x",
            ),
            AppError::coded(StatusCode::GATEWAY_TIMEOUT, "MESH_PEER_CLONE_TIMEOUT", "x"),
            AppError::coded(
                StatusCode::SERVICE_UNAVAILABLE,
                "MESH_PEER_CLONE_INTERRUPTED",
                "x",
            ),
            refused(503, "MESH_GATE_CLOSED"),
            refused(409, "MESH_SPAWN_IN_PROGRESS"),
            refused(500, "INTERNAL"),
        ] {
            assert!(is_transient(&transient), "{transient}");
        }
        for typed in [
            AppError::coded(StatusCode::BAD_GATEWAY, "MESH_PEER_CLONE_FAILED", "x")
                .with_public_details(json!({ "clone_error": { "code": "auth_failed" } })),
            refused(400, "PROVIDER_NOT_AUTHENTICATED"),
            refused(404, "NOT_FOUND"),
            AppError::coded(StatusCode::NOT_FOUND, "MESH_UNKNOWN_MACHINE", "x"),
            AppError::BadRequest("bad".into()),
        ] {
            assert!(!is_transient(&typed), "{typed}");
        }
    }

    #[test]
    fn a_typed_error_keeps_its_code_and_details() {
        let error = launch_error(
            &AppError::coded(
                StatusCode::BAD_GATEWAY,
                "MESH_PEER_CLONE_FAILED",
                "no access",
            )
            .with_public_details(json!({ "clone_error": { "code": "auth_failed" } })),
        );
        assert_eq!(error.code, "MESH_PEER_CLONE_FAILED");
        assert_eq!(error.details.unwrap()["clone_error"]["code"], "auth_failed");
    }

    #[test]
    fn backoff_doubles_from_thirty_seconds_to_five_minutes() {
        assert_eq!(
            (1..=6).map(backoff_secs).collect::<Vec<_>>(),
            vec![30, 60, 120, 240, 300, 300]
        );
        assert_eq!(backoff_secs(0), 30);
        assert_eq!(backoff_secs(10_000), 300);
    }

    use super::super::test_support::{launch, mesh, queued, FakePeer, Next, OFFLINE, ONLINE};
    use super::super::{outcome, routes, store};

    async fn state_of(state: &AppState, uuid: &str) -> (LaunchState, i64, bool) {
        let row = store::get(&state.read_pool, uuid).await.unwrap().unwrap();
        (row.state, row.attempts, row.sent_at.is_some())
    }

    #[tokio::test]
    async fn a_lost_answer_is_retried_under_the_same_key_and_creates_one_conversation() {
        let (state, project) = mesh().await;
        let item = launch(ONLINE, project);
        queued(&state, &item).await;
        let peer = FakePeer::new(vec![Next::LoseAnswer]);

        let first = deliver_through(&state, &item.uuid, &peer).await.unwrap();
        assert!(
            matches!(first, Delivery::Retrying(ref e) if e.code == "MESH_PEER_OUTCOME_UNKNOWN")
        );
        // Waiting again, past the point where it can be cancelled.
        assert_eq!(
            state_of(&state, &item.uuid).await,
            (LaunchState::Waiting, 1, true)
        );
        assert!(!store::cancel(&state.write_pool, &item.uuid).await.unwrap());
        let row = store::get(&state.read_pool, &item.uuid)
            .await
            .unwrap()
            .unwrap();
        assert!(row.next_attempt_at.is_some(), "backs off");

        let second = deliver_through(&state, &item.uuid, &peer).await.unwrap();
        let Delivery::Delivered {
            conversation_uuid, ..
        } = second
        else {
            panic!("expected delivery, got {second:?}");
        };
        assert_eq!(peer.conversations(), 1);
        // The retry asked first and got the conversation back: nothing was
        // cloned or sent again.
        let requests = peer.requests.lock().unwrap().clone();
        assert_eq!(requests.len(), 1);
        assert_eq!(*peer.projects.lock().unwrap(), 1);
        assert_eq!(
            requests[0].idempotency_key.as_deref(),
            Some(item.uuid.as_str())
        );
        assert!(requests[0].source_session_uuid.is_none());
        let row = store::get(&state.read_pool, &item.uuid)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(row.state, LaunchState::Delivered);
        assert_eq!(row.delivered_conversation_uuid, conversation_uuid);
        assert!(row.delivered_session_uuid.is_some());
        // Settled: nothing more to deliver, cancel or retry.
        assert_eq!(
            deliver_through(&state, &item.uuid, &peer).await.unwrap(),
            Delivery::NotClaimed
        );
        assert!(!store::retry(&state.write_pool, &item.uuid).await.unwrap());
    }

    #[tokio::test]
    async fn a_typed_refusal_fails_the_launch_until_retried() {
        let (state, project) = mesh().await;
        let item = launch(ONLINE, project);
        queued(&state, &item).await;
        let peer = FakePeer::new(vec![]);
        *peer.project_error.lock().unwrap() = Some(
            AppError::coded(
                StatusCode::BAD_GATEWAY,
                "MESH_PEER_CLONE_FAILED",
                "no access",
            )
            .with_public_details(json!({ "clone_error": { "code": "auth_failed" } })),
        );

        let outcome = deliver_through(&state, &item.uuid, &peer).await.unwrap();
        assert!(matches!(outcome, Delivery::Failed(ref e) if e.code == "MESH_PEER_CLONE_FAILED"));
        let view = store::get(&state.read_pool, &item.uuid)
            .await
            .unwrap()
            .unwrap()
            .into_view()
            .unwrap();
        assert_eq!(view.state, LaunchState::Failed);
        assert!(!view.sent, "nothing left for the machine");
        let error = view.last_error.unwrap();
        assert_eq!(error.details.unwrap()["clone_error"]["code"], "auth_failed");
        assert_eq!(peer.conversations(), 0);

        // Retry puts it back in line; it goes through this time.
        assert!(store::retry(&state.write_pool, &item.uuid).await.unwrap());
        let outcome = deliver_through(&state, &item.uuid, &peer).await.unwrap();
        assert!(matches!(outcome, Delivery::Delivered { .. }));
        assert_eq!(peer.conversations(), 1);
    }

    #[tokio::test]
    async fn a_refusal_after_sending_still_fails_and_can_be_cancelled() {
        let (state, project) = mesh().await;
        let item = launch(ONLINE, project);
        queued(&state, &item).await;
        let refused = AppError::coded(StatusCode::BAD_GATEWAY, "MESH_PEER_REFUSED", "x")
            .with_public_details(json!({ "status": 400, "code": "PROVIDER_NOT_AUTHENTICATED" }));
        let peer = FakePeer::new(vec![Next::Refuse(refused)]);
        let outcome = deliver_through(&state, &item.uuid, &peer).await.unwrap();
        assert!(matches!(outcome, Delivery::Failed(_)));
        // Retried while its machine is away, it can still be cancelled.
        assert!(store::retry(&state.write_pool, &item.uuid).await.unwrap());
        assert_eq!(
            state_of(&state, &item.uuid).await,
            (LaunchState::Waiting, 1, false)
        );
        assert!(store::cancel(&state.write_pool, &item.uuid).await.unwrap());
        assert_eq!(state_of(&state, &item.uuid).await.0, LaunchState::Cancelled);
    }

    #[tokio::test]
    async fn cancelling_while_delivering_sends_nothing() {
        let (state, project) = mesh().await;
        let item = launch(ONLINE, project);
        queued(&state, &item).await;
        let peer = FakePeer::new(vec![]);
        *peer.cancel_during.lock().unwrap() = Some((state.clone(), item.uuid.clone()));

        let outcome = deliver_through(&state, &item.uuid, &peer).await.unwrap();
        assert_eq!(outcome, Delivery::Cancelled);
        assert!(peer.requests.lock().unwrap().is_empty());
        assert_eq!(
            state_of(&state, &item.uuid).await,
            (LaunchState::Cancelled, 1, false)
        );
    }

    #[tokio::test]
    async fn an_unpaired_target_fails_what_waits_for_it() {
        let (state, project) = mesh().await;
        let waiting = launch(OFFLINE, project);
        let other = launch(ONLINE, project);
        queued(&state, &waiting).await;
        queued(&state, &other).await;
        super::super::on_node_unpaired(&state, OFFLINE)
            .await
            .unwrap();
        let row = store::get(&state.read_pool, &waiting.uuid)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(row.state, LaunchState::Failed);
        assert_eq!(row.last_error_code.as_deref(), Some("MESH_NODE_UNPAIRED"));
        assert_eq!(state_of(&state, &other.uuid).await.0, LaunchState::Waiting);
    }

    #[tokio::test]
    async fn only_due_launches_are_listed_for_delivery_and_a_comeback_lifts_backoff() {
        let (state, project) = mesh().await;
        let item = launch(OFFLINE, project);
        queued(&state, &item).await;
        sqlx::query("UPDATE mesh_launch_queue SET next_attempt_at = '2999-01-01T00:00:00Z'")
            .execute(&state.write_pool)
            .await
            .unwrap();
        assert!(store::due(&state.read_pool).await.unwrap().is_empty());
        store::clear_backoff(&state.write_pool, &[OFFLINE.to_string()])
            .await
            .unwrap();
        assert_eq!(
            store::due(&state.read_pool).await.unwrap(),
            vec![(item.uuid.clone(), OFFLINE.to_string())]
        );
    }

    #[tokio::test]
    async fn the_routes_cancel_and_refuse_what_already_left() {
        use axum::body::Body;
        use axum::http::Request;
        use tower::ServiceExt;

        let (state, project) = mesh().await;
        let item = launch(OFFLINE, project);
        queued(&state, &item).await;
        let call = |method: &str, path: String| {
            Request::builder()
                .method(method)
                .uri(path)
                .body(Body::empty())
                .unwrap()
        };
        let app = routes::router().with_state(state.clone());
        let listed = app
            .clone()
            .oneshot(call("GET", "/api/mesh/queue".into()))
            .await
            .unwrap();
        assert_eq!(listed.status(), StatusCode::OK);
        let bytes = axum::body::to_bytes(listed.into_body(), usize::MAX)
            .await
            .unwrap();
        let listed: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(listed[0]["target_name"], "laptop");
        assert_eq!(listed[0]["state"], "waiting");

        let retry = app
            .clone()
            .oneshot(call("POST", format!("/api/mesh/queue/{}/retry", item.uuid)))
            .await
            .unwrap();
        assert_eq!(retry.status(), StatusCode::CONFLICT);
        let cancel = app
            .clone()
            .oneshot(call("DELETE", format!("/api/mesh/queue/{}", item.uuid)))
            .await
            .unwrap();
        assert_eq!(cancel.status(), StatusCode::OK);
        let again = app
            .oneshot(call("DELETE", format!("/api/mesh/queue/{}", item.uuid)))
            .await
            .unwrap();
        assert_eq!(again.status(), StatusCode::CONFLICT);
    }

    /// S23: a machine that predates queued launches is found out before
    /// anything is cloned there, with a typed error.
    #[tokio::test]
    async fn an_older_machine_fails_the_launch_before_any_clone() {
        let (state, project) = mesh().await;
        let item = launch(ONLINE, project);
        queued(&state, &item).await;
        let peer = FakePeer::new(vec![]);
        *peer.predates.lock().unwrap() = true;

        let outcome = deliver_through(&state, &item.uuid, &peer).await.unwrap();
        assert!(
            matches!(outcome, Delivery::Failed(ref e) if e.code == "MESH_PEER_UPGRADE_REQUIRED"),
            "{outcome:?}"
        );
        assert_eq!(*peer.projects.lock().unwrap(), 0, "nothing cloned there");
        assert!(peer.requests.lock().unwrap().is_empty());
        assert_eq!(
            state_of(&state, &item.uuid).await,
            (LaunchState::Failed, 1, false)
        );
    }

    async fn expire_lease(state: &AppState, uuid: &str) {
        sqlx::query(
            "UPDATE mesh_launch_queue SET lease_until = '2000-01-01T00:00:00Z' WHERE uuid = ?",
        )
        .bind(uuid)
        .execute(&state.write_pool)
        .await
        .unwrap();
    }

    /// S11: a delivery stuck past its lease is taken back to waiting by the
    /// queue's pass, and its late writes no longer move the launch.
    #[tokio::test]
    async fn an_expired_delivery_waits_again_and_its_late_writes_are_refused() {
        let (state, project) = mesh().await;
        let item = launch(ONLINE, project);
        queued(&state, &item).await;
        let stuck = store::claim(&state.write_pool, &item.uuid)
            .await
            .unwrap()
            .unwrap();
        // Still within its lease: left alone.
        assert!(store::reclaim_expired(&state.write_pool)
            .await
            .unwrap()
            .is_empty());
        expire_lease(&state, &item.uuid).await;
        assert_eq!(
            store::reclaim_expired(&state.write_pool).await.unwrap(),
            vec![item.uuid.clone()]
        );
        assert_eq!(state_of(&state, &item.uuid).await.0, LaunchState::Waiting);

        let next = store::claim(&state.write_pool, &item.uuid)
            .await
            .unwrap()
            .unwrap();
        assert_ne!(next, stuck);
        assert!(!store::mark_sent(&state.write_pool, &item.uuid, &stuck)
            .await
            .unwrap());
        let error = LaunchError {
            code: "MESH_PEER_UNREACHABLE".into(),
            message: "late".into(),
            details: None,
        };
        assert!(
            !store::attempt_failed(&state.write_pool, &item.uuid, &stuck, &error, None)
                .await
                .unwrap()
        );
        assert!(!store::release_lease(
            &state.write_pool,
            &item.uuid,
            &stuck,
            "2999-01-01T00:00:00Z"
        )
        .await
        .unwrap());
        assert_eq!(
            state_of(&state, &item.uuid).await,
            (LaunchState::Delivering, 2, false)
        );
        // The delivery holding the lease now completes it.
        assert!(store::mark_sent(&state.write_pool, &item.uuid, &next)
            .await
            .unwrap());
    }

    /// S21: a launch delivered while its first prompt was starting learns
    /// later that the prompt did not start, and shows it.
    #[tokio::test]
    async fn a_first_prompt_that_fails_after_delivery_is_reported_later() {
        let (state, project) = mesh().await;
        let item = launch(ONLINE, project);
        queued(&state, &item).await;
        let peer = FakePeer::new(vec![Next::Pending]);
        let outcome = deliver_through(&state, &item.uuid, &peer).await.unwrap();
        assert!(matches!(outcome, Delivery::Delivered { warning: None, .. }));
        let pending = store::outcome_pending(&state.read_pool).await.unwrap();
        assert_eq!(pending.len(), 1);
        let since = pending[0].2.clone();

        // Still starting there: asked again later.
        outcome::check_through(&state, &item.uuid, &since, &peer)
            .await
            .unwrap();
        let row = store::get(&state.read_pool, &item.uuid)
            .await
            .unwrap()
            .unwrap();
        assert!(row.last_error_code.is_none());
        assert!(row.next_attempt_at.is_some());
        assert!(store::outcome_pending(&state.read_pool)
            .await
            .unwrap()
            .is_empty());

        peer.outcomes
            .lock()
            .unwrap()
            .insert(item.uuid.clone(), Some("the agent could not start".into()));
        outcome::check_through(&state, &item.uuid, &since, &peer)
            .await
            .unwrap();
        let row = store::get(&state.read_pool, &item.uuid)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(row.state, LaunchState::Delivered);
        assert_eq!(
            row.last_error_code.as_deref(),
            Some("MESH_LAUNCH_PROMPT_NOT_STARTED")
        );
        assert!(row
            .last_error
            .unwrap()
            .contains("the agent could not start"));
        // Known now: never asked for again.
        let since: Option<String> = sqlx::query_scalar(
            "SELECT outcome_pending_since FROM mesh_launch_queue WHERE uuid = ?",
        )
        .bind(&item.uuid)
        .fetch_one(&state.read_pool)
        .await
        .unwrap();
        assert_eq!(since, None);
    }
}
