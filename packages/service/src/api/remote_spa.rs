use std::path::Path;

use tower_http::services::{ServeDir, ServeFile};

/// The app page built for remote browsers: `index.html` without the desktop's
/// CSP `<meta>` tag (the desktop's `electron/renderer-csp-meta.ts`). A browser
/// enforces that tag on top of the policy this listener sends, and it only
/// allows the desktop's loopback service: no `/visual-frame`, no paired machine.
const REMOTE_PAGE: &str = "remote.html";

/// Serve the built SPA, falling back to its page for `/` and any unmatched path
/// so the client-side router (TanStack) can handle deep links. Mounted as the
/// remote router's `fallback_service`, so it only runs for paths the API
/// routers didn't claim.
///
/// The renderer build writes a Brotli copy beside each compressible file
/// (`app.js.br`, see the desktop's `electron/precompress-renderer.ts`): a
/// client accepting `br` gets it as is, so an asset is compressed once at
/// build time, at a high quality, instead of on every request. Files
/// without one (or a client without `br`) go through the remote compression
/// layer as before, which leaves an already-encoded response alone.
pub fn spa_service(renderer_dir: &Path) -> ServeDir<ServeFile> {
    let remote_page = renderer_dir.join(REMOTE_PAGE);
    // A renderer built before `remote.html` existed only has `index.html`.
    let page = if remote_page.is_file() {
        remote_page
    } else {
        renderer_dir.join("index.html")
    };
    ServeDir::new(renderer_dir)
        .append_index_html_on_directories(false)
        .precompressed_br()
        .fallback(ServeFile::new(page).precompressed_br())
}

/// Remote listener only: loopback bandwidth makes compression pure CPU (a
/// 9 MB diff crosses loopback in ~2 ms; gzip at its fastest takes ~33 ms).
/// Remote devices are bandwidth-bound, so Brotli at tower-http's default
/// (quality 4) wins on cellular links; gzip serves clients without `br`.
/// Sits outside auth so 401 bodies also compress, skips `Upgrade` (WebSocket),
/// and skips already-compressed WOFF/WOFF2 fonts.
pub fn remote_compression_layer(
) -> tower_http::compression::CompressionLayer<impl tower_http::compression::Predicate> {
    use tower_http::compression::predicate::{DefaultPredicate, NotForContentType, Predicate};
    let predicate = DefaultPredicate::new()
        .and(NotForContentType::new("font/woff2"))
        .and(NotForContentType::new("font/woff"));
    tower_http::compression::CompressionLayer::new().compress_when(predicate)
}

/// The remote router serving a renderer, for tests here and in `api`.
#[cfg(test)]
pub(crate) mod test_support {
    use axum::body::Body;
    use axum::http::{Request, Response};
    use axum::Router;
    use tower::ServiceExt;

    use crate::app_state::AppState;

    pub(crate) const SCRIPT: &str = "let x = 1;\n";
    pub(crate) const PRECOMPRESSED: &[u8] = b"brotli bytes from the build";

    /// `assets/app.js` and `index.html`, with their build-time Brotli copies
    /// when `copies` is set.
    pub(crate) fn renderer(copies: bool) -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("assets")).unwrap();
        std::fs::write(dir.path().join("assets/app.js"), SCRIPT.repeat(4096)).unwrap();
        std::fs::write(dir.path().join("index.html"), "<html></html>").unwrap();
        if copies {
            std::fs::write(dir.path().join("assets/app.js.br"), PRECOMPRESSED).unwrap();
            std::fs::write(dir.path().join("index.html.br"), PRECOMPRESSED).unwrap();
        }
        dir
    }

    /// The `Host` [`remote_router`] answers to.
    pub(crate) const HOST: &str = "remote.test";
    /// What [`remote_router`] hashes its tokens with.
    pub(crate) const PEPPER: &[u8] = &[7; 32];

    /// The whole remote router, called by a device of the LAN.
    pub(crate) fn remote_router(state: AppState, renderer: &std::path::Path) -> Router {
        let context = crate::shared::security::RemoteContext {
            allowed_hosts: std::sync::Arc::new(vec![HOST.to_string()]),
            allowed_origins: std::sync::Arc::new(Vec::new()),
            pepper: std::sync::Arc::new(PEPPER.to_vec()),
        };
        let caller = std::net::SocketAddr::from(([192, 168, 1, 20], 50_000));
        crate::api::build_remote_router(state, renderer, context)
            .layer(axum::Extension(axum::extract::ConnectInfo(caller)))
    }

    /// A GET through [`remote_router`] (public SPA paths need no device token).
    pub(crate) async fn get(renderer: &std::path::Path, uri: &str, accept: &str) -> Response<Body> {
        let pool = sqlx::SqlitePool::connect("sqlite::memory:").await.unwrap();
        let request = Request::get(uri)
            .header("host", HOST)
            .header("accept-encoding", accept)
            .body(Body::empty())
            .unwrap();
        remote_router(AppState::with_pool(pool), renderer)
            .oneshot(request)
            .await
            .unwrap()
    }

    pub(crate) async fn body(response: Response<Body>) -> Vec<u8> {
        axum::body::to_bytes(response.into_body(), 1 << 20)
            .await
            .unwrap()
            .to_vec()
    }
}

#[cfg(test)]
mod tests {
    use super::test_support::{body, get, renderer, PRECOMPRESSED, SCRIPT};

    #[tokio::test]
    async fn serves_the_build_time_brotli_copy_as_is() {
        let renderer = renderer(true);
        for uri in ["/assets/app.js", "/", "/ws-session/deep-link"] {
            let response = get(renderer.path(), uri, "gzip, br").await;
            assert!(
                response.status().is_success(),
                "{uri}: {:?}",
                response.status()
            );
            assert_eq!(response.headers()["content-encoding"], "br", "{uri}");
            assert_eq!(response.headers()["vary"], "accept-encoding", "{uri}");
            let content_type = response.headers()["content-type"].to_str().unwrap();
            let expected = if uri == "/assets/app.js" {
                "javascript"
            } else {
                "text/html"
            };
            assert!(content_type.contains(expected), "{uri}: {content_type}");
            // Not compressed a second time by the remote compression layer.
            assert_eq!(body(response).await, PRECOMPRESSED, "{uri}");
        }
    }

    #[tokio::test]
    async fn serves_the_page_built_for_remote_browsers() {
        let renderer = renderer(false);
        std::fs::write(renderer.path().join("remote.html"), "<html>remote</html>").unwrap();
        for uri in ["/", "/?notifFeature=1", "/ws-session/deep-link"] {
            let response = get(renderer.path(), uri, "identity").await;
            assert!(response.status().is_success(), "{uri}");
            assert_eq!(body(response).await, b"<html>remote</html>", "{uri}");
        }
    }

    #[tokio::test]
    async fn a_client_without_brotli_still_gets_the_file_compressed() {
        let renderer = renderer(true);
        let response = get(renderer.path(), "/assets/app.js", "gzip").await;
        assert_eq!(response.headers()["content-encoding"], "gzip");

        let plain = get(renderer.path(), "/assets/app.js", "identity").await;
        assert!(plain.headers().get("content-encoding").is_none());
        assert_eq!(body(plain).await, SCRIPT.repeat(4096).as_bytes());
    }

    #[tokio::test]
    async fn does_not_recompress_woff2_fonts() {
        let renderer = renderer(false);
        let raw_woff2: Vec<u8> = (0..4096).map(|i| ((i * 31 + 17) & 0xff) as u8).collect();
        std::fs::write(renderer.path().join("assets/inter.woff2"), &raw_woff2).unwrap();

        let response = get(renderer.path(), "/assets/inter.woff2", "gzip, br").await;
        assert!(response.status().is_success());
        assert!(
            response.headers().get("content-encoding").is_none(),
            "woff2 must not be recompressed: {:?}",
            response.headers().get("content-encoding")
        );
        let content_type = response.headers()["content-type"].to_str().unwrap();
        assert!(content_type.contains("font/woff2"), "{content_type}");
        assert_eq!(body(response).await, raw_woff2);
    }
}
