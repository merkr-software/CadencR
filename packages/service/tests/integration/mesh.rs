//! Three machines in one process: A has no remote access (a laptop: it only
//! calls), B and C run their TLS listeners. Covers pairing with a code,
//! sync and transitive introduction, the device bundle, revocation
//! propagation, unpairing, and the gate after a restart.

use std::sync::Arc;
use std::time::Duration;

use cadencr_service::app_state::AppState;
use cadencr_service::domain::mesh::{
    devices::{self, BundleCaller},
    pairing, revocations, revoke, sync_runner, unpair, view, MeshSelf,
};
use cadencr_service::domain::remote::repo as remote_repo;
use cadencr_service::domain::remote::{RemoteConfig, RemoteController};
use cadencr_service::shared::migrate::{run_migrations, MigrationContext};
use reqwest::StatusCode;
use serde_json::Value;
use sqlx::sqlite::SqlitePoolOptions;

pub(super) struct Machine {
    pub(super) state: AppState,
    pub(super) port: Option<u16>,
    pub(super) root: Arc<tempfile::TempDir>,
}

fn free_port() -> u16 {
    std::net::TcpListener::bind("0.0.0.0:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port()
}

/// A machine over `root` (database, node file, remote secrets) whose remote
/// listener, when `port` is set, advertises `https://127.0.0.1:<port>`; it is
/// started unless `start` is false (a restart closes the gate first).
pub(super) async fn machine_at(
    root: Arc<tempfile::TempDir>,
    port: Option<u16>,
    start: bool,
) -> Machine {
    let db = root.path().join("cadencr.db");
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect(&format!("sqlite:{}?mode=rwc", db.display()))
        .await
        .unwrap();
    run_migrations(&MigrationContext {
        pool: &pool,
        db_path: None,
        app_version: None,
    })
    .await
    .unwrap();
    let renderer = root.path().join("renderer");
    std::fs::create_dir_all(&renderer).unwrap();
    std::fs::write(renderer.join("index.html"), "<!doctype html>").unwrap();
    let mut state = AppState::with_pool(pool);
    state.mesh.remote = Arc::new(RemoteController::new(RemoteConfig {
        renderer_dir: Some(renderer),
        remote_port: port.unwrap_or(0),
        data_dir: root.path().join("remote"),
    }));
    state.mesh.node = Arc::new(
        MeshSelf::builder()
            .node_file(root.path().join("node.json"))
            .headless(port.is_some())
            .cadencr_version("9.9.9".to_string())
            .allow_loopback_peers(true)
            .extra_urls(
                port.map(|port| vec![format!("https://127.0.0.1:{port}")])
                    .unwrap_or_default(),
            )
            .build(),
    );
    if port.is_some() && start {
        state
            .mesh
            .remote
            .start(&state.mesh_context())
            .await
            .unwrap();
    }
    Machine { state, port, root }
}

pub(super) async fn machine(remote: bool) -> Machine {
    machine_at(
        Arc::new(tempfile::tempdir().unwrap()),
        remote.then(free_port),
        true,
    )
    .await
}

impl Machine {
    pub(super) async fn id(&self) -> String {
        view::nodes(&self.state.mesh).await.unwrap()[0].id.clone()
    }

    pub(super) async fn peer_ids(&self) -> Vec<String> {
        let mut ids: Vec<String> = view::nodes(&self.state.mesh)
            .await
            .unwrap()
            .into_iter()
            .filter(|node| !node.is_self)
            .map(|node| node.id)
            .collect();
        ids.sort();
        ids
    }

    pub(super) async fn sync(&self) {
        sync_runner::run_round(&self.state.mesh_context(), true)
            .await
            .unwrap();
    }

    pub(super) fn url(&self, path: &str) -> String {
        format!(
            "https://127.0.0.1:{}{path}",
            self.port.expect("a remote machine")
        )
    }

    /// Pair a device over HTTPS, as the phone does with the QR code.
    pub(super) async fn pair_device(&self) -> String {
        let code = self.state.mesh.remote.pairing().mint().code;
        let response: Value = device_client()
            .post(self.url("/api/remote/pair"))
            .json(&serde_json::json!({ "code": code }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        response["device_token"].as_str().unwrap().to_string()
    }

    pub(super) async fn get(&self, path: &str, token: &str) -> (StatusCode, Value) {
        let response = device_client()
            .get(self.url(path))
            .header("x-cadencr-token", token)
            .send()
            .await
            .unwrap();
        let status = response.status();
        (status, response.json().await.unwrap_or(Value::Null))
    }
}

pub(super) fn device_client() -> reqwest::Client {
    reqwest::Client::builder()
        .use_rustls_tls()
        .danger_accept_invalid_certs(true)
        .timeout(Duration::from_secs(10))
        .build()
        .unwrap()
}

pub(super) async fn pair(joining: &Machine, code_machine: &Machine) {
    let code = pairing::mint_code(&code_machine.state.mesh).await.unwrap();
    let joined = pairing::join(&joining.state.mesh, &code.code)
        .await
        .unwrap();
    assert_eq!(joined.id, code_machine.id().await);
    assert!(joined.linked);
}

#[tokio::test]
async fn machines_pair_sync_share_devices_and_revoke_everywhere() {
    let a = machine(false).await;
    let b = machine(true).await;
    let c = machine(true).await;
    let (a_id, b_id, c_id) = (a.id().await, b.id().await, c.id().await);

    // A laptop without remote access joins B: only A can call.
    let code = pairing::mint_code(&a.state.mesh).await.unwrap_err();
    assert_eq!(
        code.to_string(),
        "Turn remote access on: the other machine connects to this one"
    );
    pair(&a, &b).await;
    let b_view = view::nodes(&b.state.mesh).await.unwrap();
    let a_on_b = b_view.iter().find(|node| node.id == a_id).unwrap();
    assert!(a_on_b.urls.is_empty() && a_on_b.online);
    // A used code cannot pair again.
    let code = pairing::mint_code(&b.state.mesh).await.unwrap();
    pairing::join(&c.state.mesh, &code.code).await.unwrap();
    let reused = pairing::join(&a.state.mesh, &code.code).await.unwrap_err();
    assert!(reused.to_string().contains("already used"), "{reused}");
    // The refused attempt leaves B's working credential for A alone.
    let live_tokens_for_b: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM mesh_node_tokens WHERE node_id = ? AND revoked_at IS NULL",
    )
    .bind(&b_id)
    .fetch_one(&a.state.read_pool)
    .await
    .unwrap();
    assert_eq!(live_tokens_for_b, 1);
    // B now knows A and C; A and C do not know each other yet.
    assert_eq!(b.peer_ids().await, sorted([&a_id, &c_id]));
    assert_eq!(a.peer_ids().await, std::slice::from_ref(&b_id));

    // A pulls from B twice: B reports A's links, introduces A to C through
    // its own link to C, then A syncs with C directly.
    a.sync().await;
    a.sync().await;
    a.sync().await;
    assert_eq!(a.peer_ids().await, sorted([&b_id, &c_id]));
    let c_on_a = view::nodes(&a.state.mesh)
        .await
        .unwrap()
        .into_iter()
        .find(|node| node.id == c_id)
        .unwrap();
    assert!(c_on_a.linked && c_on_a.online, "{c_on_a:?}");
    assert!(c.peer_ids().await.contains(&a_id));

    // A rename on C reaches A through B.
    c.state
        .mesh
        .node
        .rename(&c.state.mesh.pools(), Some("Build box"))
        .await
        .unwrap();
    b.sync().await;
    let c_on_a = view::nodes(&a.state.mesh)
        .await
        .unwrap()
        .into_iter()
        .find(|node| node.id == c_id)
        .unwrap();
    assert_ne!(c_on_a.name, "Build box", "A has not synced yet");
    a.sync().await;
    let c_on_a = view::nodes(&a.state.mesh)
        .await
        .unwrap()
        .into_iter()
        .find(|node| node.id == c_id)
        .unwrap();
    assert_eq!(c_on_a.name, "Build box");

    // A phone paired with B gets a token for C, through B; A cannot be
    // reached, so its entry says why.
    let phone = b.pair_device().await;
    let (status, bundle) = b.get("/api/mesh/device-bundle", &phone).await;
    assert_eq!(status, StatusCode::OK, "{bundle}");
    let machines = bundle["machines"].as_array().unwrap();
    assert_eq!(machines[0]["node_id"], b_id.as_str());
    assert!(machines[0]["device_token"].is_null());
    let entry = |id: &str| {
        machines
            .iter()
            .find(|m| m["node_id"] == id)
            .unwrap()
            .clone()
    };
    assert_eq!(entry(&a_id)["error"]["code"], "MESH_PEER_UNREACHABLE");
    let phone_on_c = entry(&c_id)["device_token"].as_str().unwrap().to_string();
    let (status, _) = c.get("/api/mesh/nodes", &phone_on_c).await;
    assert_eq!(status, StatusCode::OK);
    // The same token is handed out again.
    let (_, again) = b.get("/api/mesh/device-bundle", &phone).await;
    let again_on_c = again["machines"]
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["node_id"] == c_id.as_str())
        .unwrap()["device_token"]
        .clone();
    assert_eq!(again_on_c, phone_on_c.as_str());
    // The desktop app on B gets a bundle too.
    let desktop = devices::bundle(&b.state.mesh, BundleCaller::LocalDesktop, None)
        .await
        .unwrap();
    assert!(desktop
        .machines
        .iter()
        .any(|m| m.node_id == c_id && m.device_token.is_some()));

    // A node token never reaches the device API.
    node_token_is_confined(&b, &c).await;

    // Revoking the phone on C (its provisioned row) revokes it on B too.
    let row_on_c = remote_repo::list_active_devices(&c.state.read_pool, &Default::default())
        .await
        .unwrap()
        .into_iter()
        .find(|device| device.uuid == bundle["device_uuid"].as_str().unwrap())
        .unwrap();
    assert_eq!(row_on_c.provisioned_by.as_deref(), Some(b_id.as_str()));
    assert!(
        revoke::revoke_device_everywhere(&c.state.mesh_context(), row_on_c.id)
            .await
            .unwrap()
    );
    assert_eq!(
        c.get("/api/mesh/nodes", &phone_on_c).await.0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        b.get("/api/mesh/nodes", &phone).await.0,
        StatusCode::OK,
        "B has not synced"
    );
    c.sync().await;
    assert_eq!(
        b.get("/api/mesh/nodes", &phone).await.0,
        StatusCode::UNAUTHORIZED
    );
    a.sync().await;
    let revoked_on_a = cadencr_service::domain::mesh::revocations::list(&a.state.read_pool)
        .await
        .unwrap();
    assert!(revoked_on_a
        .iter()
        .any(|r| r.subject == bundle["device_uuid"].as_str().unwrap()));

    // Unpairing C on B reaches A; C is refused by both, and pages C serves
    // are no longer admitted cross-origin.
    let c_origin = format!("https://127.0.0.1:{}", c.port.unwrap());
    assert!(b.state.mesh.node.net().origins.contains(&c_origin));
    unpair::unpair(&b.state.mesh_context(), &c_id, false)
        .await
        .unwrap();
    assert!(!b.state.mesh.node.net().origins.contains(&c_origin));
    assert_eq!(b.peer_ids().await, std::slice::from_ref(&a_id));
    a.sync().await;
    assert_eq!(a.peer_ids().await, std::slice::from_ref(&b_id));
    c.sync().await;
    let b_on_c = view::nodes(&c.state.mesh)
        .await
        .unwrap()
        .into_iter()
        .find(|node| node.id == b_id)
        .unwrap();
    assert!(!b_on_c.linked, "B refused C's token: {b_on_c:?}");
    let audit = remote_repo::recent_audit(&a.state.read_pool, 50)
        .await
        .unwrap();
    assert!(audit.iter().any(|entry| entry.event == "mesh_revocation"));
    assert!(audit.iter().any(|entry| entry.event == "mesh_pair_failed"));

    b.state.mesh.remote.stop().await;
    c.state.mesh.remote.stop().await;
}

#[tokio::test]
async fn a_join_that_got_no_answer_keeps_every_token_and_is_audited() {
    let a = machine(false).await;
    let b = machine(true).await;
    pair(&a, &b).await;
    let b_id = b.id().await;
    let code = pairing::mint_code(&b.state.mesh).await.unwrap();
    b.state.mesh.remote.stop().await;

    let error = pairing::join(&a.state.mesh, &code.code).await.unwrap_err();
    assert!(error.to_string().starts_with("Cannot reach"), "{error}");
    // B may have linked A before the answer was lost: neither the token B
    // uses nor the one just sent is withdrawn.
    let live_tokens_for_b: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM mesh_node_tokens WHERE node_id = ? AND revoked_at IS NULL",
    )
    .bind(&b_id)
    .fetch_one(&a.state.read_pool)
    .await
    .unwrap();
    assert_eq!(live_tokens_for_b, 2);
    let audit = remote_repo::recent_audit(&a.state.read_pool, 10)
        .await
        .unwrap();
    assert!(audit.iter().any(|entry| entry.event == "mesh_pair_failed"));
}

fn sorted<const N: usize>(ids: [&String; N]) -> Vec<String> {
    let mut ids: Vec<String> = ids.into_iter().cloned().collect();
    ids.sort();
    ids
}

/// B's node token on C, taken from C's sync with B, reaches the mesh routes
/// only.
async fn node_token_is_confined(b: &Machine, c: &Machine) {
    let peer = cadencr_service::domain::mesh::peers::get(&b.state.read_pool, &c.id().await)
        .await
        .unwrap()
        .unwrap();
    let pepper = b.state.mesh.remote.pepper().unwrap();
    let token = cadencr_service::domain::mesh::sync::outbound_token(&pepper, &peer)
        .unwrap()
        .unwrap();
    let call = |path: &str| {
        device_client()
            .get(c.url(path))
            .header("x-cadencr-node-token", token.clone())
            .send()
    };
    assert_eq!(
        call("/api/git/status").await.unwrap().status(),
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        call("/api/mesh/device-bundle").await.unwrap().status(),
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        call("/api/mesh/nodes").await.unwrap().status(),
        StatusCode::OK
    );
    let forged = device_client()
        .get(c.url("/api/mesh/nodes"))
        .header("x-cadencr-node-token", "forged")
        .send()
        .await
        .unwrap();
    assert_eq!(forged.status(), StatusCode::UNAUTHORIZED);
}

/// A machine that restarts while a device was revoked elsewhere serves
/// nobody from the mesh until it has synced, then refuses the device.
#[tokio::test]
async fn a_restarted_machine_applies_revocations_before_opening_the_gate() {
    let b = machine(true).await;
    let c = machine(true).await;
    pair(&b, &c).await;
    b.sync().await;
    let phone = b.pair_device().await;
    let (_, bundle) = b.get("/api/mesh/device-bundle", &phone).await;
    let device_uuid = bundle["device_uuid"].as_str().unwrap().to_string();
    let c_id = c.id().await;
    assert!(bundle["machines"]
        .as_array()
        .unwrap()
        .iter()
        .any(|m| m["node_id"] == c_id.as_str() && m["device_token"].is_string()));

    // B goes down; the phone is revoked on C meanwhile.
    b.state.mesh.remote.stop().await;
    let row_on_c = remote_repo::list_active_devices(&c.state.read_pool, &Default::default())
        .await
        .unwrap()
        .into_iter()
        .find(|device| device.uuid == device_uuid)
        .unwrap();
    revoke::revoke_device_everywhere(&c.state.mesh_context(), row_on_c.id)
        .await
        .unwrap();

    // B restarts on the same data: the gate is closed until it synced.
    let restarted = machine_at(Arc::clone(&b.root), b.port, false).await;
    restarted.state.mesh.node.net().gate.close_for_startup();
    restarted
        .state
        .mesh
        .remote
        .start(&restarted.state.mesh_context())
        .await
        .unwrap();
    let (status, body) = restarted.get("/api/mesh/nodes", &phone).await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(body["code"], "MESH_GATE_CLOSED");
    restarted.sync().await;
    assert!(restarted.state.mesh.node.net().gate.is_open());
    assert_eq!(
        restarted.get("/api/mesh/nodes", &phone).await.0,
        StatusCode::UNAUTHORIZED
    );

    restarted.state.mesh.remote.stop().await;
    c.state.mesh.remote.stop().await;
}

#[tokio::test]
async fn a_restart_enforces_stored_revocations_and_an_unpairing_peer_does_not_hold_the_gate() {
    let b = machine(true).await;
    let c = machine(true).await;
    pair(&b, &c).await;
    b.sync().await;
    let phone = b.pair_device().await;
    let phone_uuid = remote_repo::list_active_devices(&b.state.read_pool, &Default::default())
        .await
        .unwrap()
        .into_iter()
        .next()
        .unwrap()
        .uuid;
    let (b_id, c_id) = (b.id().await, c.id().await);

    // While B is down, C unpairs it; and B's database holds a revocation it
    // never enforced (it stopped between storing and enforcing one).
    b.state.mesh.remote.stop().await;
    unpair::unpair(&c.state.mesh_context(), &b_id, false)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO mesh_revocations (kind, subject, revoked_at, origin_node_id) \
         VALUES ('device', ?, ?, ?)",
    )
    .bind(&phone_uuid)
    .bind(revocations::now_stamp())
    .bind(&c_id)
    .execute(&b.state.write_pool)
    .await
    .unwrap();

    let restarted = machine_at(Arc::clone(&b.root), b.port, false).await;
    let gate = &restarted.state.mesh.node.net().gate;
    gate.close_for_startup();
    restarted
        .state
        .mesh
        .remote
        .start(&restarted.state.mesh_context())
        .await
        .unwrap();
    // C refuses B's token: B drops it, and C, which can no longer be
    // called, stops holding the gate on the next round.
    restarted.sync().await;
    restarted.sync().await;
    assert!(gate.is_open());
    // The stored revocation was enforced before the gate opened.
    assert_eq!(
        restarted.get("/api/mesh/nodes", &phone).await.0,
        StatusCode::UNAUTHORIZED
    );

    restarted.state.mesh.remote.stop().await;
    c.state.mesh.remote.stop().await;
}
