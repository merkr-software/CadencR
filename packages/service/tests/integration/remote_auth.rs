//! End-to-end remote-access auth: pairing-code exchange, device-token auth, the
//! launch-token-rejected-remotely rule, the Host allowlist (DNS-rebinding
//! defense), and revoke. Runs against the real self-signed TLS listener using a
//! rustls client.

use crate::common;

use std::sync::Arc;
use std::time::Duration;

use axum::extract::{Path, State};
use cadencr_service::app_state::AppState;
use cadencr_service::domain::remote::models::RemoteStatus;
use cadencr_service::domain::remote::routes::revoke_handler;
use cadencr_service::domain::remote::{RemoteConfig, RemoteController};
use cadencr_service::shared::migrate::{run_migrations, MigrationContext};
use common::upgrade_ws;
use reqwest::{Response, StatusCode, Upgraded};
use serde_json::Value;
use sqlx::sqlite::SqlitePoolOptions;
use sqlx::SqlitePool;
use tempfile::TempDir;

/// A running remote listener, a client that trusts its certificate, and the
/// state behind it.
struct RemoteListener {
    base: String,
    client: reqwest::Client,
    controller: Arc<RemoteController>,
    state: AppState,
    pool: SqlitePool,
    /// The listener's keys and the database.
    data: TempDir,
    _renderer: TempDir,
}

impl RemoteListener {
    async fn start() -> Self {
        let renderer = tempfile::tempdir().unwrap();
        std::fs::write(renderer.path().join("index.html"), "<!doctype html>").unwrap();
        let data = tempfile::tempdir().unwrap();
        let pool = pool_with_remote_tables(data.path()).await;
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
        Self {
            base: format!("https://127.0.0.1:{}", info.port),
            client: super::remote_listener::tls_client(data.path()),
            controller,
            state,
            pool,
            data,
            _renderer: renderer,
        }
    }

    /// Pair a new device and return its token.
    async fn pair_device(&self) -> String {
        let code = self.controller.pairing().mint().code;
        let paired: Value = self
            .client
            .post(format!("{}/api/remote/pair", self.base))
            .json(&serde_json::json!({ "code": code }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        paired["device_token"].as_str().unwrap().to_string()
    }

    /// The device paired first.
    async fn first_device_id(&self) -> i64 {
        sqlx::query_scalar("SELECT id FROM remote_devices ORDER BY id LIMIT 1")
            .fetch_one(&self.pool)
            .await
            .unwrap()
    }

    async fn revoke(&self, device: i64) -> RemoteStatus {
        let axum::Json(status) = revoke_handler(State(self.state.mesh_context()), Path(device))
            .await
            .expect("revoke succeeds");
        status
    }

    /// Ask to upgrade `path` from the page this listener serves.
    async fn upgrade(&self, path: &str, token: &str) -> Response {
        let protocol = format!("cadencr-token.{token}");
        upgrade_ws(&self.client, &self.base, path, &self.base, Some(&protocol)).await
    }

    /// Open the WebSocket at `path` and return the raw upgraded stream.
    async fn open_ws(&self, path: &str, token: &str) -> Upgraded {
        let response = self.upgrade(path, token).await;
        assert_eq!(response.status(), StatusCode::SWITCHING_PROTOCOLS);
        response.upgrade().await.expect("websocket upgrade")
    }
}

/// File-backed: an in-memory pool would give each connection its own database,
/// so the tables created here wouldn't be visible to handlers. The real schema:
/// revoking a device also records it for the mesh.
async fn pool_with_remote_tables(dir: &std::path::Path) -> SqlitePool {
    let db = dir.join("remote.db");
    let pool = SqlitePoolOptions::new()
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
    pool
}

#[tokio::test]
async fn remote_pairing_device_auth_and_revoke() {
    let listener = RemoteListener::start().await;
    let RemoteListener { base, client, .. } = &listener;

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
    let code = listener.controller.pairing().mint().code;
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

    // Nor may it call the control routes of agents' MCP servers: their path is
    // outside `/api`, which this listener serves without a device token.
    let resp = client
        .post(format!("{base}/internal/mcp/project/send-message"))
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

    // A WebSocket is checked before its route runs: missing token and loopback
    // launch token are rejected, a foreign Origin is rejected, and a paired
    // device token from the served origin upgrades.
    let device_protocol = format!("cadencr-token.{device_token}");
    let (missing_token, launch_token, foreign_origin, valid_device) = tokio::join!(
        upgrade_ws(client, base, "/ws", base, None),
        listener.upgrade("/ws", "test-token"),
        upgrade_ws(
            client,
            base,
            "/ws",
            "https://evil.example",
            Some(&device_protocol)
        ),
        listener.upgrade("/ws", &device_token),
    );
    assert_eq!(missing_token.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(launch_token.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(foreign_origin.status(), StatusCode::FORBIDDEN);
    assert_eq!(valid_device.status(), StatusCode::SWITCHING_PROTOCOLS);

    // The device token authenticates a protected request.
    let resp = client
        .get(format!("{base}/api/health"))
        .header("x-cadencr-token", &device_token)
        .send()
        .await
        .unwrap();
    assert_eq!(resp.status().as_u16(), 200, "device token authenticates");

    // Revoke the device, then the same token must stop working.
    listener.revoke(listener.first_device_id().await).await;
    let resp = client
        .get(format!("{base}/api/health"))
        .header("x-cadencr-token", &device_token)
        .send()
        .await
        .unwrap();
    assert_eq!(resp.status().as_u16(), 401, "revoked token rejected");

    listener.controller.stop().await;
}

/// The pairing endpoint is pre-auth and brute-forceable, so it's rate-limited
/// per source IP. This also exercises the `ConnectInfo` wiring end-to-end.
#[tokio::test]
async fn remote_pair_is_rate_limited() {
    let listener = RemoteListener::start().await;
    let RemoteListener { base, client, .. } = &listener;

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

    listener.controller.stop().await;
}

/// Invalid HTTP and WS credentials share a tight admission allowance. Once
/// the source IP exhausts it, rejected credentials are shed, while a valid
/// credential never seen before still gets verified (first contact behind a
/// shared tunnel address).
#[tokio::test]
async fn failed_http_and_ws_auth_exhaust_a_shared_admission_budget() {
    let listener = RemoteListener::start().await;
    let RemoteListener { base, client, .. } = &listener;
    let token = listener.pair_device().await;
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
            listener.upgrade("/ws", "wrong").await.status(),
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
        listener.upgrade("/ws", "wrong").await.status(),
        StatusCode::TOO_MANY_REQUESTS
    );
    assert_eq!(
        client
            .get(format!("{base}/api/health"))
            .header("x-cadencr-token", &token)
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::OK
    );
    listener.controller.stop().await;
}

/// Whether the server closes the socket within `limit`, reading what it sends.
async fn server_closes(socket: &mut Upgraded, limit: Duration) -> bool {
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
async fn assert_server_closes(mut socket: Upgraded, why: &str) {
    let closed = server_closes(&mut socket, Duration::from_secs(5)).await;
    assert!(closed, "{why}: remote WebSocket stayed open");
}

async fn assert_stays_open(socket: &mut Upgraded, why: &str) {
    let closed = server_closes(socket, Duration::from_millis(300)).await;
    assert!(!closed, "{why}: remote WebSocket closed by itself");
}

/// Revoking a device and turning remote access off must both close remote
/// WebSockets that are already open: upgraded sockets are not tracked by the
/// HTTP server's graceful shutdown.
#[tokio::test]
async fn revoke_and_stop_close_open_remote_websockets() {
    let listener = RemoteListener::start().await;

    let revoked_token = listener.pair_device().await;
    let kept_token = listener.pair_device().await;
    let revoked_socket = listener.open_ws("/ws", &revoked_token).await;
    let kept_socket = listener.open_ws("/ws", &kept_token).await;

    let status = listener.revoke(listener.first_device_id().await).await;
    assert_eq!(status.devices.len(), 1, "only the kept device stays active");
    assert_server_closes(revoked_socket, "revoke").await;

    listener.controller.stop().await;
    assert_server_closes(kept_socket, "disable").await;
}

/// A device's terminal and language server close with it, and count as its
/// connections from their upgrade on: a refused one never did.
#[tokio::test]
async fn revoking_a_device_closes_its_terminal_and_language_server() {
    let listener = RemoteListener::start().await;
    let token = listener.pair_device().await;
    let device = listener.first_device_id().await;
    let live = listener.controller.live();

    let refused = listener
        .upgrade("/api/lsp/sessions/unknown/connect", &token)
        .await;
    assert_eq!(refused.status(), StatusCode::NOT_FOUND);
    assert!(live.connected_device_ids().is_empty());

    let state = &listener.state;
    let folder = listener.data.path().to_path_buf();
    let terminals = &state.terminal.pty_manager;
    let pty = terminals.open_terminal(1, &folder, None).await;
    let terminal = format!("/api/terminal/ws?feature_id=1&pty_id={pty}");
    // `cat` reads its input until it closes, as an idle language server does.
    let session = state.editor.reserve_lsp_session(folder, "/bin/cat").await;
    let language_server = format!("/api/lsp/sessions/{session}/connect");
    let mut terminal = listener.open_ws(&terminal, &token).await;
    let mut language_server = listener.open_ws(&language_server, &token).await;
    tokio::join!(
        assert_stays_open(&mut terminal, "terminal"),
        assert_stays_open(&mut language_server, "language server"),
    );
    assert!(live.connected_device_ids().contains(&device));

    listener.revoke(device).await;
    assert_server_closes(terminal, "terminal").await;
    assert_server_closes(language_server, "language server").await;
    terminals.kill_all();
    listener.controller.stop().await;
}
