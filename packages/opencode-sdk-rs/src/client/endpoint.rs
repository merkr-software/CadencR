use reqwest::Url;

use super::OpenCodeClient;
use crate::error::SdkError;

impl OpenCodeClient {
    pub fn new(port: u16) -> Self {
        Self::with_base_url(format!("http://127.0.0.1:{port}"))
    }

    /// Requests require HTTPS or a literal loopback HTTP address for the
    /// embedded subprocess. Never send local session traffic through a proxy.
    pub fn with_base_url(base_url: impl Into<String>) -> Self {
        Self {
            base_url: base_url.into(),
            http: reqwest::Client::builder()
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .expect("initialize OpenCode HTTP client"),
        }
    }

    pub fn base_url(&self) -> &str {
        &self.base_url
    }

    /// The ACP subprocess speaks HTTP only on loopback. A hostname is not
    /// proof of loopback: do not make a DNS lookup to decide this.
    pub(super) fn endpoint(&self, segments: &[&str]) -> Result<Url, SdkError> {
        let invalid = || SdkError::Protocol("invalid OpenCode endpoint".into());
        let mut url = Url::parse(self.base_url()).map_err(|_| invalid())?;
        let local = url.host_str().is_some_and(|host| {
            host == "[::1]"
                || host
                    .parse::<std::net::Ipv4Addr>()
                    .is_ok_and(|ip| ip.is_loopback())
        });
        if !(url.scheme() == "https" || (url.scheme() == "http" && local))
            || !url.username().is_empty()
            || url.password().is_some()
            || url.query().is_some()
            || url.fragment().is_some()
        {
            return Err(invalid());
        }
        // Url silently drops dot segments. Refuse them instead of changing
        // the route. Serialize each remaining id as a single path segment.
        if segments.iter().any(|id| {
            matches!(*id, "" | "." | "..")
                || id.contains(['/', '\\'])
                || id.chars().any(char::is_control)
        }) {
            return Err(SdkError::Protocol("invalid OpenCode path segment".into()));
        }
        url.path_segments_mut()
            .map_err(|_| invalid())?
            .pop_if_empty()
            .extend(segments);
        Ok(url)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{response::Redirect, routing::get, Router};

    #[test]
    fn only_tls_or_literal_loopback_can_receive_session_data() {
        for base in [
            "http://127.0.0.1:8080",
            "http://[::1]:8080",
            "https://example.org",
        ] {
            let client = OpenCodeClient::with_base_url(base);
            assert!(client.endpoint(&["session", "ses_1"]).is_ok());
        }
        for base in [
            "http://example.org",
            "http://127.0.0.1.example.org",
            "file:///tmp",
            "http://user@127.0.0.1",
            "https://example.org?x",
            "http://0.0.0.0",
        ] {
            assert!(OpenCodeClient::with_base_url(base)
                .endpoint(&["permission"])
                .is_err());
        }
    }

    #[test]
    fn a_session_id_cannot_change_the_route_or_query() {
        let client = OpenCodeClient::with_base_url("https://example.org/v1/");
        for id in ["", ".", "..", "a/b", "a\\b", "a\nb"] {
            assert!(client.endpoint(&["session", id]).is_err());
        }
        let url = client.endpoint(&["session", "a?#%2F", "message"]).unwrap();
        assert_eq!(url.path(), "/v1/session/a%3F%23%252F/message");
        assert_eq!(url.query(), None);
        assert_eq!(url.fragment(), None);
    }

    #[tokio::test]
    async fn a_redirect_cannot_forward_the_request() {
        let app = Router::new()
            .route(
                "/session/id",
                get(|| async { Redirect::temporary("/elsewhere") }),
            )
            .route("/elsewhere", get(|| async { "unexpected" }));
        let client = crate::client::tests::serve(app).await;
        assert!(matches!(
            client.get_session("id").await,
            Err(SdkError::HttpStatus { status: 307, .. })
        ));
    }
}
