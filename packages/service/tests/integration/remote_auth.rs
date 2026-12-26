//! End-to-end remote-access auth: pairing-code exchange, device-token auth, the
//! launch-token-rejected-remotely rule, the Host allowlist (DNS-rebinding
//! defense), and revoke. Runs against the real self-signed TLS listener using a
//! rustls client.

use crate::common;

use std::sync::Arc;
use std::time::Duration;

use axum::extract::{Path, State};
use cadencr_service::app_state::AppState;
use cadencr_service::domain::lsp::registry::SessionSpec;
use cadencr_service::domain::lsp::spawn::ServerSpec;
use cadencr_service::domain::remote::routes::revoke_handler;
use cadencr_service::domain::remote::{RemoteConfig, RemoteController};
use cadencr_service::shared::migrate::{run_migrations, MigrationContext};
use common::apply_ws_upgrade_headers;
use reqwest::StatusCode;
use serde_json::Value;
use sqlx::sqlite::SqlitePoolOptions;
use sqlx::SqlitePool;

fn free_port() -> u16 {
    std::net::TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port()
}

async fn pool_with_remote_tables() -> SqlitePool {
    // File-backed temp DB: an in-memory pool would give each connection its own
    // database, so the tables created here wouldn't be visible to handlers.
    // The real schema: revoking a device also records it for the mesh.
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("remote.db");
    let pool = SqlitePoolOptions::new()
        .connect(&format!("sqlite:{}?mode=rwc", db.display()))
        .await
        .unwrap();
    // Leak the tempdir so the file outlives this fn (pool keeps it open anyway).
    std::mem::forget(dir);
    run_migrations(&MigrationContext {
        pool: &pool,
        db_path: None,
        app_version: None,
    })
    .await
    .unwrap();
    pool
}

async fn ws_status(
    client: &reqwest::Client,
    base: &str,
    origin: &str,
    protocol: Option<String>,
) -> StatusCode {
    let mut req = apply_ws_upgrade_headers(client.get(format!("{base}/ws")), origin);
    if let Some(protocol) = protocol {
        req = req.header("sec-websocket-protocol", protocol);
    }
    req.send().await.unwrap().status()
}

#[tokio::test]
async fn remote_pairing_device_auth_and_revoke() {
    let pool = pool_with_remote_tables().await;
    let port = free_port();

    let renderer = tempfile::tempdir().unwrap();
    std::fs::write(renderer.path().join("index.html"), "<!doctype html>").unwrap();
    let data = tempfile::tempdir().unwrap();

    let controller = Arc::new(RemoteController::new(RemoteConfig {
        renderer_dir: Some(renderer.path().to_path_buf()),
        remote_port: port,
        data_dir: data.path().to_path_buf(),
    }));
    let mut state = AppState::with_pool(pool.clone());
    state.mesh.remote = controller.clone();

    controller
        .start(&state.mesh_context())
        .await
        .expect("listener starts");
    let base = format!("https://127.0.0.1:{port}");
    let client = super::remote_listener::tls_client(data.path());

    // A request to a protected API path without any token is rejected.
    let resp = client
        .get(format!("{base}/api/health"))
        .send()
        .await
        .unwrap();
    assert_eq!(resp.status().as_u16(), 401, "no token => unauthorized");
    // Security headers are stamped on every remote response, including 401s.
    assert!(
        resp.headers().contains_key("content-security-policy"),
        "remote responses must carry a CSP"
    );
    assert_eq!(
        resp.headers()
            .get("x-content-type-options")
            .and_then(|v| v.to_str().ok()),
        Some("nosniff"),
    );

    // The launch token is loopback-only; it must NOT authenticate remotely.
    let resp = client
        .get(format!("{base}/api/health"))
        .header("x-cadencr-token", "test-token")
        .send()
        .await
        .unwrap();
    assert_eq!(
        resp.status().as_u16(),
        401,
        "launch token rejected remotely"
    );

    // DNS-rebinding defense: a foreign Host is 421'd even with a (would-be) token.
    let resp = client
        .get(format!("{base}/api/health"))
        .header("host", "evil.example")
        .send()
        .await
        .unwrap();
    assert_eq!(resp.status().as_u16(), 421, "foreign Host => misdirected");

    // An unknown pairing code is rejected (no token minted).
    let resp = client
        .post(format!("{base}/api/remote/pair"))
        .json(&serde_json::json!({ "code": "bogus" }))
        .send()
        .await
        .unwrap();
    assert_eq!(resp.status().as_u16(), 400, "bad code => bad request");

    // Mint a code (as the loopback host UI would) and pair the new device.
    let code = controller.pairing().mint().code;
    let resp = client
        .post(format!("{base}/api/remote/pair"))
        .json(&serde_json::json!({ "code": code }))
        .send()
        .await
        .unwrap();
    assert_eq!(resp.status().as_u16(), 200, "valid code pairs");
    let body: Value = resp.json().await.unwrap();
    let device_token = body["device_token"].as_str().unwrap().to_string();

    // Provider descriptor mutations select a host executable and launch
    // environment, so they are loopback-only even for an authenticated paired
    // device. An intentionally invalid body proves the route is absent without
    // risking a durable write if this invariant ever regresses.
    let resp = client
        .post(format!("{base}/api/agents/installed-providers"))
        .header("x-cadencr-token", &device_token)
        .json(&serde_json::json!({}))
        .send()
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::METHOD_NOT_ALLOWED);

    // Authenticated remote devices still must not reach host-control endpoints.
    // Unknown/unmounted API paths should remain API-shaped 404s, not fall
    // through to the SPA fallback as index.html.
    let resp = client
        .get(format!("{base}/api/remote/status"))
        .header("x-cadencr-token", &device_token)
        .send()
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::NOT_FOUND);
    let body: Value = resp.json().await.unwrap();
    assert_eq!(body["code"], "NOT_FOUND", "API miss should stay JSON");

    // Remote WebSocket routes authenticate inside the upgrade handler: missing
    // token and loopback launch token are rejected, a foreign Origin is
    // rejected, and a paired device token from the served origin upgrades.
    let missing_token = ws_status(&client, &base, &base, None);
    let launch_token = ws_status(
        &client,
        &base,
        &base,
        Some("cadencr-token.test-token".to_string()),
    );
    let foreign_origin = ws_status(
        &client,
        &base,
        "https://evil.example",
        Some(format!("cadencr-token.{device_token}")),
    );
    let valid_device = ws_status(
        &client,
        &base,
        &base,
        Some(format!("cadencr-token.{device_token}")),
    );
    let (missing_token, launch_token, foreign_origin, valid_device) =
        tokio::join!(missing_token, launch_token, foreign_origin, valid_device);
    assert_eq!(missing_token, StatusCode::UNAUTHORIZED);
    assert_eq!(launch_token, StatusCode::UNAUTHORIZED);
    assert_eq!(foreign_origin, StatusCode::FORBIDDEN);
    assert_eq!(valid_device, StatusCode::SWITCHING_PROTOCOLS);

    // The device token authenticates a protected request.
    let resp = client
        .get(format!("{base}/api/health"))
        .header("x-cadencr-token", &device_token)
        .send()
        .await
        .unwrap();
    assert_eq!(resp.status().as_u16(), 200, "device token authenticates");

    // Revoke the device, then the same token must stop working.
    let device_id = sqlx::query_scalar::<_, i64>("SELECT id FROM remote_devices LIMIT 1")
        .fetch_one(&pool)
        .await
        .unwrap();
    let _ = revoke_handler(State(state.clone().mesh_context()), Path(device_id))
        .await
        .expect("revoke succeeds");
    let resp = client
        .get(format!("{base}/api/health"))
        .header("x-cadencr-token", &device_token)
        .send()
        .await
        .unwrap();
    assert_eq!(resp.status().as_u16(), 401, "revoked token rejected");

    controller.stop().await;
}

/// The pairing endpoint is pre-auth and brute-forceable, so it's rate-limited
/// per source IP. This also exercises the `ConnectInfo` wiring end-to-end.
#[tokio::test]
async fn remote_pair_is_rate_limited() {
    let pool = pool_with_remote_tables().await;
    let port = free_port();

    let renderer = tempfile::tempdir().unwrap();
    std::fs::write(renderer.path().join("index.html"), "<!doctype html>").unwrap();
    let data = tempfile::tempdir().unwrap();

    let controller = Arc::new(RemoteController::new(RemoteConfig {
        renderer_dir: Some(renderer.path().to_path_buf()),
        remote_port: port,
        data_dir: data.path().to_path_buf(),
    }));
    let mut state = AppState::with_pool(pool.clone());
    state.mesh.remote = controller.clone();

    controller
        .start(&state.mesh_context())
        .await
        .expect("listener starts");
    let base = format!("https://127.0.0.1:{port}");
    let client = super::remote_listener::tls_client(data.path());

    // The first 5 bad-code attempts are rejected on their merits (400); the 6th
    // trips the per-IP pair limiter (429) before the handler runs.
    let mut statuses = Vec::new();
    for _ in 0..6 {
        let resp = client
            .post(format!("{base}/api/remote/pair"))
            .json(&serde_json::json!({ "code": "bogus" }))
            .send()
            .await
            .unwrap();
        statuses.push(resp.status().as_u16());
    }
    assert!(
        statuses[..5].iter().all(|&s| s == 400),
        "first 5 attempts hit the handler: {statuses:?}"
    );
    assert_eq!(
        statuses[5], 429,
        "6th attempt is rate-limited: {statuses:?}"
    );

    controller.stop().await;
}

/// Invalid HTTP and WS credentials share a tight admission allowance. Once
/// the source IP exhausts it, rejected credentials are shed, while a valid
/// credential never seen before still gets verified (first contact behind a
/// shared tunnel address).
#[tokio::test]
async fn failed_http_and_ws_auth_exhaust_a_shared_admission_budget() {
    let pool = pool_with_remote_tables().await;
    let port = free_port();
    let renderer = tempfile::tempdir().unwrap();
    std::fs::write(renderer.path().join("index.html"), "<!doctype html>").unwrap();
    let data = tempfile::tempdir().unwrap();
    let controller = Arc::new(RemoteController::new(RemoteConfig {
        renderer_dir: Some(renderer.path().to_path_buf()),
        remote_port: port,
        data_dir: data.path().to_path_buf(),
    }));
    let mut state = AppState::with_pool(pool);
    state.mesh.remote = controller.clone();
    controller.start(&state.mesh_context()).await.unwrap();
    let base = format!("https://127.0.0.1:{port}");
    let client = super::remote_listener::tls_client(data.path());
    let code = controller.pairing().mint().code;
    let paired: Value = client
        .post(format!("{base}/api/remote/pair"))
        .json(&serde_json::json!({ "code": code }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let token = paired["device_token"].as_str().unwrap();
    for _ in 0..10 {
        assert_eq!(
            client
                .get(format!("{base}/api/health"))
                .header("x-cadencr-token", "wrong")
                .send()
                .await
                .unwrap()
                .status(),
            StatusCode::UNAUTHORIZED
        );
        assert_eq!(
            ws_status(&client, &base, &base, Some("cadencr-token.wrong".into())).await,
            StatusCode::UNAUTHORIZED
        );
    }
    let limited = client
        .get(format!("{base}/api/health"))
        .header("x-cadencr-token", "wrong")
        .send()
        .await
        .unwrap();
    assert_eq!(limited.status(), StatusCode::TOO_MANY_REQUESTS);
    assert!(limited.headers().contains_key("retry-after"));
    assert_eq!(
        ws_status(&client, &base, &base, Some("cadencr-token.wrong".into())).await,
        StatusCode::TOO_MANY_REQUESTS
    );
    assert_eq!(
        client
            .get(format!("{base}/api/health"))
            .header("x-cadencr-token", token)
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::OK
    );
    controller.stop().await;
}

/// Open the WebSocket at `path` for `device_token` and return the raw upgraded
/// stream.
async fn open_remote_ws(
    client: &reqwest::Client,
    base: &str,
    path: &str,
    device_token: &str,
) -> reqwest::Upgraded {
    let resp = apply_ws_upgrade_headers(client.get(format!("{base}{path}")), base)
        .header(
            "sec-websocket-protocol",
            format!("cadencr-token.{device_token}"),
        )
        .send()
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::SWITCHING_PROTOCOLS);
    resp.upgrade().await.expect("websocket upgrade")
}

/// Whether the server closes the socket within `limit`, reading what it sends.
async fn server_closes(socket: &mut reqwest::Upgraded, limit: Duration) -> bool {
    use tokio::io::AsyncReadExt;
    let drained = tokio::time::timeout(limit, async {
        let mut buf = [0u8; 1024];
        // EOF or a transport error (no TLS close_notify) both mean closed.
        while let Ok(read) = socket.read(&mut buf).await {
            if read == 0 {
                break;
            }
        }
    });
    drained.await.is_ok()
}

/// The timeout only bounds a regression (a socket that stays open) so the test
/// fails instead of hanging.
async fn assert_server_closes(mut socket: reqwest::Upgraded, why: &str) {
    let closed = server_closes(&mut socket, Duration::from_secs(5)).await;
    assert!(closed, "{why}: remote WebSocket stayed open");
}

async fn assert_stays_open(socket: &mut reqwest::Upgraded, why: &str) {
    let closed = server_closes(socket, Duration::from_millis(300)).await;
    assert!(!closed, "{why}: remote WebSocket closed by itself");
}

async fn pair_device(
    client: &reqwest::Client,
    base: &str,
    controller: &RemoteController,
) -> String {
    let code = controller.pairing().mint().code;
    let paired: Value = client
        .post(format!("{base}/api/remote/pair"))
        .json(&serde_json::json!({ "code": code }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    paired["device_token"].as_str().unwrap().to_string()
}

/// Revoking a device and turning remote access off must both close remote
/// WebSockets that are already open: upgraded sockets are not tracked by the
/// HTTP server's graceful shutdown.
#[tokio::test]
async fn revoke_and_stop_close_open_remote_websockets() {
    let pool = pool_with_remote_tables().await;
    let renderer = tempfile::tempdir().unwrap();
    std::fs::write(renderer.path().join("index.html"), "<!doctype html>").unwrap();
    let data = tempfile::tempdir().unwrap();
    let controller = Arc::new(RemoteController::new(RemoteConfig {
        renderer_dir: Some(renderer.path().to_path_buf()),
        remote_port: 0,
        data_dir: data.path().to_path_buf(),
    }));
    let mut state = AppState::with_pool(pool.clone());
    state.mesh.remote = controller.clone();
    let info = controller
        .start(&state.mesh_context())
        .await
        .expect("listener starts");
    let base = format!("https://127.0.0.1:{}", info.port);
    let client = super::remote_listener::tls_client(data.path());

    let revoked_token = pair_device(&client, &base, &controller).await;
    let kept_token = pair_device(&client, &base, &controller).await;
    let revoked_socket = open_remote_ws(&client, &base, "/ws", &revoked_token).await;
    let kept_socket = open_remote_ws(&client, &base, "/ws", &kept_token).await;

    let revoked_id =
        sqlx::query_scalar::<_, i64>("SELECT id FROM remote_devices ORDER BY id LIMIT 1")
            .fetch_one(&pool)
            .await
            .unwrap();
    let axum::Json(status) = revoke_handler(State(state.clone().mesh_context()), Path(revoked_id))
        .await
        .expect("revoke succeeds");
    assert_eq!(status.devices.len(), 1, "only the kept device stays active");
    assert_server_closes(revoked_socket, "revoke").await;

    controller.stop().await;
    assert_server_closes(kept_socket, "disable").await;
}

/// A device's terminal and language server close with it, and count as its
/// connections from their upgrade on: a refused one never did.
#[tokio::test]
async fn revoking_a_device_closes_its_terminal_and_language_server() {
    let pool = pool_with_remote_tables().await;
    let renderer = tempfile::tempdir().unwrap();
    std::fs::write(renderer.path().join("index.html"), "<!doctype html>").unwrap();
    let data = tempfile::tempdir().unwrap();
    let controller = Arc::new(RemoteController::new(RemoteConfig {
        renderer_dir: Some(renderer.path().to_path_buf()),
        remote_port: 0,
        data_dir: data.path().to_path_buf(),
    }));
    let mut state = AppState::with_pool(pool.clone());
    state.mesh.remote = controller.clone();
    let info = controller.start(&state.mesh_context()).await.unwrap();
    let base = format!("https://127.0.0.1:{}", info.port);
    let client = super::remote_listener::tls_client(data.path());
    let token = pair_device(&client, &base, &controller).await;
    let device = sqlx::query_scalar::<_, i64>("SELECT id FROM remote_devices")
        .fetch_one(&pool)
        .await
        .unwrap();
    let live = controller.live();

    let refused = apply_ws_upgrade_headers(
        client.get(format!("{base}/api/lsp/sessions/unknown/connect")),
        &base,
    )
    .header("sec-websocket-protocol", format!("cadencr-token.{token}"))
    .send()
    .await
    .unwrap();
    assert_eq!(refused.status(), StatusCode::NOT_FOUND);
    assert!(live.connected_device_ids().is_empty());

    let folder = data.path().to_path_buf();
    let (pty, _handle) = state
        .pty_manager
        .create_pty(1, &folder.to_string_lossy(), 80, 24)
        .unwrap();
    let terminal = format!("/api/terminal/ws?feature_id=1&pty_id={pty}");
    // Reads its input until it closes, as an idle language server does.
    let server = ServerSpec {
        command: "/bin/cat".into(),
        args: vec![],
        display_name: "cat".into(),
        managed_revision: None,
    };
    let session = state
        .editor
        .lsp_sessions
        .reserve(SessionSpec {
            workspace_root: folder,
            language_id: "text".into(),
            server,
        })
        .await;
    let mut terminal = open_remote_ws(&client, &base, &terminal, &token).await;
    let language_server = format!("/api/lsp/sessions/{session}/connect");
    let mut language_server = open_remote_ws(&client, &base, &language_server, &token).await;
    assert_stays_open(&mut terminal, "terminal").await;
    assert_stays_open(&mut language_server, "language server").await;
    assert!(live.connected_device_ids().contains(&device));

    let _ = revoke_handler(State(state.mesh_context()), Path(device))
        .await
        .expect("revoke succeeds");
    assert_server_closes(terminal, "terminal").await;
    assert_server_closes(language_server, "language server").await;
    state.pty_manager.kill_all();
    controller.stop().await;
}
