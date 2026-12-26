//! Machine keys: a credential issued through an introduction is sealed to
//! the introduced machine, and a machine presenting another key than the one
//! it was paired with is refused until it is unpaired and paired again.

use std::sync::Arc;

use cadencr_service::domain::mesh::{identity_keys, pairing, peers, sync, unpair};
use cadencr_service::domain::remote::repo as remote_repo;
use reqwest::StatusCode;

use super::mesh::{machine, machine_at, pair, Machine};
use super::mesh_security::{introduce, node_get, node_token, stranger};
use crate::common::logs::capture_logs;

async fn live_tokens_for(on: &Machine, node_id: &str) -> i64 {
    sqlx::query_scalar(
        "SELECT COUNT(*) FROM mesh_node_tokens WHERE node_id = ? AND revoked_at IS NULL",
    )
    .bind(node_id)
    .fetch_one(&on.state.read_pool)
    .await
    .unwrap()
}

async fn audited(on: &Machine, event: &str) -> bool {
    remote_repo::recent_audit(&on.state.read_pool, 50)
        .await
        .unwrap()
        .iter()
        .any(|entry| entry.event == event)
}

/// C introduces to B a machine it does not control: B answers a token sealed
/// to that machine's key, which C can neither use nor open; only that
/// machine can. C cannot rebind the machine to a key of its own, and an
/// introducer without machine keys gets a typed refusal.
#[tokio::test]
async fn an_introduced_token_is_usable_only_by_the_introduced_machine() {
    let b = machine(true).await;
    let c = machine(true).await;
    pair(&c, &b).await;
    b.sync().await;
    let (b_id, c_on_b) = (b.id().await, node_token(&c, &b).await);

    let (machine, machine_key) = stranger();
    let (status, body) = introduce(&b, &c_on_b, &machine).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert!(body["token"].is_null(), "no token in clear: {body}");
    let sealed = body["sealed_token"].as_str().unwrap();
    assert_eq!(
        node_get(&b, sealed, "/api/mesh/nodes").await,
        StatusCode::UNAUTHORIZED
    );
    let context = sync::introduction_context(&b_id, &machine.id);
    let c_key = c
        .state
        .mesh
        .node
        .machine_key(&c.state.mesh.pools())
        .await
        .unwrap();
    assert!(c_key.open(&context, sealed).is_err());
    let token = machine_key.open(&context, sealed).unwrap();
    assert_eq!(
        node_get(&b, &token, "/api/mesh/nodes").await,
        StatusCode::OK
    );

    // The same machine under a key C holds: refused, audited, not minted.
    let mut hijack = machine.clone();
    hijack.key = Some(c_key.public().to_string());
    let (status, body) = introduce(&b, &c_on_b, &hijack).await;
    assert_eq!(status, StatusCode::CONFLICT, "{body}");
    assert_eq!(body["code"], "MESH_IDENTITY_KEY_CHANGED");
    assert!(audited(&b, "mesh_identity_key_refused").await);
    assert_eq!(live_tokens_for(&b, &machine.id).await, 1);

    // An introducer that predates machine keys sends none: nothing minted.
    let (mut keyless, _) = stranger();
    keyless.key = None;
    let (status, body) = introduce(&b, &c_on_b, &keyless).await;
    assert_eq!(status, StatusCode::CONFLICT, "{body}");
    assert_eq!(body["code"], "MESH_INTRODUCTION_KEY_REQUIRED");
    assert_eq!(live_tokens_for(&b, &keyless.id).await, 0);

    b.state.mesh.remote.stop().await;
    c.state.mesh.remote.stop().await;
}

/// Right after the upgrade A holds no key for C, which it is paired with:
/// only C's own sync may pin it. B, introducing C while C is offline, cannot
/// pin a key of its own for it, so A mints nothing.
#[tokio::test]
async fn an_introducer_cannot_pin_a_key_for_a_machine_paired_here() {
    let a = machine(true).await;
    let b = machine(true).await;
    let c = machine(true).await;
    pair(&b, &a).await;
    pair(&c, &a).await;
    let c_id = c.id().await;
    sqlx::query("UPDATE mesh_nodes SET identity_key = NULL WHERE id = ?")
        .bind(&c_id)
        .execute(&a.state.write_pool)
        .await
        .unwrap();
    c.state.mesh.remote.stop().await;
    a.sync().await;
    let tokens = live_tokens_for(&a, &c_id).await;

    let mut claimed = peers::get(&a.state.read_pool, &c_id)
        .await
        .unwrap()
        .unwrap()
        .advert();
    let b_key = b
        .state
        .mesh
        .node
        .machine_key(&b.state.mesh.pools())
        .await
        .unwrap();
    claimed.key = Some(b_key.public().to_string());
    let (status, body) = introduce(&a, &node_token(&b, &a).await, &claimed).await;
    assert_eq!(status, StatusCode::CONFLICT, "{body}");
    assert_eq!(body["code"], "MESH_INTRODUCTION_KEY_REQUIRED");
    assert_eq!(
        identity_keys::held(&a.state.read_pool, &c_id)
            .await
            .unwrap(),
        None
    );
    assert_eq!(live_tokens_for(&a, &c_id).await, tokens);

    a.state.mesh.remote.stop().await;
    b.state.mesh.remote.stop().await;
}

/// A restarts with a new key under the same machine id: B refuses its syncs
/// and its pairing (audited), neither gate waits on the other, and only
/// unpairing A on B then pairing again binds the new key.
#[tokio::test]
async fn a_machine_presenting_another_key_is_refused_until_paired_again() {
    let a = machine(true).await;
    let b = machine(true).await;
    pair(&a, &b).await;
    a.sync().await;
    let (a_id, b_id) = (a.id().await, b.id().await);
    let last_error = |on: &Machine, id: &str| {
        let (pool, id) = (on.state.read_pool.clone(), id.to_string());
        async move { peers::get(&pool, &id).await.unwrap().unwrap().last_error }
    };

    a.state.mesh.remote.stop().await;
    std::fs::remove_file(a.root.path().join("node.key")).unwrap();
    let a = machine_at(Arc::clone(&a.root), a.port, false).await;
    assert_eq!(a.id().await, a_id, "same machine id, new key");
    a.state.mesh.node.net().gate.close_for_startup();
    a.state
        .mesh
        .remote
        .start(&a.state.mesh_context())
        .await
        .unwrap();
    let (guard, logged) = capture_logs(tracing::Level::INFO);
    a.sync().await;
    a.sync().await;
    drop(guard);
    // Each sync is refused: A warns once, and does not log it again.
    let logged = logged();
    let warned = logged
        .matches("the peer refuses this machine's key")
        .count();
    assert_eq!(warned, 1, "{logged}");
    assert!(!logged.contains("mesh sync failed"), "{logged}");
    let refused = last_error(&a, &b_id).await.unwrap_or_default();
    assert!(refused.contains("MESH_IDENTITY_KEY_CHANGED"), "{refused}");
    assert!(a.state.mesh.node.net().gate.is_open(), "B holds no gate");
    assert!(audited(&b, "mesh_identity_key_refused").await);
    b.sync().await;
    let refused = last_error(&b, &a_id).await.unwrap_or_default();
    assert!(refused.contains("another key"), "{refused}");

    let code = pairing::mint_code(&b.state.mesh).await.unwrap();
    let refused = pairing::join(&a.state.mesh, &code.code).await.unwrap_err();
    assert!(refused.to_string().contains("another key"), "{refused}");

    unpair::unpair(&b.state.mesh_context(), &a_id, true)
        .await
        .unwrap();
    pair(&a, &b).await;
    a.sync().await;
    assert_eq!(last_error(&a, &b_id).await, None);
    b.sync().await;
    assert_eq!(last_error(&b, &a_id).await, None);

    a.state.mesh.remote.stop().await;
    b.state.mesh.remote.stop().await;
}
