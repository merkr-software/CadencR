use std::time::Duration;

use futures::StreamExt as _;
use reqwest::{Method, StatusCode};
use serde::de::DeserializeOwned;
use serde::Serialize;

use super::API_VERSION;
use crate::author_release::remote::GitHubReleaseClient;
use crate::author_release::Error as AppError;

const MAX_JSON_BYTES: usize = 2 * 1024 * 1024;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
const UPLOAD_TIMEOUT: Duration = Duration::from_secs(120);

pub(super) struct Transport {
    client: reqwest::Client,
    api_base: String,
    upload_base: String,
}

impl Transport {
    pub(super) fn production(client: GitHubReleaseClient) -> Self {
        Self {
            client: client.http().clone(),
            api_base: "https://api.github.com".into(),
            upload_base: "https://uploads.github.com".into(),
        }
    }

    #[cfg(test)]
    pub(super) fn fixture(client: reqwest::Client, base: String) -> Self {
        Self {
            client,
            api_base: base.clone(),
            upload_base: base,
        }
    }

    pub(super) async fn get_json<T: DeserializeOwned>(
        &self,
        token: &str,
        path: &str,
    ) -> Result<T, AppError> {
        self.json(Method::GET, token, path, Option::<&()>::None)
            .await
    }

    pub(super) async fn post_json<B: Serialize, T: DeserializeOwned>(
        &self,
        token: &str,
        path: &str,
        body: &B,
    ) -> Result<T, AppError> {
        self.json(Method::POST, token, path, Some(body)).await
    }

    pub(super) async fn patch_json<B: Serialize, T: DeserializeOwned>(
        &self,
        token: &str,
        path: &str,
        body: &B,
    ) -> Result<T, AppError> {
        self.json(Method::PATCH, token, path, Some(body)).await
    }

    async fn json<B: Serialize, T: DeserializeOwned>(
        &self,
        method: Method,
        token: &str,
        path: &str,
        body: Option<&B>,
    ) -> Result<T, AppError> {
        let mut request = self.request(method, token, format!("{}{path}", self.api_base));
        if let Some(body) = body {
            request = request.json(body);
        }
        let response = request.send().await.map_err(transport_error)?;
        decode_json(response).await
    }

    pub(super) async fn upload(
        &self,
        token: &str,
        repository: &str,
        release_id: u64,
        name: &str,
        bytes: &bytes::Bytes,
    ) -> Result<super::models::Asset, AppError> {
        let mut url = reqwest::Url::parse(&format!(
            "{}/repos/{repository}/releases/{release_id}/assets",
            self.upload_base
        ))
        .map_err(|error| AppError::Internal(format!("build GitHub upload URL: {error}")))?;
        url.query_pairs_mut().append_pair("name", name);
        let response = self
            .request(Method::POST, token, url.to_string())
            .header(reqwest::header::CONTENT_TYPE, "application/octet-stream")
            .header(reqwest::header::CONTENT_LENGTH, bytes.len())
            .timeout(UPLOAD_TIMEOUT)
            .body(bytes.clone())
            .send()
            .await
            .map_err(transport_error)?;
        decode_json(response).await
    }

    fn request(&self, method: Method, token: &str, url: String) -> reqwest::RequestBuilder {
        self.client
            .request(method, url)
            .bearer_auth(token)
            .header(reqwest::header::ACCEPT, "application/vnd.github+json")
            .header("x-github-api-version", API_VERSION)
            .header(
                reqwest::header::USER_AGENT,
                concat!("Cadencr/", env!("CARGO_PKG_VERSION")),
            )
            .timeout(REQUEST_TIMEOUT)
    }
}

async fn decode_json<T: DeserializeOwned>(response: reqwest::Response) -> Result<T, AppError> {
    let status = response.status();
    if !status.is_success() {
        return Err(status_error(status, response.headers()));
    }
    if response
        .content_length()
        .is_some_and(|size| size > MAX_JSON_BYTES as u64)
    {
        return Err(remote_error("GitHub response exceeded 2 MiB"));
    }
    let mut stream = response.bytes_stream();
    let mut body = Vec::new();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(transport_error)?;
        if body.len().saturating_add(chunk.len()) > MAX_JSON_BYTES {
            return Err(remote_error("GitHub response exceeded 2 MiB"));
        }
        body.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&body).map_err(|_| remote_error("GitHub returned an invalid response"))
}

fn transport_error(error: reqwest::Error) -> AppError {
    remote_error(if error.is_timeout() {
        "GitHub request timed out; review the remote draft before retrying"
    } else {
        "GitHub request failed; review the remote draft before retrying"
    })
}

fn parse_retry_after_seconds(headers: &reqwest::header::HeaderMap) -> Option<u64> {
    let value = headers
        .get(reqwest::header::RETRY_AFTER)?
        .to_str()
        .ok()?
        .trim();
    if value.is_empty() || !value.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    value.parse::<u64>().ok().filter(|seconds| *seconds > 0)
}

fn is_rate_limited(status: StatusCode, headers: &reqwest::header::HeaderMap) -> bool {
    if status == StatusCode::TOO_MANY_REQUESTS {
        return true;
    }
    if status != StatusCode::FORBIDDEN {
        return false;
    }
    headers.contains_key(reqwest::header::RETRY_AFTER)
        || headers
            .get("x-ratelimit-remaining")
            .and_then(|value| value.to_str().ok())
            .map(str::trim)
            == Some("0")
}

fn rate_limited_error(headers: &reqwest::header::HeaderMap) -> AppError {
    let message = match parse_retry_after_seconds(headers) {
        Some(seconds) => format!(
            "GitHub rate limited release publication; wait {seconds}s (Retry-After) and review the remote draft before retrying"
        ),
        None => {
            "GitHub rate limited release publication; review the remote draft before retrying".into()
        }
    };
    AppError::coded(
        StatusCode::TOO_MANY_REQUESTS,
        "PUBLICATION_RELEASE_RATE_LIMITED",
        &message,
    )
}

fn status_error(status: StatusCode, headers: &reqwest::header::HeaderMap) -> AppError {
    if is_rate_limited(status, headers) {
        return rate_limited_error(headers);
    }
    match status {
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => {
            AppError::BadRequest("GitHub rejected the connected account or permission".into())
        }
        StatusCode::NOT_FOUND => AppError::BadRequest("GitHub resource was not found".into()),
        _ => remote_error(&format!(
            "GitHub request failed with status {status}; review the remote draft before retrying"
        )),
    }
}

fn remote_error(message: &str) -> AppError {
    AppError::coded(
        StatusCode::BAD_GATEWAY,
        "PUBLICATION_RELEASE_REMOTE_FAILED",
        message,
    )
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;

    use axum::body::Body;
    use axum::http::{Response, StatusCode};
    use axum::routing::get;
    use axum::Router;

    use super::*;

    #[test]
    fn fixture_transport_uses_only_the_explicit_local_origin() {
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap();
        let transport = Transport::fixture(client, "http://127.0.0.1:1234".into());
        assert_eq!(transport.api_base, "http://127.0.0.1:1234");
        assert_eq!(transport.upload_base, "http://127.0.0.1:1234");
    }

    async fn serve(app: Router) -> String {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        format!("http://{address}")
    }

    fn client() -> reqwest::Client {
        reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap()
    }

    #[tokio::test]
    async fn redirects_are_not_followed_or_credentialed() {
        let hits = Arc::new(AtomicUsize::new(0));
        let target_hits = hits.clone();
        let target = serve(Router::new().route(
            "/stolen",
            get(move || async move {
                target_hits.fetch_add(1, Ordering::SeqCst);
                "{}"
            }),
        ))
        .await;
        let location = format!("{target}/stolen");
        let origin = serve(Router::new().route(
            "/redirect",
            get(move || {
                let location = location.clone();
                async move {
                    Response::builder()
                        .status(StatusCode::FOUND)
                        .header("location", location)
                        .body(Body::empty())
                        .unwrap()
                }
            }),
        ))
        .await;
        let transport = Transport::fixture(client(), origin);
        assert!(transport
            .get_json::<serde_json::Value>("top-secret", "/redirect")
            .await
            .is_err());
        assert_eq!(hits.load(Ordering::SeqCst), 0);
    }

    #[tokio::test]
    async fn oversized_and_malformed_json_are_sanitized_failures() {
        let oversized = vec![b' '; MAX_JSON_BYTES + 1];
        let origin = serve(
            Router::new()
                .route(
                    "/oversized",
                    get(move || {
                        let oversized = oversized.clone();
                        async move { oversized }
                    }),
                )
                .route("/malformed", get(|| async { "not-json" })),
        )
        .await;
        let transport = Transport::fixture(client(), origin);
        for path in ["/oversized", "/malformed"] {
            let error = transport
                .get_json::<serde_json::Value>("top-secret", path)
                .await
                .unwrap_err();
            let rendered = error.to_string();
            assert!(!rendered.contains("top-secret"));
            assert!(!rendered.contains("not-json"));
        }
    }

    fn status_response(
        status: StatusCode,
        header: Option<(&'static str, &'static str)>,
    ) -> Response<Body> {
        let mut builder = Response::builder().status(status);
        if let Some((name, value)) = header {
            builder = builder.header(name, value);
        }
        builder.body(Body::empty()).unwrap()
    }

    #[tokio::test]
    async fn rate_limited_429_and_403_responses_surface_sanitized_retry_after() {
        let mut router = Router::new();
        for (path, status, header) in [
            (
                "/too-many",
                StatusCode::TOO_MANY_REQUESTS,
                Some(("retry-after", "60")),
            ),
            (
                "/secondary-403",
                StatusCode::FORBIDDEN,
                Some(("retry-after", "120")),
            ),
            (
                "/primary-403",
                StatusCode::FORBIDDEN,
                Some(("x-ratelimit-remaining", "0")),
            ),
            (
                "/dirty-retry-after",
                StatusCode::TOO_MANY_REQUESTS,
                Some(("retry-after", "evil-token-value")),
            ),
            ("/plain-403", StatusCode::FORBIDDEN, None),
        ] {
            router = router.route(
                path,
                get(move || async move { status_response(status, header) }),
            );
        }
        let transport = Transport::fixture(client(), serve(router).await);
        for (path, expected_wait) in [
            ("/too-many", Some("wait 60s (Retry-After)")),
            ("/secondary-403", Some("wait 120s (Retry-After)")),
            ("/primary-403", None),
            ("/dirty-retry-after", None),
        ] {
            let error = transport
                .get_json::<serde_json::Value>("top-secret", path)
                .await
                .unwrap_err();
            let AppError::Coded {
                status,
                code,
                message,
            } = error
            else {
                panic!("expected rate-limited coded error for {path}, got {error:?}");
            };
            assert_eq!(status, StatusCode::TOO_MANY_REQUESTS, "{path}");
            assert_eq!(code, "PUBLICATION_RELEASE_RATE_LIMITED", "{path}");
            assert!(!message.contains("evil-token-value"));
            assert!(
                expected_wait.map_or(!message.contains("Retry-After"), |wait| message
                    .contains(wait)),
                "{path}: {message}"
            );
        }
        let plain = transport
            .get_json::<serde_json::Value>("top-secret", "/plain-403")
            .await
            .unwrap_err();
        assert!(matches!(plain, AppError::BadRequest(_)));
    }
}
