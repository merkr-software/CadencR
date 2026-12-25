//! One delivery of a queued launch: the shared server-side spawn path (find
//! or clone the project there, then `POST /api/mesh/sessions`) under the
//! launch's uuid as idempotency key. Transient failures put it back to
//! waiting with a bounded backoff; typed ones fail it.

use super::attempt::{Claimed, PeerSide};
use super::model::{Delivery, LaunchState};
use super::store::{self, LaunchRow, Lease};
use super::{notify, retry, schedule_link};
use crate::app_state::AppState;
use crate::domain::mcp::control::{find_or_clone_origin, ProjectOrigin};
use crate::domain::mesh::peer_api::PeerApi;
use crate::domain::mesh::session_wire::{PeerSpawnRequest, PeerSpawnResponse};
use crate::error::AppError;

/// The paired machine itself, called with this machine's node token.
pub(crate) struct LivePeer<'a>(pub(crate) &'a AppState);

#[async_trait::async_trait]
impl PeerSide for LivePeer<'_> {
    async fn lookup(&self, row: &LaunchRow) -> Result<PeerSpawnResponse, AppError> {
        let peer = PeerApi::connect(self.0, &row.target_node_id).await?;
        peer.look_up_spawn(&row.uuid).await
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
        peer.spawn(request).await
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
    match run(state, uuid, &lease, peer).await {
        Ok(delivery) => Ok(delivery),
        Err(error) => {
            // Hand it back now rather than when its lease runs out.
            let released =
                store::release_lease(&state.write_pool, uuid, &lease, &retry::retry_at(1)).await;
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

async fn run(
    state: &AppState,
    uuid: &str,
    lease: &Lease,
    peer: &impl PeerSide,
) -> Result<Delivery, AppError> {
    let row = store::get(&state.read_pool, uuid)
        .await?
        .ok_or_else(|| AppError::internal(format!("queued launch {uuid} vanished")))?;
    let claim = Claimed {
        state,
        row,
        lease,
        peer,
    };
    let delivery = claim.deliver().await?;
    let status = match &delivery {
        Delivery::Delivered { .. } => LaunchState::Delivered,
        Delivery::Retrying(_) => LaunchState::Waiting,
        Delivery::Failed(_) => LaunchState::Failed,
        Delivery::Cancelled => LaunchState::Cancelled,
        // Its lease ran out: the next delivery owns it.
        Delivery::NotClaimed => return Ok(delivery),
    };
    notify(state, uuid, status);
    schedule_link::launch_settled(state, &claim.row, &delivery).await?;
    Ok(delivery)
}

#[cfg(test)]
mod tests {
    use axum::http::StatusCode;
    use serde_json::json;

    use super::super::model::LaunchError;
    use super::super::test_support::{
        launch, mesh, queued, refused, FakePeer, Next, OFFLINE, ONLINE,
    };
    use super::super::{outcome, routes, store};
    use super::*;
    use crate::domain::mesh::wire::RevocationKind;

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
    async fn a_failed_write_releases_the_lease_and_replays_the_receipt_once() {
        let (state, project) = mesh().await;
        let item = launch(ONLINE, project);
        let uuid = &item.uuid;
        queued(&state, &item).await;
        let peer = FakePeer::new(vec![]);
        let mut events = state.mesh.net().subscribe_queue();
        sqlx::query(
            "CREATE TRIGGER reject_receipt BEFORE UPDATE OF state ON mesh_launch_queue
             WHEN NEW.state = 'delivered' AND NEW.attempts = 1
             BEGIN SELECT RAISE(FAIL, 'reject receipt'); END",
        )
        .execute(&state.write_pool)
        .await
        .unwrap();

        let error = deliver_through(&state, uuid, &peer).await.unwrap_err();
        assert!(error.to_string().contains("reject receipt"), "{error}");
        assert_eq!(
            state_of(&state, uuid).await,
            (LaunchState::Waiting, 1, true)
        );
        assert_eq!(events.try_recv().unwrap().state, LaunchState::Delivering);
        assert_eq!(events.try_recv().unwrap().state, LaunchState::Waiting);

        let (one, two) = tokio::join!(
            deliver_through(&state, uuid, &peer),
            deliver_through(&state, uuid, &peer),
        );
        let results = [one.unwrap(), two.unwrap()];
        assert!(results.contains(&Delivery::NotClaimed));
        assert!(results
            .iter()
            .any(|outcome| matches!(outcome, Delivery::Delivered { .. })));
        assert_eq!(events.try_recv().unwrap().state, LaunchState::Delivering);
        assert_eq!(events.try_recv().unwrap().state, LaunchState::Delivered);
        assert!(events.is_empty());
        assert_eq!(
            state_of(&state, uuid).await,
            (LaunchState::Delivered, 2, true)
        );
        assert_eq!(peer.requests.lock().unwrap().len(), 1);
        assert_eq!(*peer.projects.lock().unwrap(), 1);
    }

    /// A machine back from a restart refuses while it syncs with its peers
    /// (`MESH_GATE_CLOSED`): asked again within seconds, without counting
    /// an attempt; a gate that stays closed past the quick window counts.
    #[tokio::test]
    async fn a_machine_still_syncing_is_asked_again_soon_without_counting() {
        let (state, project) = mesh().await;
        let item = launch(ONLINE, project);
        queued(&state, &item).await;
        let peer = FakePeer::new(vec![]);
        let next_attempt_in = |row: &LaunchRow| {
            let at = row.next_attempt_at.as_deref().unwrap();
            let at = chrono::DateTime::parse_from_rfc3339(at).unwrap();
            (at.with_timezone(&chrono::Utc) - chrono::Utc::now()).num_seconds()
        };

        for _ in 0..2 {
            *peer.lookup_error.lock().unwrap() = Some(refused(503, "MESH_GATE_CLOSED"));
            let outcome = deliver_through(&state, &item.uuid, &peer).await.unwrap();
            assert!(matches!(outcome, Delivery::Retrying(_)), "{outcome:?}");
            let row = store::get(&state.read_pool, &item.uuid)
                .await
                .unwrap()
                .unwrap();
            assert_eq!(row.attempts, 0, "a closed gate is not an attempt");
            assert!(next_attempt_in(&row) <= 5, "{:?}", row.next_attempt_at);
        }

        // Still closed two minutes later: it counts, and backs off.
        sqlx::query(
            "UPDATE mesh_launch_queue SET last_error_details = json_set(last_error_details,
                '$.gate_closed_since', '2000-01-01T00:00:00Z') WHERE uuid = ?",
        )
        .bind(&item.uuid)
        .execute(&state.write_pool)
        .await
        .unwrap();
        *peer.lookup_error.lock().unwrap() = Some(refused(503, "MESH_GATE_CLOSED"));
        deliver_through(&state, &item.uuid, &peer).await.unwrap();
        let row = store::get(&state.read_pool, &item.uuid)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(row.attempts, 1);
        assert!(next_attempt_in(&row) > 20, "{:?}", row.next_attempt_at);

        // The gate opened: delivered on the next attempt.
        let outcome = deliver_through(&state, &item.uuid, &peer).await.unwrap();
        assert!(matches!(outcome, Delivery::Delivered { .. }), "{outcome:?}");
        assert_eq!(state_of(&state, &item.uuid).await.1, 2);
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

    /// A launch delivered to a machine since unpaired leads nowhere: it
    /// leaves the list, where it stood in for its conversation. Clients are
    /// told only once the revocation is stored, as the list reads it: told
    /// while it is enforced, their refetch would still find the launch.
    #[tokio::test]
    async fn a_launch_delivered_to_an_unpaired_machine_leaves_the_list() {
        let (state, project) = mesh().await;
        let item = launch(ONLINE, project);
        queued(&state, &item).await;
        let peer = FakePeer::new(vec![]);
        deliver_through(&state, &item.uuid, &peer).await.unwrap();
        let listed = |state: AppState| async move {
            store::list(&state.read_pool)
                .await
                .unwrap()
                .into_iter()
                .map(|row| row.uuid)
                .collect::<Vec<_>>()
        };
        let mut events = state.mesh.net().subscribe_queue();

        super::super::on_node_unpaired(&state, ONLINE)
            .await
            .unwrap();
        assert_eq!(listed(state.clone()).await, vec![item.uuid.clone()]);
        assert!(
            events.try_recv().is_err(),
            "no refetch before the revocation is stored"
        );

        super::super::super::revoke::revoke_everywhere(&state, RevocationKind::Node, ONLINE)
            .await
            .unwrap();
        assert!(listed(state.clone()).await.is_empty());
        assert_eq!(
            events.try_recv().unwrap().uuid,
            item.uuid,
            "clients re-read it"
        );
        assert!(events.try_recv().is_err(), "one event is enough");
        assert_eq!(state_of(&state, &item.uuid).await.0, LaunchState::Delivered);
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

    #[tokio::test]
    async fn a_late_answer_cannot_settle_a_reclaimed_launch() {
        for answer in [Next::Answer, Next::LoseAnswer] {
            let (state, project) = mesh().await;
            let item = launch(ONLINE, project);
            queued(&state, &item).await;
            let uuid = &item.uuid;
            let mut events = state.mesh.net().subscribe_queue();
            let mut peer = FakePeer::new(vec![answer]);
            peer.hold_answer = Some(Default::default());
            let next = {
                let (created, release) = peer.hold_answer.as_ref().unwrap();
                let first = deliver_through(&state, uuid, &peer);
                tokio::pin!(first);
                tokio::select! {
                    () = created.notified() => {}
                    result = &mut first => panic!("delivery never reached spawn: {result:?}"),
                }
                assert_eq!(events.try_recv().unwrap().state, LaunchState::Delivering);
                assert_eq!(
                    state_of(&state, uuid).await,
                    (LaunchState::Delivering, 1, true)
                );
                assert!(!store::cancel(&state.write_pool, uuid).await.unwrap());
                expire_lease(&state, uuid).await;
                assert_eq!(
                    store::reclaim_expired(&state.write_pool).await.unwrap(),
                    [uuid.as_str()]
                );
                let next = store::claim(&state.write_pool, uuid)
                    .await
                    .unwrap()
                    .unwrap();

                release.notify_one();
                assert_eq!(first.await.unwrap(), Delivery::NotClaimed);
                next
            };
            peer.hold_answer = None;
            assert!(events.is_empty());
            assert_eq!(
                state_of(&state, uuid).await,
                (LaunchState::Delivering, 2, true)
            );
            assert!(matches!(
                run(&state, uuid, &next, &peer).await.unwrap(),
                Delivery::Delivered { .. }
            ));
            assert_eq!(events.try_recv().unwrap().state, LaunchState::Delivered);
            assert!(events.is_empty());
            assert_eq!(peer.requests.lock().unwrap().len(), 1);
            assert_eq!(*peer.projects.lock().unwrap(), 1);
        }
    }

    #[tokio::test]
    async fn a_failed_send_marker_is_an_attempt_failure_and_sends_nothing() {
        let (state, project) = mesh().await;
        let item = launch(ONLINE, project);
        queued(&state, &item).await;
        let peer = FakePeer::new(vec![]);
        sqlx::query(
            "CREATE TRIGGER reject_marker BEFORE UPDATE OF sent_at ON mesh_launch_queue
             WHEN NEW.sent_at IS NOT NULL
             BEGIN SELECT RAISE(FAIL, 'reject send marker'); END",
        )
        .execute(&state.write_pool)
        .await
        .unwrap();
        let delivery = deliver_through(&state, &item.uuid, &peer).await.unwrap();
        assert!(matches!(delivery, Delivery::Failed(_)), "{delivery:?}");
        assert_eq!(
            state_of(&state, &item.uuid).await,
            (LaunchState::Failed, 1, false)
        );
        assert!(peer.requests.lock().unwrap().is_empty());
    }

    /// A failed schedule update cannot take back the delivery or publish it twice.
    #[tokio::test]
    async fn a_schedule_write_failure_follows_the_queue_notification() {
        use crate::domain::schedules::repository::{insert, test_support::daily_new_conversation};

        let (state, project) = mesh().await;
        let schedule = insert(&state.write_pool, daily_new_conversation(project, "09:00"))
            .await
            .unwrap();
        let mut item = launch(ONLINE, project);
        item.schedule_id = Some(schedule.id);
        queued(&state, &item).await;
        sqlx::query("UPDATE schedules SET last_queue_uuid = ? WHERE id = ?")
            .bind(&item.uuid)
            .bind(schedule.id)
            .execute(&state.write_pool)
            .await
            .unwrap();
        sqlx::query(
            "CREATE TRIGGER reject_schedule BEFORE UPDATE OF last_conversation_uuid ON schedules
             BEGIN SELECT RAISE(FAIL, 'reject schedule'); END",
        )
        .execute(&state.write_pool)
        .await
        .unwrap();
        let peer = FakePeer::new(vec![]);
        let mut events = state.mesh.net().subscribe_queue();
        let schedules = state.schedule_events_tx.subscribe();
        let error = deliver_through(&state, &item.uuid, &peer)
            .await
            .unwrap_err();
        assert!(error.to_string().contains("reject schedule"), "{error}");
        assert_eq!(
            state_of(&state, &item.uuid).await,
            (LaunchState::Delivered, 1, true)
        );
        assert_eq!(
            deliver_through(&state, &item.uuid, &peer).await.unwrap(),
            Delivery::NotClaimed
        );
        assert_eq!(events.try_recv().unwrap().state, LaunchState::Delivering);
        assert_eq!(events.try_recv().unwrap().state, LaunchState::Delivered);
        assert!(events.is_empty());
        assert!(schedules.is_empty());
        assert_eq!(peer.requests.lock().unwrap().len(), 1);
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
