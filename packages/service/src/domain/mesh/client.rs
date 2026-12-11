//! Calls from this machine to a peer's remote listener.
//!
//! A peer's certificate is self-signed: the call pins its SHA-256 fingerprint
//! (learned from the pairing code or an introduction) instead of trusting a
//! CA. A tunnel host (e.g. Tailscale Serve) may terminate TLS with a CA
//! certificate instead; for a DNS name whose pinned handshake fails, the call
//! retries with the system trust store.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::crypto::{verify_tls12_signature, verify_tls13_signature, CryptoProvider};
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use rustls::{DigitallySignedStruct, SignatureScheme};
use serde::de::DeserializeOwned;
use serde::Serialize;

use crate::remote::tls::{ensure_crypto_provider, fingerprint_of_der};
use crate::shared::http_relay::{read_capped, ReadError};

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
}

/// One rustls client per pinned fingerprint, plus a system-trust client for
/// tunnels; reused across calls (connection pooling).
#[derive(Default)]
pub struct PeerHttp {
    pinned: Mutex<HashMap<String, reqwest::Client>>,
    system: Mutex<Option<reqwest::Client>>,
}

impl PeerHttp {
    /// `POST url + path` with a JSON body; the answer and the URL that worked.
    pub async fn post<B: Serialize, R: DeserializeOwned>(
        &self,
        target: &PeerTarget<'_>,
        path: &str,
        body: &B,
    ) -> Result<(R, String), PeerError> {
        let mut last = PeerError::Offline("the machine has no address".into());
        for base in target.urls {
            let url = format!("{}{path}", base.trim_end_matches('/'));
            let pinned = self.pinned_client(target.fingerprint)?;
            match send(&pinned, &url, target.token, body).await {
                Err(PeerError::Offline(detail)) if is_dns_host(base) => {
                    let system = self.system_client()?;
                    match send(&system, &url, target.token, body).await {
                        Err(PeerError::Offline(retry)) => {
                            last = PeerError::Offline(format!("{base}: {detail}; {retry}"));
                        }
                        other => return other.map(|answer| (answer, base.clone())),
                    }
                }
                Err(PeerError::Offline(detail)) => {
                    last = PeerError::Offline(format!("{base}: {detail}"));
                }
                other => return other.map(|answer| (answer, base.clone())),
            }
        }
        Err(last)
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
        };
        self.post(&target, path, body).await
    }

    fn pinned_client(&self, fingerprint: &str) -> Result<reqwest::Client, PeerError> {
        let mut clients = self.pinned.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(client) = clients.get(fingerprint) {
            return Ok(client.clone());
        }
        let client = pinned_client(fingerprint).map_err(PeerError::Invalid)?;
        clients.insert(fingerprint.to_string(), client.clone());
        Ok(client)
    }

    fn system_client(&self) -> Result<reqwest::Client, PeerError> {
        let mut slot = self.system.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(client) = slot.as_ref() {
            return Ok(client.clone());
        }
        let client = base_builder()
            .build()
            .map_err(|error| PeerError::Invalid(error.to_string()))?;
        *slot = Some(client.clone());
        Ok(client)
    }
}

fn base_builder() -> reqwest::ClientBuilder {
    reqwest::Client::builder()
        .connect_timeout(CONNECT_TIMEOUT)
        .timeout(REQUEST_TIMEOUT)
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .http1_only()
}

async fn send<B: Serialize, R: DeserializeOwned>(
    client: &reqwest::Client,
    url: &str,
    token: Option<&str>,
    body: &B,
) -> Result<R, PeerError> {
    let mut request = client.post(url).json(body);
    if let Some(token) = token {
        request = request.header(NODE_TOKEN_HEADER, token);
    }
    let response = request
        .send()
        .await
        .map_err(|error| PeerError::Offline(error_chain(&error)))?;
    let status = response.status();
    let bytes = read_capped(response, MAX_ANSWER_BYTES)
        .await
        .map_err(|error| match error {
            ReadError::TooLarge => PeerError::Invalid("the answer is too large".into()),
            ReadError::Body(error) => PeerError::Offline(error_chain(&error)),
        })?;
    if !status.is_success() {
        let parsed = serde_json::from_slice::<ErrorBody>(&bytes).ok();
        return Err(PeerError::Rejected {
            status: status.as_u16(),
            code: parsed.as_ref().map(|body| body.code.clone()),
            message: parsed.map_or_else(|| status.to_string(), |body| body.error),
        });
    }
    serde_json::from_slice(&bytes).map_err(|error| PeerError::Invalid(error.to_string()))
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

fn pinned_client(fingerprint: &str) -> Result<reqwest::Client, String> {
    ensure_crypto_provider();
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let mut config = rustls::ClientConfig::builder_with_provider(Arc::clone(&provider))
        .with_safe_default_protocol_versions()
        .map_err(|error| error.to_string())?
        .dangerous()
        .with_custom_certificate_verifier(Arc::new(FingerprintVerifier {
            expected: fingerprint.to_ascii_uppercase(),
            provider,
        }))
        .with_no_client_auth();
    config.alpn_protocols = vec![b"http/1.1".to_vec()];
    base_builder()
        .use_preconfigured_tls(config)
        .build()
        .map_err(|error| error.to_string())
}

/// Accepts exactly the certificate whose SHA-256 is pinned; handshake
/// signatures are still verified, so only its key holder passes.
#[derive(Debug)]
struct FingerprintVerifier {
    expected: String,
    provider: Arc<CryptoProvider>,
}

impl ServerCertVerifier for FingerprintVerifier {
    fn verify_server_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _server_name: &ServerName<'_>,
        _ocsp_response: &[u8],
        _now: UnixTime,
    ) -> Result<ServerCertVerified, rustls::Error> {
        let presented = fingerprint_of_der(end_entity.as_ref());
        if crate::shared::security::constant_time_str_eq(&presented, &self.expected) {
            Ok(ServerCertVerified::assertion())
        } else {
            Err(rustls::Error::General(
                "the certificate is not the paired machine's".into(),
            ))
        }
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        verify_tls12_signature(
            message,
            cert,
            dss,
            &self.provider.signature_verification_algorithms,
        )
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        verify_tls13_signature(
            message,
            cert,
            dss,
            &self.provider.signature_verification_algorithms,
        )
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.provider
            .signature_verification_algorithms
            .supported_schemes()
    }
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

    /// A listener whose certificate is not the pinned one is unreachable,
    /// not trusted; the right fingerprint gets through.
    #[tokio::test]
    async fn calls_pin_the_certificate_fingerprint() {
        let dir = tempfile::tempdir().unwrap();
        let tls = crate::remote::tls::load_or_generate(dir.path(), vec!["127.0.0.1".into()])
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

        let http = PeerHttp::default();
        let urls = [format!("https://127.0.0.1:{port}")];
        let body = serde_json::json!({ "hello": "mesh" });
        let wrong = PeerTarget {
            urls: &urls,
            fingerprint: "00:11",
            token: None,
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
