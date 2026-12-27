use std::sync::Arc;

use axum::{
    extract::Request,
    http::{header, HeaderMap},
    response::Response,
};
use tracing::info;

use super::response::unauthorized;
use crate::app_state::AppState;
use crate::shared::security::{constant_time_str_eq, RemoteContext};
use crate::shared::ws_upgrade::{
    offered_subprotocols, require_origin, validate_ws_origin, WsClient,
};

const WS_TOKEN_PREFIX: &str = "cadencr-token.";

/// Authenticate an upgrade to a known WebSocket route: the request comes back
/// with the [`WsClient`] its handler takes. Each listener's auth middleware
/// calls it in place of its bearer check, which browsers cannot pass (they
/// can't set custom headers on an upgrade).
pub(super) async fn admit_ws(
    state: &AppState,
    remote: Option<&RemoteContext>,
    mut request: Request,
) -> Result<Request, Response> {
    let (subprotocol, device_id) = authenticate_ws(request.headers(), state, remote).await?;
    let client = match device_id {
        None => WsClient::local(subprotocol),
        Some(id) => {
            let live = state.mesh.remote.live();
            let path: Arc<str> = request.uri().path().into();
            WsClient::device(subprotocol, id, move |socket| {
                let (live, path) = (live.clone(), path.clone());
                Box::pin(async move {
                    if !live.run(id, socket).await {
                        info!(
                            device_id = id,
                            %path,
                            "remote WebSocket force-closed (device revoked or remote access off)"
                        );
                    }
                })
            })
        }
    };
    request.extensions_mut().insert(client);
    Ok(request)
}

/// Authenticate a WebSocket upgrade for whichever listener it arrived on.
/// Returns the optional subprotocol to echo back (the browser rejects the handshake
/// unless the server reflects it) plus, on the remote listener, the
/// authenticated device id (used for revoke force-close + audit) — `None` on
/// loopback, which trusts the launch token.
///
/// `remote` is `Some` only on the network listener; its absence means the
/// loopback listener. Every route of
/// [`is_known_ws_path`](super::auth::is_known_ws_path) goes through this one
/// helper: one that authenticated WS itself could silently accept the wrong
/// credential on the wrong listener.
async fn authenticate_ws(
    headers: &HeaderMap,
    state: &AppState,
    remote: Option<&RemoteContext>,
) -> Result<(Option<String>, Option<i64>), Response> {
    match remote {
        None => {
            validate_ws_origin(headers, state.frontend_port)?;
            // Electron main and the development proxy add this header outside
            // renderer JavaScript. Never echo it as a subprotocol: JS can read
            // WebSocket.protocol after the upgrade.
            if let Some(token) = headers.get(super::auth::AUTH_HEADER) {
                if token
                    .to_str()
                    .is_ok_and(|token| constant_time_str_eq(token, &state.auth_token))
                {
                    return Ok((None, None));
                }
                return Err(unauthorized());
            }
            let proto = validate_ws_token(headers, &state.auth_token)?;
            Ok((Some(proto.to_string()), None))
        }
        Some(ctx) => {
            if !state.mesh.node.net().gate.is_open() {
                return Err(super::node_auth::gate_closed(&state.mesh.node.net().gate));
            }
            let peers = &state.mesh.node.net().origins;
            if !headers
                .get(header::ORIGIN)
                .and_then(|origin| origin.to_str().ok())
                .is_some_and(|origin| peers.contains(origin))
            {
                validate_ws_origin_remote(headers, &ctx.allowed_origins)?;
            }
            let (proto, device_id) = validate_ws_token_remote(
                headers,
                state.mesh.remote.token_cache(),
                &state.read_pool,
                &ctx.pepper,
            )
            .await?;
            Ok((Some(proto), Some(device_id)))
        }
    }
}

/// Returns the matched subprotocol string. The caller MUST echo it back via
/// `WebSocketUpgrade::protocols`, or the browser rejects the handshake.
pub fn validate_ws_token<'a>(
    headers: &'a HeaderMap,
    expected_token: &str,
) -> Result<&'a str, Response> {
    offered_subprotocols(headers)
        .find(|offered| {
            offered
                .strip_prefix(WS_TOKEN_PREFIX)
                .is_some_and(|rest| constant_time_str_eq(rest, expected_token))
        })
        .ok_or_else(unauthorized)
}

/// The token a WebSocket upgrade presents in its `cadencr-token.<token>`
/// subprotocol, unverified.
pub(super) fn presented_ws_token(headers: &HeaderMap) -> Option<&str> {
    offered_subprotocols(headers).find_map(|protocol| protocol.strip_prefix(WS_TOKEN_PREFIX))
}

/// Remote-listener origin check: the served SPA's `Origin` must exactly match
/// one of the listener's `https://<host>` origins. Missing `Origin` (non-browser
/// clients) is allowed — the device token via subprotocol is the real gate.
pub fn validate_ws_origin_remote(
    headers: &HeaderMap,
    allowed_origins: &[String],
) -> Result<(), Response> {
    require_origin(headers, |origin| {
        allowed_origins.iter().any(|allowed| allowed == origin)
    })
}

/// Remote-listener token check: resolve the `cadencr-token.<raw>` subprotocol to
/// an active device id. Returns the matched subprotocol (to echo back) and the
/// device id. Unlike the loopback path, this accepts device tokens only — never
/// the launch token.
pub async fn validate_ws_token_remote(
    headers: &HeaderMap,
    cache: &crate::domain::remote::tokens::DeviceTokenCache,
    pool: &sqlx::SqlitePool,
    pepper: &[u8],
) -> Result<(String, i64), Response> {
    for token in offered_subprotocols(headers) {
        if let Some(rest) = token.strip_prefix(WS_TOKEN_PREFIX) {
            if let Some(id) =
                crate::domain::remote::tokens::verify_device_token(cache, pool, pepper, rest).await
            {
                return Ok((token.to_string(), id));
            }
        }
    }

    Err(unauthorized())
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::{HeaderName, HeaderValue, StatusCode};

    fn make_headers(entries: &[(&str, &str)]) -> HeaderMap {
        let mut h = HeaderMap::new();
        for (k, v) in entries {
            h.append(
                HeaderName::from_bytes(k.as_bytes()).unwrap(),
                HeaderValue::from_str(v).unwrap(),
            );
        }
        h
    }

    #[test]
    fn token_accepts_matching_subprotocol() {
        let h = make_headers(&[("sec-websocket-protocol", "cadencr-token.secret")]);
        let picked = validate_ws_token(&h, "secret").unwrap();
        assert_eq!(picked, "cadencr-token.secret");
    }

    #[test]
    fn token_accepts_comma_list_with_match() {
        let h = make_headers(&[(
            "sec-websocket-protocol",
            "other-proto, cadencr-token.secret",
        )]);
        assert_eq!(
            validate_ws_token(&h, "secret").unwrap(),
            "cadencr-token.secret"
        );
    }

    #[test]
    fn token_accepts_repeated_header() {
        let h = make_headers(&[
            ("sec-websocket-protocol", "other-proto"),
            ("sec-websocket-protocol", "cadencr-token.secret"),
        ]);
        assert_eq!(
            validate_ws_token(&h, "secret").unwrap(),
            "cadencr-token.secret"
        );
    }

    #[test]
    fn token_rejects_wrong_value() {
        let h = make_headers(&[("sec-websocket-protocol", "cadencr-token.wrong")]);
        let err = validate_ws_token(&h, "secret").unwrap_err();
        assert_eq!(err.status(), StatusCode::UNAUTHORIZED);
    }

    #[test]
    fn token_rejects_missing_subprotocol() {
        let h = make_headers(&[]);
        let err = validate_ws_token(&h, "secret").unwrap_err();
        assert_eq!(err.status(), StatusCode::UNAUTHORIZED);
    }

    #[test]
    fn remote_origin_matches_served_https_origin() {
        let allowed = vec!["https://192.168.1.5:5006".to_string()];
        let ok = make_headers(&[("origin", "https://192.168.1.5:5006")]);
        assert!(validate_ws_origin_remote(&ok, &allowed).is_ok());

        let bad = make_headers(&[("origin", "https://evil.example")]);
        assert_eq!(
            validate_ws_origin_remote(&bad, &allowed)
                .unwrap_err()
                .status(),
            StatusCode::FORBIDDEN
        );

        // Missing origin (non-browser client) is allowed; the device token gates.
        assert!(validate_ws_origin_remote(&make_headers(&[]), &allowed).is_ok());
    }

    async fn test_state(auth_token: &str) -> AppState {
        let pool = sqlx::SqlitePool::connect("sqlite::memory:")
            .await
            .expect("pool");
        let mut state = AppState::with_pool(pool);
        state.auth_token = auth_token.into();
        state.frontend_port = 1420;
        state
    }

    fn remote_ctx() -> RemoteContext {
        RemoteContext {
            allowed_hosts: Arc::new(vec!["192.168.1.5:5006".to_string()]),
            allowed_origins: Arc::new(vec!["https://192.168.1.5:5006".to_string()]),
            pepper: Arc::new(vec![0u8; 32]),
        }
    }

    #[tokio::test]
    async fn loopback_ws_accepts_the_launch_token() {
        let state = test_state("launch-token").await;
        let headers = make_headers(&[
            ("origin", "file://"),
            ("sec-websocket-protocol", "cadencr-token.launch-token"),
        ]);
        let (proto, device_id) = authenticate_ws(&headers, &state, None).await.unwrap();
        assert_eq!(proto.as_deref(), Some("cadencr-token.launch-token"));
        assert!(device_id.is_none(), "loopback carries no device id");
    }

    #[tokio::test]
    async fn loopback_header_auth_never_echoes_the_launch_credential() {
        let state = test_state("launch-token").await;
        let headers = make_headers(&[("origin", "file://"), ("x-cadencr-token", "launch-token")]);
        let (protocol, device_id) = authenticate_ws(&headers, &state, None).await.unwrap();
        assert!(
            protocol.is_none(),
            "the bearer must not become WebSocket.protocol"
        );
        assert!(device_id.is_none());
        let foreign = make_headers(&[
            ("origin", "https://evil.example"),
            ("x-cadencr-token", "launch-token"),
        ]);
        assert_eq!(
            authenticate_ws(&foreign, &state, None)
                .await
                .unwrap_err()
                .status(),
            StatusCode::FORBIDDEN
        );
        let wrong = make_headers(&[
            ("x-cadencr-token", "wrong"),
            ("sec-websocket-protocol", "cadencr-token.launch-token"),
        ]);
        assert_eq!(
            authenticate_ws(&wrong, &state, None)
                .await
                .unwrap_err()
                .status(),
            StatusCode::UNAUTHORIZED
        );
    }

    #[tokio::test]
    async fn remote_ws_never_accepts_a_launch_header() {
        let state = test_state("launch-token").await;
        let headers = make_headers(&[
            ("origin", "https://192.168.1.5:5006"),
            ("x-cadencr-token", "launch-token"),
        ]);
        assert_eq!(
            authenticate_ws(&headers, &state, Some(&remote_ctx()))
                .await
                .unwrap_err()
                .status(),
            StatusCode::UNAUTHORIZED
        );
    }

    #[tokio::test]
    async fn remote_ws_rejects_the_launch_token() {
        // The launch token is loopback-only. On the remote listener it isn't a
        // device token (not in the DB), so the upgrade must be unauthorized —
        // this is the property the shared helper guarantees for every WS route.
        let state = test_state("launch-token").await;
        let ctx = remote_ctx();
        let headers = make_headers(&[
            ("origin", "https://192.168.1.5:5006"),
            ("sec-websocket-protocol", "cadencr-token.launch-token"),
        ]);
        let err = authenticate_ws(&headers, &state, Some(&ctx))
            .await
            .unwrap_err();
        assert_eq!(err.status(), StatusCode::UNAUTHORIZED);
    }

    #[tokio::test]
    async fn remote_ws_rejects_a_foreign_origin() {
        let state = test_state("launch-token").await;
        let ctx = remote_ctx();
        let headers = make_headers(&[
            ("origin", "https://evil.example"),
            ("sec-websocket-protocol", "cadencr-token.whatever"),
        ]);
        let err = authenticate_ws(&headers, &state, Some(&ctx))
            .await
            .unwrap_err();
        assert_eq!(err.status(), StatusCode::FORBIDDEN);
    }
}
