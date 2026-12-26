//! What a WebSocket upgrade presents before anything is trusted: its origin
//! and its subprotocols.
#![expect(
    clippy::result_large_err,
    reason = "the error is the response the handler returns"
)]

use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};

/// Local Vite origins shared by HTTP, WebSockets and the visual shell.
/// Packaged renderers have a different origin policy for each protocol.
pub fn dev_renderer_origins(port: u16) -> impl Iterator<Item = String> {
    ["localhost", "127.0.0.1"]
        .into_iter()
        .filter(|_| cfg!(debug_assertions))
        .map(move |host| format!("http://{host}:{port}"))
}

/// CORS doesn't apply to WebSockets; this is the only gate against drive-by
/// upgrades. Non-browser clients may omit `Origin` — they still must present
/// the bearer token via subprotocol.
pub fn validate_ws_origin(headers: &HeaderMap, frontend_port: u16) -> Result<(), Response> {
    require_origin(headers, |origin| {
        is_allowed_ws_origin(origin, frontend_port)
    })
}

fn is_allowed_ws_origin(origin: &str, frontend_port: u16) -> bool {
    // Packaged Electron renderers connect from file:// and may present a
    // serialized `null` origin. This broadens origin acceptance only for the
    // local desktop shell; the per-launch WebSocket token remains the real
    // authorization gate.
    if origin == "file://" || origin == "null" {
        return true;
    }
    dev_renderer_origins(frontend_port).any(|allowed| origin == allowed)
}

/// 403 when the client says it comes from an origin `allowed` refuses.
/// Non-browser clients may omit `Origin`: the token is their only gate.
pub fn require_origin(
    headers: &HeaderMap,
    allowed: impl FnOnce(&str) -> bool,
) -> Result<(), Response> {
    let forbidden = |reason: &'static str| (StatusCode::FORBIDDEN, reason).into_response();
    let Some(origin) = headers.get(header::ORIGIN) else {
        return Ok(());
    };
    let Ok(origin) = origin.to_str() else {
        return Err(forbidden("invalid origin"));
    };
    if allowed(origin) {
        Ok(())
    } else {
        Err(forbidden("origin not allowed"))
    }
}

/// Every subprotocol the client offered. `Sec-WebSocket-Protocol` can be a
/// single comma-list or repeated headers; non-UTF-8 values are skipped.
pub fn offered_subprotocols(headers: &HeaderMap) -> impl Iterator<Item = &str> {
    headers
        .get_all(header::SEC_WEBSOCKET_PROTOCOL)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(','))
        .map(str::trim)
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::{HeaderName, HeaderValue};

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
    fn origin_accepts_desktop_webviews() {
        for origin in ["file://", "null"] {
            let h = make_headers(&[("origin", origin)]);
            assert!(validate_ws_origin(&h, 1420).is_ok());
        }
    }

    #[test]
    fn origin_accepts_dev_server_in_debug() {
        let h = make_headers(&[("origin", "http://localhost:1420")]);
        assert!(validate_ws_origin(&h, 1420).is_ok());
    }

    #[test]
    fn origin_rejects_unknown() {
        let h = make_headers(&[("origin", "https://evil.example")]);
        let err = validate_ws_origin(&h, 1420).unwrap_err();
        assert_eq!(err.status(), StatusCode::FORBIDDEN);
    }

    #[test]
    fn origin_allows_missing() {
        let h = make_headers(&[]);
        assert!(validate_ws_origin(&h, 1420).is_ok());
    }

    #[test]
    fn origin_accepts_custom_debug_port() {
        let h = make_headers(&[("origin", "http://127.0.0.1:4242")]);
        assert!(validate_ws_origin(&h, 4242).is_ok());
    }
}
