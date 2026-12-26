//! Calls from this machine to a peer's remote listener.
//!
//! A peer's certificate is self-signed: the call pins its SHA-256 fingerprint
//! (learned from the pairing code or an introduction) instead of trusting a
//! CA. A tunnel host (e.g. Tailscale Serve) may terminate TLS with a CA
//! certificate instead; for a DNS name whose pinned handshake fails, the call
//! retries with the system trust store, only for a name the machine
//! advertised itself.
//!
//! Every call is HTTPS, to an address [`AddressPolicy`] allows: a URL a
//! relay or a code slipped in never carries a node token in clear, nor to a
//! service of this host.

use std::collections::HashMap;
use std::sync::{Mutex, PoisonError};
use std::time::Duration;

use serde::de::DeserializeOwned;
use serde::Serialize;

use super::address::{AddressPolicy, PolicyResolver};
use crate::shared::http_relay::{read_capped, ReadError};

mod pinning;
use pinning::pinned_client;

/// Header carrying a node token on the remote listener.
pub const NODE_TOKEN_HEADER: &str = "x-cadencr-node-token";
const CONNECT_TIMEOUT: Duration = Duration::from_secs(4);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(20);
/// A peer's answer (a sync payload at most) is read up to this size.
const MAX_ANSWER_BYTES: usize = 4 * 1024 * 1024;

/// Where and whom to call.
pub struct PeerTarget<'a> {
    /// Tried in order until one answers.
    pub urls: &'a [String],
    pub fingerprint: &'a str,
    pub token: Option<&'a str>,
    /// A DNS name whose pinned handshake fails may be retried with the
    /// system trust store: only for addresses the machine stated itself (a
    /// pairing code, its own sync), never ones a relay supplied.
    pub system_trust: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub enum PeerError {
    /// No URL answered (refused, timed out, or not the pinned machine).
    Offline(String),
    /// The peer answered with an error.
    Rejected {
        status: u16,
        code: Option<String>,
        message: String,
    },
    /// The peer answered something this machine cannot read.
    Invalid(String),
}

impl std::fmt::Display for PeerError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Offline(detail) => write!(f, "unreachable: {detail}"),
            Self::Rejected {
                status,
                code,
                message,
            } => match code {
                Some(code) => write!(f, "refused ({status} {code}): {message}"),
                None => write!(f, "refused ({status}): {message}"),
            },
            Self::Invalid(detail) => write!(f, "unreadable answer: {detail}"),
        }
    }
}

impl PeerError {
    pub fn is_rejected_status(&self, expected: u16) -> bool {
        matches!(self, Self::Rejected { status, .. } if *status == expected)
    }

    /// The peer refused with the error code `expected`.
    pub fn is_rejected_code(&self, expected: &str) -> bool {
        matches!(self, Self::Rejected { code: Some(code), .. } if code == expected)
    }
}

/// One rustls client per pinned fingerprint, plus a system-trust client for
/// tunnels; reused across calls (connection pooling).
#[derive(Default)]
pub struct PeerHttp {
    policy: AddressPolicy,
    pinned: Mutex<HashMap<String, reqwest::Client>>,
    system: Mutex<Option<reqwest::Client>>,
}

impl PeerHttp {
    pub fn new(policy: AddressPolicy) -> Self {
        Self {
            policy,
            ..Self::default()
        }
    }

    pub fn policy(&self) -> AddressPolicy {
        self.policy
    }

    /// `POST url + path` with a JSON body; the answer and the URL that worked.
    pub async fn post<B: Serialize, R: DeserializeOwned>(
        &self,
        target: &PeerTarget<'_>,
        path: &str,
        body: &B,
    ) -> Result<(R, String), PeerError> {
        let call = Call::new(reqwest::Method::POST, path, Some(body));
        self.call(target, call).await.map_err(|failed| failed.error)
    }

    /// [`Self::post`] for a call that must not run twice (it creates
    /// something on the peer): the next address is tried only when this one
    /// was never reached, never after the request may have arrived (a
    /// timeout, a dropped answer). `timeout` replaces the default request
    /// timeout for a call the peer takes long to answer.
    pub async fn post_once<B: Serialize, R: DeserializeOwned>(
        &self,
        target: &PeerTarget<'_>,
        path: &str,
        body: &B,
        timeout: Option<Duration>,
    ) -> Result<(R, String), Failed> {
        let call = Call {
            timeout,
            once: true,
            ..Call::new(reqwest::Method::POST, path, Some(body))
        };
        self.call(target, call).await
    }

    /// `GET url + path` (`path` carries its query); the answer and the URL
    /// that worked.
    pub async fn get<R: DeserializeOwned>(
        &self,
        target: &PeerTarget<'_>,
        path: &str,
    ) -> Result<(R, String), PeerError> {
        let call = Call::<()>::new(reqwest::Method::GET, path, None);
        self.call(target, call).await.map_err(|failed| failed.error)
    }

    async fn call<B: Serialize, R: DeserializeOwned>(
        &self,
        target: &PeerTarget<'_>,
        call: Call<'_, B>,
    ) -> Result<(R, String), Failed> {
        let mut last = PeerError::Offline("the machine has no address".into());
        for base in target.urls {
            if let Err(why) = self.policy.peer_origin(base) {
                last = PeerError::Offline(format!("refused address {why}"));
                continue;
            }
            let url = format!("{}{}", base.trim_end_matches('/'), call.path);
            let pinned = self
                .pinned_client(target.fingerprint)
                .map_err(Failed::unreached)?;
            let request = Request {
                method: &call.method,
                url: &url,
                token: target.token,
                body: call.body,
                timeout: call.timeout,
            };
            let detail = match send(&pinned, &request).await {
                Ok(answer) => return Ok((answer, base.clone())),
                Err(failed) => failed.next_address(call.once)?,
            };
            let detail = if target.system_trust && is_dns_host(base) {
                let system = self.system_client().map_err(Failed::unreached)?;
                match send(&system, &request).await {
                    Ok(answer) => return Ok((answer, base.clone())),
                    Err(failed) => format!("{detail}; {}", failed.next_address(call.once)?),
                }
            } else {
                detail
            };
            last = PeerError::Offline(format!("{base}: {detail}"));
        }
        Err(Failed::unreached(last))
    }

    /// [`Self::post`] to a paired machine, at its known addresses.
    pub async fn post_to_peer<B: Serialize, R: DeserializeOwned>(
        &self,
        peer: &super::peers::PeerRow,
        token: &str,
        path: &str,
        body: &B,
    ) -> Result<(R, String), PeerError> {
        let urls = peer.candidate_urls();
        let fingerprint = peer.fingerprint.clone().unwrap_or_default();
        let target = PeerTarget {
            urls: &urls,
            fingerprint: &fingerprint,
            token: Some(token),
            system_trust: peer.endpoint_from_self,
        };
        self.post(&target, path, body).await
    }

    fn pinned_client(&self, fingerprint: &str) -> Result<reqwest::Client, PeerError> {
        let mut clients = self.pinned.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(client) = clients.get(fingerprint) {
            return Ok(client.clone());
        }
        let client = pinned_client(fingerprint, self.policy).map_err(PeerError::Invalid)?;
        clients.insert(fingerprint.to_string(), client.clone());
        Ok(client)
    }

    fn system_client(&self) -> Result<reqwest::Client, PeerError> {
        let mut slot = self.system.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(client) = slot.as_ref() {
            return Ok(client.clone());
        }
        let client = base_builder(self.policy)
            .build()
            .map_err(|error| PeerError::Invalid(error.to_string()))?;
        *slot = Some(client.clone());
        Ok(client)
    }
}

fn base_builder(policy: AddressPolicy) -> reqwest::ClientBuilder {
    reqwest::Client::builder()
        .https_only(true)
        .dns_resolver(std::sync::Arc::new(PolicyResolver(policy)))
        .connect_timeout(CONNECT_TIMEOUT)
        .timeout(REQUEST_TIMEOUT)
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .http1_only()
}

/// What to ask a peer, at whichever of its addresses answers.
struct Call<'a, B> {
    method: reqwest::Method,
    path: &'a str,
    body: Option<&'a B>,
    timeout: Option<Duration>,
    /// Not idempotent: after a request that may have reached the peer, the
    /// next address is not tried.
    once: bool,
}

impl<'a, B> Call<'a, B> {
    fn new(method: reqwest::Method, path: &'a str, body: Option<&'a B>) -> Self {
        Self {
            method,
            path,
            body,
            timeout: None,
            once: false,
        }
    }
}

/// A call that failed, and whether the peer may have received it: for a
/// call that must not run twice, an `Offline` error after the request left
/// does not say it did not happen.
#[derive(Debug)]
pub struct Failed {
    pub error: PeerError,
    pub reached: bool,
}

impl Failed {
    fn unreached(error: PeerError) -> Self {
        Self {
            error,
            reached: false,
        }
    }

    fn reached(error: PeerError) -> Self {
        Self {
            error,
            reached: true,
        }
    }

    /// Why this address failed, when another one may be tried; otherwise
    /// the error to return.
    fn next_address(self, once: bool) -> Result<String, Self> {
        match self.error {
            PeerError::Offline(detail) if !(once && self.reached) => Ok(detail),
            error => Err(Self { error, ..self }),
        }
    }
}

/// One call to one URL.
struct Request<'a, B> {
    method: &'a reqwest::Method,
    url: &'a str,
    token: Option<&'a str>,
    body: Option<&'a B>,
    timeout: Option<Duration>,
}

async fn send<B: Serialize, R: DeserializeOwned>(
    client: &reqwest::Client,
    call: &Request<'_, B>,
) -> Result<R, Failed> {
    let mut request = client.request(call.method.clone(), call.url);
    if let Some(body) = call.body {
        request = request.json(body);
    }
    if let Some(token) = call.token {
        request = request.header(NODE_TOKEN_HEADER, token);
    }
    if let Some(timeout) = call.timeout {
        request = request.timeout(timeout);
    }
    let response = request.send().await.map_err(|error| {
        // Only a connection that never opened is sure not to have delivered it.
        let offline = PeerError::Offline(error_chain(&error));
        if error.is_connect() {
            Failed::unreached(offline)
        } else {
            Failed::reached(offline)
        }
    })?;
    let status = response.status();
    let bytes = read_capped(response, MAX_ANSWER_BYTES)
        .await
        .map_err(|error| {
            Failed::reached(match error {
                ReadError::TooLarge => PeerError::Invalid("the answer is too large".into()),
                ReadError::Body(error) => PeerError::Offline(error_chain(&error)),
            })
        })?;
    if !status.is_success() {
        let parsed = serde_json::from_slice::<ErrorBody>(&bytes).ok();
        return Err(Failed::reached(PeerError::Rejected {
            status: status.as_u16(),
            code: parsed.as_ref().map(|body| body.code.clone()),
            message: parsed.map_or_else(|| status.to_string(), |body| body.error),
        }));
    }
    serde_json::from_slice(&bytes)
        .map_err(|error| Failed::reached(PeerError::Invalid(error.to_string())))
}

/// The service's error body (`AppError`).
#[derive(serde::Deserialize)]
struct ErrorBody {
    error: String,
    code: String,
}

fn error_chain(error: &dyn std::error::Error) -> String {
    let mut text = error.to_string();
    let mut source = error.source();
    while let Some(cause) = source {
        text.push_str(": ");
        text.push_str(&cause.to_string());
        source = cause.source();
    }
    text
}

fn is_dns_host(url: &str) -> bool {
    reqwest::Url::parse(url)
        .ok()
        .and_then(|url| url.host_str().map(str::to_string))
        .is_some_and(|host| !host.starts_with('[') && host.parse::<std::net::IpAddr>().is_err())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_dns_hosts_fall_back_to_the_system_trust_store() {
        assert!(is_dns_host("https://studio.tail1234.ts.net"));
        assert!(!is_dns_host("https://192.168.1.20:5006"));
        assert!(!is_dns_host("https://[::1]:5006"));
        assert!(!is_dns_host("not a url"));
    }

    #[test]
    fn errors_name_their_cause() {
        let rejected = PeerError::Rejected {
            status: 401,
            code: Some("UNAUTHORIZED".into()),
            message: "no".into(),
        };
        assert!(rejected.is_rejected_status(401));
        assert_eq!(rejected.to_string(), "refused (401 UNAUTHORIZED): no");
    }

    /// Counts the connections a listener accepts, and holds them open
    /// without a word.
    async fn silent_listener() -> (String, std::sync::Arc<std::sync::atomic::AtomicUsize>) {
        use std::sync::atomic::{AtomicUsize, Ordering};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("https://{}", listener.local_addr().unwrap());
        let accepted = std::sync::Arc::new(AtomicUsize::new(0));
        let count = std::sync::Arc::clone(&accepted);
        tokio::spawn(async move {
            let mut held = Vec::new();
            while let Ok((stream, _)) = listener.accept().await {
                count.fetch_add(1, Ordering::SeqCst);
                held.push(stream);
            }
        });
        (url, accepted)
    }

    /// A call that must not run twice skips an address that refuses the
    /// connection, and stops at one that took it without answering.
    #[tokio::test]
    async fn a_call_that_may_have_arrived_is_not_sent_again() {
        use std::sync::atomic::Ordering;
        let closed = {
            let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            format!("https://{}", listener.local_addr().unwrap())
        };
        let (silent, silent_accepted) = silent_listener().await;
        let (next, next_accepted) = silent_listener().await;
        let urls = [closed, silent, next];
        let target = PeerTarget {
            urls: &urls,
            fingerprint: "00",
            token: None,
            system_trust: false,
        };
        let failed = PeerHttp::new(AddressPolicy::LOOPBACK_ALLOWED)
            .post_once::<_, serde_json::Value>(
                &target,
                "/spawn",
                &serde_json::json!({}),
                Some(Duration::from_millis(300)),
            )
            .await
            .unwrap_err();
        assert!(failed.reached, "{failed:?}");
        assert!(matches!(failed.error, PeerError::Offline(_)), "{failed:?}");
        assert_eq!(silent_accepted.load(Ordering::SeqCst), 1);
        assert_eq!(next_accepted.load(Ordering::SeqCst), 0);
    }

    /// A plain-HTTP or loopback address never gets a connection, let alone
    /// the node token, unless the local policy allows loopback.
    #[tokio::test]
    async fn refused_addresses_are_never_called() {
        use std::sync::atomic::Ordering;
        let (silent, accepted) = silent_listener().await;
        let plain = silent.replace("https://", "http://");
        let urls = [plain.clone(), silent.clone()];
        let target = PeerTarget {
            urls: &urls,
            fingerprint: "00",
            token: Some("secret"),
            system_trust: true,
        };
        let error = PeerHttp::default()
            .post::<_, serde_json::Value>(&target, "/sync", &serde_json::json!({}))
            .await
            .unwrap_err();
        assert!(
            matches!(&error, PeerError::Offline(detail) if detail.contains("refused address")),
            "{error}"
        );
        assert_eq!(accepted.load(Ordering::SeqCst), 0);
        let only_plain = [plain];
        let target = PeerTarget {
            urls: &only_plain,
            ..target
        };
        PeerHttp::new(AddressPolicy::LOOPBACK_ALLOWED)
            .post::<_, serde_json::Value>(&target, "/sync", &serde_json::json!({}))
            .await
            .unwrap_err();
        assert_eq!(accepted.load(Ordering::SeqCst), 0, "http:// is never sent");
    }

    /// A listener whose certificate is not the pinned one is unreachable,
    /// not trusted; the right fingerprint gets through.
    #[tokio::test]
    async fn calls_pin_the_certificate_fingerprint() {
        let dir = tempfile::tempdir().unwrap();
        let tls =
            crate::domain::remote::tls::load_or_generate(dir.path(), vec!["127.0.0.1".into()])
                .await
                .unwrap();
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        listener.set_nonblocking(true).unwrap();
        let app = axum::Router::new().route(
            "/echo",
            axum::routing::post(
                |axum::Json(body): axum::Json<serde_json::Value>| async move { axum::Json(body) },
            ),
        );
        let server = axum_server::from_tcp_rustls(listener, tls.config).unwrap();
        let handle = axum_server::Handle::<std::net::SocketAddr>::new();
        tokio::spawn(server.handle(handle.clone()).serve(app.into_make_service()));
        handle.listening().await.unwrap();

        let http = PeerHttp::new(AddressPolicy::LOOPBACK_ALLOWED);
        let urls = [format!("https://127.0.0.1:{port}")];
        let body = serde_json::json!({ "hello": "mesh" });
        let wrong = PeerTarget {
            urls: &urls,
            fingerprint: "00:11",
            token: None,
            system_trust: false,
        };
        let error = http
            .post::<_, serde_json::Value>(&wrong, "/echo", &body)
            .await
            .unwrap_err();
        assert!(matches!(error, PeerError::Offline(_)), "{error}");
        let right = PeerTarget {
            urls: &urls,
            fingerprint: &tls.fingerprint,
            token: Some("t"),
            system_trust: false,
        };
        let (answer, used) = http
            .post::<_, serde_json::Value>(&right, "/echo", &body)
            .await
            .unwrap();
        assert_eq!(answer, body);
        assert_eq!(used, urls[0]);
        handle.shutdown();
    }
}
