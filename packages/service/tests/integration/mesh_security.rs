//! Mesh credentials across machines: introductions, the startup gate,
//! provisioning races and unpairing with revocations still to deliver.

use std::sync::Arc;

use cadencr_service::domain::mesh::machine_key::MachineKey;
use cadencr_service::domain::mesh::wire::{NodeAdvert, ProvisionRequest};
use cadencr_service::domain::mesh::{devices, peers, revocations, revoke, sync, unpair};
use cadencr_service::domain::remote::repo as remote_repo;
use reqwest::StatusCode;
use serde_json::{json, Value};

use super::mesh::{device_client, machine, machine_at, pair, Machine};

/// The node token `from` holds to call `to`.
pub(super) async fn node_token(from: &Machine, to: &Machine) -> String {
    let peer = peers::get(&from.state.read_pool, &to.id().await)
        .await
        .unwrap()
        .unwrap();
    let pepper = from.state.mesh.remote.pepper().unwrap();
    sync::outbound_token(&pepper, &peer).unwrap().unwrap()
}

pub(super) async fn introduce(on: &Machine, token: &str, node: &NodeAdvert) -> (StatusCode, Value) {
    let response = device_client()
        .post(on.url("/api/mesh/introduce"))
        .header("x-cadencr-node-token", token)
        .json(&json!({ "node": node }))
        .send()
        .await
        .unwrap();
    let status = response.status();
    (status, response.json().await.unwrap_or(Value::Null))
}

pub(super) async fn node_get(on: &Machine, token: &str, path: &str) -> StatusCode {
    device_client()
        .get(on.url(path))
        .header("x-cadencr-node-token", token)
        .send()
        .await
        .unwrap()
        .status()
}

/// A machine nobody here knows, and the key only it holds.
pub(super) fn stranger() -> (NodeAdvert, MachineKey) {
    let dir = tempfile::tempdir().unwrap();
    let key = MachineKey::load_or_create(&dir.path().join("node.key")).unwrap();
    let advert = NodeAdvert {
        id: uuid::Uuid::new_v4().to_string(),
        name: "stranger".into(),
        os: "linux".into(),
        arch: "x86_64".into(),
        cadencr_version: "9.9.9".into(),
        headless: true,
        capabilities: None,
        urls: Vec::new(),
        fingerprint: None,
        version: "2026-12-12 10:00:00".into(),
        key: Some(key.public().to_string()),
    };
    (advert, key)
}

/// C cannot obtain a token in the name of a machine B reaches itself, and a
/// token it obtained for another machine dies with C's unpairing.
#[tokio::test]
async fn an_introduction_never_mints_a_known_machine_nor_outlives_its_introducer() {
    let a = machine(true).await;
    let b = machine(true).await;
    let c = machine(true).await;
    pair(&a, &b).await;
    pair(&c, &b).await;
    b.sync().await;
    let c_on_b = node_token(&c, &b).await;

    let a_advert = peers::get(&b.state.read_pool, &a.id().await)
        .await
        .unwrap()
        .unwrap()
        .advert();
    let (status, body) = introduce(&b, &c_on_b, &a_advert).await;
    assert_eq!(status, StatusCode::CONFLICT, "{body}");
    assert_eq!(body["code"], "MESH_INTRODUCTION_NOT_NEEDED");

    let (stranger, stranger_key) = stranger();
    let (status, body) = introduce(&b, &c_on_b, &stranger).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let context = sync::introduction_context(&b.id().await, &stranger.id);
    let introduced = stranger_key
        .open(&context, body["sealed_token"].as_str().unwrap())
        .unwrap();
    assert_eq!(
        node_get(&b, &introduced, "/api/mesh/nodes").await,
        StatusCode::OK
    );
    unpair::unpair(&b.state.mesh_context(), &c.id().await, false)
        .await
        .unwrap();
    assert_eq!(
        node_get(&b, &introduced, "/api/mesh/nodes").await,
        StatusCode::UNAUTHORIZED
    );

    for machine in [&a, &b, &c] {
        machine.state.mesh.remote.stop().await;
    }
}

/// While a restarted machine waits for its peers' revocations, a peer can
/// sync with it but not have it introduce anyone.
#[tokio::test]
async fn a_closed_gate_lets_only_the_sync_exchange_through() {
    let b = machine(true).await;
    let c = machine(true).await;
    pair(&c, &b).await;
    b.sync().await;
    let c_on_b = node_token(&c, &b).await;
    b.state.mesh.remote.stop().await;

    let restarted = machine_at(Arc::clone(&b.root), b.port, false).await;
    restarted.state.mesh.node.net().gate.close_for_startup();
    restarted
        .state
        .mesh
        .remote
        .start(&restarted.state.mesh_context())
        .await
        .unwrap();
    let (status, body) = introduce(&restarted, &c_on_b, &stranger().0).await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE, "{body}");
    assert_eq!(body["code"], "MESH_GATE_CLOSED");
    c.sync().await;
    let b_on_c = peers::get(&c.state.read_pool, &b.id().await)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(b_on_c.last_error, None, "the sync itself went through");

    restarted.state.mesh.remote.stop().await;
    c.state.mesh.remote.stop().await;
}

/// A provisioning request the middleware admitted before the machine was
/// unpaired creates nothing once the unpairing holds.
#[tokio::test]
async fn provisioning_rechecks_the_unpairing_of_the_machine_asking() {
    let b = machine(true).await;
    let unpaired = uuid::Uuid::new_v4().to_string();
    sqlx::query(
        "INSERT INTO mesh_revocations (kind, subject, revoked_at, origin_node_id) \
         VALUES ('node', ?, '2026-12-12T10:00:00.000Z', ?)",
    )
    .bind(&unpaired)
    .bind(b.id().await)
    .execute(&b.state.write_pool)
    .await
    .unwrap();
    let request = ProvisionRequest {
        device_uuid: uuid::Uuid::new_v4().to_string(),
        label: "phone".into(),
    };
    let pepper = b.state.mesh.remote.pepper().unwrap();
    let error = devices::provision(&b.state.mesh, &unpaired, &request, &pepper)
        .await
        .unwrap_err();
    assert_eq!(error.to_string(), "This machine was unpaired from the mesh");
    let rows = remote_repo::active_ids_provisioned_by(&b.state.read_pool, &unpaired)
        .await
        .unwrap();
    assert!(rows.is_empty());
    b.state.mesh.remote.stop().await;
}

/// Two bundles asked at once provision the device once on the peer, and
/// the token both hand out is the one the peer accepts.
#[tokio::test]
async fn concurrent_bundles_provision_a_device_once() {
    let b = machine(true).await;
    let c = machine(true).await;
    pair(&b, &c).await;
    b.sync().await;
    let phone = b.pair_device().await;
    let (first, second) = tokio::join!(
        b.get("/api/mesh/device-bundle", &phone),
        b.get("/api/mesh/device-bundle", &phone)
    );
    let c_id = c.id().await;
    let token_on_c = |bundle: &Value| {
        bundle["machines"]
            .as_array()
            .unwrap()
            .iter()
            .find(|machine| machine["node_id"] == c_id.as_str())
            .unwrap()["device_token"]
            .as_str()
            .unwrap()
            .to_string()
    };
    assert_eq!(token_on_c(&first.1), token_on_c(&second.1));
    let provisioned: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM remote_audit WHERE event = 'mesh_device_provisioned'",
    )
    .fetch_one(&c.state.read_pool)
    .await
    .unwrap();
    assert_eq!(provisioned, 1);
    assert_eq!(
        c.get("/api/mesh/nodes", &token_on_c(&first.1)).await.0,
        StatusCode::OK
    );
    b.state.mesh.remote.stop().await;
    c.state.mesh.remote.stop().await;
}

/// A phone revoked on A just before B is unpaired: the unpairing first
/// delivers the revocation to B, refuses while B cannot be reached, and
/// goes ahead when told to.
#[tokio::test]
async fn unpairing_first_delivers_the_revocations_the_machine_lacks() {
    let a = machine(true).await;
    let b = machine(true).await;
    let c = machine(true).await;
    pair(&a, &b).await;
    pair(&c, &a).await;
    a.sync().await;
    let (b_id, c_id) = (b.id().await, c.id().await);
    let phone = a.pair_device().await;
    let (_, bundle) = a.get("/api/mesh/device-bundle", &phone).await;
    let phone_on_b = bundle["machines"]
        .as_array()
        .unwrap()
        .iter()
        .find(|machine| machine["node_id"] == b_id.as_str())
        .unwrap()["device_token"]
        .as_str()
        .unwrap()
        .to_string();
    assert_eq!(
        b.get("/api/mesh/nodes", &phone_on_b).await.0,
        StatusCode::OK
    );
    let phone_row = remote_repo::list_active_devices(&a.state.read_pool, &Default::default())
        .await
        .unwrap()
        .into_iter()
        .find(|device| device.provisioned_by.is_none())
        .unwrap();
    assert!(
        revoke::revoke_device_everywhere(&a.state.mesh_context(), phone_row.id)
            .await
            .unwrap()
    );

    // B is offline: unpairing it would leave the phone working there.
    b.state.mesh.remote.stop().await;
    let refused = unpair::unpair(&a.state.mesh_context(), &b_id, false)
        .await
        .unwrap_err();
    assert!(
        refused
            .to_string()
            .contains("has not received 1 revocation"),
        "{refused}"
    );
    assert!(a.peer_ids().await.contains(&b_id));
    // Forced, an offline machine is unpaired anyway.
    c.state.mesh.remote.stop().await;
    unpair::unpair(&a.state.mesh_context(), &c_id, true)
        .await
        .unwrap();
    assert!(!a.peer_ids().await.contains(&c_id));

    // Back online, B gets the revocation before it is cut off.
    b.state
        .mesh
        .remote
        .start(&b.state.mesh_context())
        .await
        .unwrap();
    assert_eq!(
        b.get("/api/mesh/nodes", &phone_on_b).await.0,
        StatusCode::OK
    );
    unpair::unpair(&a.state.mesh_context(), &b_id, false)
        .await
        .unwrap();
    assert_eq!(
        b.get("/api/mesh/nodes", &phone_on_b).await.0,
        StatusCode::UNAUTHORIZED
    );

    a.state.mesh.remote.stop().await;
    b.state.mesh.remote.stop().await;
}

/// Revoke the phone `on` paired last (the only one not provisioned).
pub(super) async fn revoke_latest_phone(on: &Machine) {
    let phone = remote_repo::list_active_devices(&on.state.read_pool, &Default::default())
        .await
        .unwrap()
        .into_iter()
        .filter(|device| device.provisioned_by.is_none())
        .max_by_key(|device| device.id)
        .unwrap();
    assert!(
        revoke::revoke_device_everywhere(&on.state.mesh_context(), phone.id)
            .await
            .unwrap()
    );
}

#[tokio::test]
async fn only_an_acknowledged_sync_counts_revocations_delivered() {
    let a = machine(true).await;
    let b = machine(true).await;
    pair(&a, &b).await;
    a.sync().await;
    let b_id = b.id().await;
    let pending = || async {
        revocations::pending_for(&a.state.read_pool, &b_id)
            .await
            .unwrap()
    };
    a.pair_device().await;
    revoke_latest_phone(&a).await;
    assert_eq!(pending().await, 1);

    // A answers B's sync with the revocation, but nothing says the answer
    // arrived: still pending.
    b.sync().await;
    assert_eq!(pending().await, 1);
    // B acknowledges the sync A starts.
    a.sync().await;
    assert_eq!(pending().await, 0);

    // A machine this one cannot call is not marked failing by the attempt.
    a.pair_device().await;
    revoke_latest_phone(&a).await;
    peers::set_outbound_token(&a.state.write_pool, &b_id, None)
        .await
        .unwrap();
    let refused = unpair::unpair(&a.state.mesh_context(), &b_id, false)
        .await
        .unwrap_err();
    assert!(
        refused
            .to_string()
            .contains("has not received 1 revocation"),
        "{refused}"
    );
    let held = peers::get(&a.state.read_pool, &b_id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(held.last_error, None);

    a.state.mesh.remote.stop().await;
    b.state.mesh.remote.stop().await;
}
