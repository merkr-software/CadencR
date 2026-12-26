//! Who may open the WebSocket routes that carry the app's credential: the
//! listener's auth layer decides before the handler runs, and a handler the
//! layer did not serve refuses everyone.

use crate::common;

use axum::http::header::SEC_WEBSOCKET_PROTOCOL;
use cadencr_service::api::build_api_routes;
use cadencr_service::app_state::AppState;
use cadencr_service::domain::projects::clone::CloneCaller;
use common::{apply_ws_upgrade_headers, start_test_server, TEST_AUTH_TOKEN};
use reqwest::{Client, Response, StatusCode};

const APP_ORIGIN: &str = "http://localhost:1420";

/// Each route, and what a client the service let in gets from its handler.
/// None of them starts anything: no such PTY, conversation or reservation. The
/// last is refused before its upgrade, so the renderer can show why.
const SOCKETS: [(&str, StatusCode); 4] = [
    ("/ws", StatusCode::SWITCHING_PROTOCOLS),
    (
        "/api/terminal/ws?feature_id=1&pty_id=none",
        StatusCode::SWITCHING_PROTOCOLS,
    ),
    (
        "/api/neovim/ws?feature_id=999999",
        StatusCode::SWITCHING_PROTOCOLS,
    ),
    ("/api/lsp/sessions/unknown/connect", StatusCode::NOT_FOUND),
];

async fn upgrade(base: &str, path: &str, origin: &str, protocol: Option<&str>) -> Response {
    let mut request = apply_ws_upgrade_headers(Client::new().get(format!("{base}{path}")), origin);
    if let Some(protocol) = protocol {
        request = request.header(SEC_WEBSOCKET_PROTOCOL, protocol);
    }
    request.send().await.unwrap()
}

#[tokio::test]
async fn every_socket_checks_its_client_before_its_handler_runs() {
    let server = start_test_server().await;
    let token = format!("cadencr-token.{TEST_AUTH_TOKEN}");
    for (path, let_in) in SOCKETS {
        for (origin, protocol, expected) in [
            (APP_ORIGIN, None, StatusCode::UNAUTHORIZED),
            (
                APP_ORIGIN,
                Some("cadencr-token.wrong"),
                StatusCode::UNAUTHORIZED,
            ),
            (
                "https://evil.example",
                Some(token.as_str()),
                StatusCode::FORBIDDEN,
            ),
            (APP_ORIGIN, Some(token.as_str()), let_in),
        ] {
            let response = upgrade(&server.base_url, path, origin, protocol).await;
            assert_eq!(response.status(), expected, "{path} {origin} {protocol:?}");
            if expected == StatusCode::SWITCHING_PROTOCOLS {
                assert_eq!(
                    response.headers().get(SEC_WEBSOCKET_PROTOCOL).unwrap(),
                    token.as_str(),
                    "{path}: a browser fails a handshake without its subprotocol"
                );
            }
        }
    }
}

/// The routes as a listener without the auth layer would serve them.
#[tokio::test]
async fn a_socket_nobody_checked_is_refused_whatever_it_presents() {
    let pool = sqlx::SqlitePool::connect("sqlite::memory:").await.unwrap();
    let state = AppState::with_pool(pool);
    let app = build_api_routes(&state, CloneCaller::Local).with_state(state);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let token = format!("cadencr-token.{TEST_AUTH_TOKEN}");
    for (path, _) in SOCKETS {
        let response = upgrade(&base, path, APP_ORIGIN, Some(&token)).await;
        assert_eq!(response.status(), StatusCode::FORBIDDEN, "{path}");
        let body = response.text().await.unwrap();
        assert!(body.contains("WS_CLIENT_MISSING"), "{path}: {body}");
    }
    server.abort();
}
