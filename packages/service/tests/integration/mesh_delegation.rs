//! Who may hand a device its tokens on other machines, and an unpairing that
//! must not leave a revocation behind.

use cadencr_service::domain::mesh::{peers, revocations, unpair};
use reqwest::StatusCode;
use serde_json::Value;

use super::mesh::{machine, pair, Machine};
use super::mesh_security::revoke_latest_phone;

fn entry<'a>(bundle: &'a Value, node_id: &str) -> &'a Value {
    bundle["machines"]
        .as_array()
        .unwrap()
        .iter()
        .find(|machine| machine["node_id"] == node_id)
        .unwrap()
}

async fn provisioned_on(machine: &Machine) -> i64 {
    sqlx::query_scalar("SELECT COUNT(*) FROM remote_audit WHERE event = 'mesh_device_provisioned'")
        .fetch_one(&machine.state.read_pool)
        .await
        .unwrap()
}

/// A phone paired with A holds, through A, a token on B. B hands it none on
/// C: C would record B as its issuer, and the token would outlive A's
/// unpairing, which revokes only what A provisioned.
#[tokio::test]
async fn only_the_machine_a_device_paired_with_hands_it_tokens_elsewhere() {
    let a = machine(true).await;
    let b = machine(true).await;
    let c = machine(true).await;
    pair(&a, &b).await;
    pair(&b, &c).await;
    let (b_id, c_id) = (b.id().await, c.id().await);
    let phone = a.pair_device().await;
    let (status, bundle) = a.get("/api/mesh/device-bundle", &phone).await;
    assert_eq!(status, StatusCode::OK, "{bundle}");
    let phone_on_b = entry(&bundle, &b_id)["device_token"]
        .as_str()
        .unwrap()
        .to_string();

    let (status, through_b) = b.get("/api/mesh/device-bundle", &phone_on_b).await;
    assert_eq!(status, StatusCode::OK, "{through_b}");
    let on_c = entry(&through_b, &c_id);
    assert!(on_c["device_token"].is_null(), "{on_c}");
    assert_eq!(on_c["error"]["code"], "MESH_DEVICE_PAIRED_ELSEWHERE");
    assert_eq!(provisioned_on(&c).await, 0);

    // A device paired with B itself still gets its token on C.
    let own = b.pair_device().await;
    let (_, bundle) = b.get("/api/mesh/device-bundle", &own).await;
    assert!(
        entry(&bundle, &c_id)["device_token"].is_string(),
        "{bundle}"
    );

    for machine in [&a, &b, &c] {
        machine.state.mesh.remote.stop().await;
    }
}

/// A phone revoked after the unpairing delivered what B lacked, before it
/// removes B: the removal refuses, nothing removed, and the next attempt
/// delivers it first.
#[tokio::test]
async fn an_unpairing_refuses_a_revocation_made_after_its_delivery() {
    let a = machine(true).await;
    let b = machine(true).await;
    pair(&a, &b).await;
    a.sync().await;
    let b_id = b.id().await;
    let peer = peers::get(&a.state.read_pool, &b_id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        revocations::pending_for(&a.state.read_pool, &b_id)
            .await
            .unwrap(),
        0,
        "the delivery step finds nothing to send"
    );

    a.pair_device().await;
    revoke_latest_phone(&a).await;
    let refused = unpair::remove(&a.state.mesh_context(), &peer, false)
        .await
        .unwrap_err();
    assert!(
        refused
            .to_string()
            .contains("has not received 1 revocation(s) made while this unpairing ran"),
        "{refused}"
    );
    assert!(a.peer_ids().await.contains(&b_id));

    unpair::unpair(&a.state.mesh_context(), &b_id, false)
        .await
        .unwrap();
    assert!(!a.peer_ids().await.contains(&b_id));
    assert_eq!(
        revocations::pending_for(&a.state.read_pool, &b_id)
            .await
            .unwrap(),
        0
    );

    a.state.mesh.remote.stop().await;
    b.state.mesh.remote.stop().await;
}
