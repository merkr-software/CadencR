//! WebSocket upgrades: what one presents before anything is trusted (its
//! origin, its subprotocols), and the [`WsClient`] its handler takes once the
//! service has checked it. The dev origins also serve HTTP CORS and the visual
//! shell.
#![expect(
    clippy::result_large_err,
    reason = "the error is the response the handler returns"
)]

use std::future::Future;
use std::sync::Arc;

use axum::extract::ws::{WebSocket, WebSocketUpgrade};
use axum::extract::FromRequestParts;
use axum::http::{header, request::Parts, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use futures::future::BoxFuture;

use crate::error::AppError;

/// Local Vite origins, the same for every protocol. Packaged renderers have a
/// different origin policy for each.
pub fn dev_renderer_origins(port: u16) -> impl Iterator<Item = String> {
    ["localhost", "127.0.0.1"]
        .into_iter()
        .filter(|_| cfg!(debug_assertions))
        .map(move |host| format!("http://{host}:{port}"))
}

/// CORS doesn't apply to WebSockets; this is the only gate against drive-by
/// upgrades.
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
/// Non-browser clients may omit `Origin`: the token in their subprotocol is
/// their only gate.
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

/// Runs a device's socket: `true` once it ends by itself, `false` when the
/// device lost its access first and the socket was dropped.
type RunSocket = Arc<dyn Fn(BoxFuture<'static, ()>) -> BoxFuture<'static, bool> + Send + Sync>;

/// Who opened a WebSocket, once the service has checked their credentials.
///
/// The service puts it in the requests it lets through to the WebSocket routes
/// it knows. A handler takes it as an argument, so on a route the service does
/// not check, every upgrade is refused.
#[derive(Clone)]
pub struct WsClient {
    /// The offered subprotocol that carried the credential, to echo back.
    subprotocol: Option<String>,
    device: Option<Device>,
}

#[derive(Clone)]
struct Device {
    id: i64,
    run: RunSocket,
}

impl WsClient {
    /// A client of this machine, which keeps its socket as long as it wants.
    pub fn local(subprotocol: Option<String>) -> Self {
        Self {
            subprotocol,
            device: None,
        }
    }

    /// A paired device, whose sockets go through `run` once upgraded.
    pub fn device(
        subprotocol: Option<String>,
        id: i64,
        run: impl Fn(BoxFuture<'static, ()>) -> BoxFuture<'static, bool> + Send + Sync + 'static,
    ) -> Self {
        let run = Arc::new(run);
        Self {
            subprotocol,
            device: Some(Device { id, run }),
        }
    }

    /// The paired device, `None` for a client of this machine.
    pub fn device_id(&self) -> Option<i64> {
        self.device.as_ref().map(|device| device.id)
    }

    /// Echo the subprotocol that carried the credential: a browser fails the
    /// handshake of a server that does not.
    pub fn protocols(&self, ws: WebSocketUpgrade) -> WebSocketUpgrade {
        ws.protocols(self.subprotocol.clone())
    }

    /// Accept the upgrade and `serve` its socket. A device that loses its
    /// access takes the socket with it: `serve` is dropped where it stands,
    /// then `on_revoked` gets the device's id.
    pub fn accept<F>(
        self,
        ws: WebSocketUpgrade,
        serve: impl FnOnce(WebSocket) -> F + Send + 'static,
        on_revoked: impl FnOnce(i64) + Send + 'static,
    ) -> Response
    where
        F: Future<Output = ()> + Send + 'static,
    {
        self.protocols(ws)
            .on_upgrade(move |socket| self.run(serve(socket), on_revoked))
    }

    async fn run(
        self,
        socket: impl Future<Output = ()> + Send + 'static,
        on_revoked: impl FnOnce(i64),
    ) {
        let Some(device) = self.device else {
            return socket.await;
        };
        if !(device.run)(Box::pin(socket)).await {
            on_revoked(device.id);
        }
    }
}

impl<S: Send + Sync> FromRequestParts<S> for WsClient {
    type Rejection = AppError;

    async fn from_request_parts(parts: &mut Parts, _state: &S) -> Result<Self, Self::Rejection> {
        parts.extensions.get::<Self>().cloned().ok_or_else(|| {
            AppError::coded(
                StatusCode::FORBIDDEN,
                "WS_CLIENT_MISSING",
                "Missing authenticated WebSocket client",
            )
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;
    use std::sync::Mutex;

    /// The socket of `client` as it runs, and what happened to it.
    async fn events_of(client: WsClient) -> Vec<String> {
        let events = Arc::new(Mutex::new(Vec::new()));
        let (served, revoked) = (events.clone(), events.clone());
        client
            .run(
                async move { served.lock().unwrap().push("served".into()) },
                move |id| revoked.lock().unwrap().push(format!("device {id} revoked")),
            )
            .await;
        let events = events.lock().unwrap();
        events.clone()
    }

    #[tokio::test]
    async fn only_a_device_that_loses_its_access_is_reported_revoked() {
        assert_eq!(events_of(WsClient::local(None)).await, ["served"]);
        let kept = WsClient::device(None, 7, |socket| {
            Box::pin(async move {
                socket.await;
                true
            })
        });
        assert_eq!(kept.device_id(), Some(7));
        assert_eq!(events_of(kept).await, ["served"]);
        let cut = WsClient::device(None, 7, |_socket| Box::pin(async { false }));
        assert_eq!(events_of(cut).await, ["device 7 revoked"]);
    }

    #[tokio::test]
    async fn a_request_the_service_did_not_check_has_no_client() {
        let (mut parts, ()) = axum::http::Request::new(()).into_parts();
        let refusal = WsClient::from_request_parts(&mut parts, &()).await;
        let status = refusal.err().unwrap().into_response().status();
        assert_eq!(status, StatusCode::FORBIDDEN);
        parts.extensions.insert(WsClient::local(None));
        assert!(WsClient::from_request_parts(&mut parts, &()).await.is_ok());
    }

    fn from_origin(origin: &'static str) -> HeaderMap {
        HeaderMap::from_iter([(header::ORIGIN, HeaderValue::from_static(origin))])
    }

    #[test]
    fn origin_accepts_desktop_webviews() {
        for origin in ["file://", "null"] {
            let h = from_origin(origin);
            assert!(validate_ws_origin(&h, 1420).is_ok());
        }
    }

    #[test]
    fn origin_accepts_dev_server_in_debug() {
        let h = from_origin("http://localhost:1420");
        assert!(validate_ws_origin(&h, 1420).is_ok());
    }

    #[test]
    fn origin_rejects_unknown() {
        let h = from_origin("https://evil.example");
        let err = validate_ws_origin(&h, 1420).unwrap_err();
        assert_eq!(err.status(), StatusCode::FORBIDDEN);
    }

    #[test]
    fn origin_allows_missing() {
        let h = HeaderMap::new();
        assert!(validate_ws_origin(&h, 1420).is_ok());
    }

    #[test]
    fn origin_accepts_custom_debug_port() {
        let h = from_origin("http://127.0.0.1:4242");
        assert!(validate_ws_origin(&h, 4242).is_ok());
    }
}
