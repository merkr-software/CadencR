//! CORS for the loopback listener: the renderer is a cross-origin client in
//! dev (`http://localhost:<frontend port>`) and a `null` origin when packaged.
//! On the remote listener, only pages served by paired machines are
//! cross-origin clients ([`build_peer_cors_layer`]).

use axum::http::header::{HeaderName, CONTENT_TYPE};
use axum::http::Method;
use tower_http::cors::CorsLayer;

/// Local Vite origins shared by HTTP, WebSockets and the visual shell.
/// Packaged renderers have a different origin policy for each protocol.
pub(crate) fn dev_renderer_origins(port: u16) -> impl Iterator<Item = String> {
    ["localhost", "127.0.0.1"]
        .into_iter()
        .filter(|_| cfg!(debug_assertions))
        .map(move |host| format!("http://{host}:{port}"))
}

pub fn build_cors_layer(frontend_port: u16) -> CorsLayer {
    let mut origins = vec!["null".parse().expect("static origin")];
    for origin in dev_renderer_origins(frontend_port) {
        origins.push(origin.parse().expect("frontend origin"));
    }

    CorsLayer::new()
        .allow_origin(origins)
        .allow_headers([
            HeaderName::from_static(super::middleware::AUTH_HEADER),
            HeaderName::from_static(crate::domain::plugin_tabs::principal::PLUGIN_TOKEN_HEADER),
            HeaderName::from_static(crate::domain::plugin_tabs::net::NET_HEADERS_HEADER),
            HeaderName::from_static(crate::domain::plugin_tabs::page_pull_writes::CONFIRMED_HEADER),
            CONTENT_TYPE,
        ])
        // The renderer is cross-origin (file:// in packaged builds): response
        // headers it reads (the egress relay's, a workbook's formula status)
        // must be exposed explicitly.
        .expose_headers([
            HeaderName::from_static(crate::domain::plugin_tabs::net::NET_STATUS_HEADER),
            HeaderName::from_static(crate::domain::plugin_tabs::net::NET_HEADERS_HEADER),
            HeaderName::from_static(crate::domain::editor::document_routes::FORMULAS_HEADER),
        ])
        .allow_methods([
            Method::GET,
            Method::POST,
            Method::PUT,
            Method::DELETE,
            Method::PATCH,
        ])
}

/// Remote listener: a page served by a paired machine may call this one
/// with a device token. The allowed origins follow pairing and sync.
pub fn build_peer_cors_layer(peers: crate::domain::mesh::runtime::PeerOrigins) -> CorsLayer {
    CorsLayer::new()
        .allow_origin(tower_http::cors::AllowOrigin::predicate(
            move |origin, _request| origin.to_str().is_ok_and(|origin| peers.contains(origin)),
        ))
        .allow_headers([
            HeaderName::from_static(super::middleware::AUTH_HEADER),
            CONTENT_TYPE,
        ])
        .allow_methods([
            Method::GET,
            Method::POST,
            Method::PUT,
            Method::DELETE,
            Method::PATCH,
        ])
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use axum::http::{header, Request, StatusCode};
    use axum::routing::post;
    use tower::ServiceExt;

    #[tokio::test]
    async fn the_remote_listener_admits_paired_origins_only() {
        let peers = crate::domain::mesh::runtime::PeerOrigins::default();
        peers.replace(vec!["https://10.0.0.2:5006".into()]);
        let app = axum::Router::new()
            .route("/x", post(|| async { StatusCode::OK }))
            .layer(build_peer_cors_layer(peers));
        let preflight = |origin: &str| {
            Request::builder()
                .method(Method::OPTIONS)
                .uri("/x")
                .header(header::ORIGIN, origin)
                .header(header::ACCESS_CONTROL_REQUEST_METHOD, "POST")
                .header(header::ACCESS_CONTROL_REQUEST_HEADERS, "x-cadencr-token")
                .body(Body::empty())
                .unwrap()
        };
        let allowed = app
            .clone()
            .oneshot(preflight("https://10.0.0.2:5006"))
            .await
            .unwrap();
        assert_eq!(
            allowed.headers()[header::ACCESS_CONTROL_ALLOW_ORIGIN],
            "https://10.0.0.2:5006"
        );
        for origin in ["https://10.0.0.3:5006", "null", "https://evil.example"] {
            let refused = app.clone().oneshot(preflight(origin)).await.unwrap();
            assert!(
                refused
                    .headers()
                    .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
                    .is_none(),
                "{origin}"
            );
        }
    }

    #[tokio::test]
    async fn the_relay_headers_are_allowed_and_exposed() {
        let app = axum::Router::new()
            .route("/x", post(|| async { StatusCode::OK }))
            .layer(build_cors_layer(1420));
        let preflight = Request::builder()
            .method(Method::OPTIONS)
            .uri("/x")
            .header(header::ORIGIN, "null")
            .header(header::ACCESS_CONTROL_REQUEST_METHOD, "POST")
            .header(
                header::ACCESS_CONTROL_REQUEST_HEADERS,
                "x-cadencr-plugin-token,x-cadencr-net-headers,x-cadencr-confirmed,content-type",
            )
            .body(Body::empty())
            .unwrap();
        let response = app.clone().oneshot(preflight).await.unwrap();
        let allowed = response.headers()[header::ACCESS_CONTROL_ALLOW_HEADERS]
            .to_str()
            .unwrap()
            .to_string();
        assert!(allowed.contains("x-cadencr-net-headers"), "{allowed}");
        assert!(allowed.contains("x-cadencr-confirmed"), "{allowed}");
        let request = Request::builder()
            .method(Method::POST)
            .uri("/x")
            .header(header::ORIGIN, "null")
            .body(Body::empty())
            .unwrap();
        let response = app.oneshot(request).await.unwrap();
        let exposed = response.headers()[header::ACCESS_CONTROL_EXPOSE_HEADERS]
            .to_str()
            .unwrap()
            .to_string();
        assert!(exposed.contains("x-cadencr-net-status"), "{exposed}");
        assert!(exposed.contains("x-cadencr-net-headers"), "{exposed}");
    }
}
