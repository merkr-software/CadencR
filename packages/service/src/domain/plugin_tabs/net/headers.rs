//! Header hygiene and `{{secret:<key>}}` substitution for the egress relay.

use std::collections::{BTreeMap, BTreeSet};

use reqwest::header::{HeaderMap, HeaderName, HeaderValue, CONNECTION};

use crate::error::AppError;

/// Never relayed in either direction: connection-scoped (RFC 9110 §7.6.1),
/// set by the relay itself, or cookies (a plugin has no cookie jar).
const STRIPPED: [&str; 14] = [
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "proxy-connection",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
    "host",
    "content-length",
    "cookie",
    "set-cookie",
    "cookie2",
];

const OPEN: &str = "{{";
const CLOSE: &str = "}}";

/// A credential a header names instead of holding it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Placeholder<'a> {
    /// `{{secret:<key>}}`: the stored secret.
    Secret(&'a str),
    /// `{{basic:<user key>:<secret key>}}`: base64 of `<user>:<secret>`, for
    /// `Authorization: Basic …`. The page cannot encode a secret it never sees.
    Basic { user: &'a str, secret: &'a str },
}

impl<'a> Placeholder<'a> {
    /// `inner` is the text between the braces.
    fn parse(inner: &'a str) -> Option<Self> {
        if let Some(key) = inner.strip_prefix("secret:") {
            return Some(Self::Secret(key));
        }
        let (user, secret) = inner.strip_prefix("basic:")?.split_once(':')?;
        Some(Self::Basic { user, secret })
    }

    pub fn secret_key(self) -> &'a str {
        match self {
            Self::Secret(key) => key,
            Self::Basic { secret, .. } => secret,
        }
    }
}

fn is_stripped(name: &str, listed_in_connection: &BTreeSet<String>) -> bool {
    STRIPPED.contains(&name) || name == "set-cookie2" || listed_in_connection.contains(name)
}

/// Header names a `Connection` header nominates as hop-by-hop.
fn connection_tokens<'a>(values: impl Iterator<Item = &'a str>) -> BTreeSet<String> {
    values
        .flat_map(|value| value.split(','))
        .map(|token| token.trim().to_ascii_lowercase())
        .filter(|token| !token.is_empty())
        .collect()
}

/// Every placeholder of `value` with its exact text, in order. Braces around
/// anything else are left alone.
pub fn placeholders(value: &str) -> Vec<(&str, Placeholder<'_>)> {
    let mut found = Vec::new();
    let mut rest = value;
    while let Some(start) = rest.find(OPEN) {
        let after = &rest[start + OPEN.len()..];
        let Some(end) = after.find(CLOSE) else {
            break;
        };
        if let Some(placeholder) = Placeholder::parse(&after[..end]) {
            let text = &rest[start..start + OPEN.len() + end + CLOSE.len()];
            found.push((text, placeholder));
            rest = &after[end + CLOSE.len()..];
        } else {
            rest = after;
        }
    }
    found
}

/// Replace every placeholder of `value` with its `resolved` text, keyed by the
/// placeholder's exact text. One pass: a substituted secret is never read as a
/// placeholder itself.
pub fn substitute(value: &str, resolved: &BTreeMap<String, String>) -> String {
    let mut out = String::with_capacity(value.len());
    let mut rest = value;
    for (text, _) in placeholders(value) {
        let Some((before, after)) = rest.split_once(text) else {
            break;
        };
        out.push_str(before);
        out.push_str(resolved.get(text).map_or(text, String::as_str));
        rest = after;
    }
    out.push_str(rest);
    out
}

/// The outbound header map: names validated, hop-by-hop and cookie headers
/// dropped, placeholders already substituted by the caller. Returns the map
/// and the names whose value carried a secret (dropped on a cross-origin
/// redirect).
pub fn outbound(
    headers: &BTreeMap<String, String>,
    resolved: &BTreeMap<String, String>,
) -> Result<(HeaderMap, Vec<HeaderName>), AppError> {
    let listed = connection_tokens(
        headers
            .iter()
            .filter(|(name, _)| name.eq_ignore_ascii_case(CONNECTION.as_str()))
            .map(|(_, value)| value.as_str()),
    );
    let mut map = HeaderMap::new();
    let mut secret_bearing = Vec::new();
    for (name, value) in headers {
        let name = HeaderName::from_bytes(name.as_bytes())
            .map_err(|_| AppError::BadRequest(format!("`{name}` is not a valid header name")))?;
        if is_stripped(name.as_str(), &listed) {
            continue;
        }
        let carries_secret = !placeholders(value).is_empty();
        // Bytes, not `from_str`: a non-ASCII value (sent `\uXXXX`-escaped in the
        // JSON) goes upstream as UTF-8 rather than being refused.
        let value =
            HeaderValue::from_bytes(substitute(value, resolved).as_bytes()).map_err(|_| {
                AppError::BadRequest(format!("the value of `{name}` is not a valid header value"))
            })?;
        if carries_secret {
            secret_bearing.push(name.clone());
        }
        map.append(name, value);
    }
    Ok((map, secret_bearing))
}

/// The response headers a plugin sees: lowercase names, repeated values joined
/// with `, `, hop-by-hop and cookie headers removed, non-UTF-8 values dropped.
pub fn inbound(headers: &HeaderMap) -> BTreeMap<String, String> {
    let listed = connection_tokens(
        headers
            .get_all(CONNECTION)
            .iter()
            .filter_map(|value| value.to_str().ok()),
    );
    let mut out = BTreeMap::<String, String>::new();
    for (name, value) in headers {
        let name = name.as_str();
        let Ok(value) = value.to_str() else {
            continue;
        };
        if is_stripped(name, &listed) {
            continue;
        }
        out.entry(name.to_string())
            .and_modify(|joined| {
                joined.push_str(", ");
                joined.push_str(value);
            })
            .or_insert_with(|| value.to_string());
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn map(pairs: &[(&str, &str)]) -> BTreeMap<String, String> {
        pairs
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect()
    }

    #[test]
    fn finds_and_substitutes_credential_placeholders() {
        let found = |value| -> Vec<_> {
            placeholders(value)
                .into_iter()
                .map(|(_, placeholder)| placeholder)
                .collect()
        };
        assert_eq!(
            found("Bearer {{secret:token}}"),
            [Placeholder::Secret("token")]
        );
        assert_eq!(
            found("{{secret:a}}-{{ {{basic:email:token}}"),
            [
                Placeholder::Secret("a"),
                Placeholder::Basic {
                    user: "email",
                    secret: "token"
                }
            ]
        );
        for plain in ["{{secret:open", "{{basic:email}}", "{{other:a}}", "{}"] {
            assert!(found(plain).is_empty(), "{plain}");
        }
        // A secret that looks like a placeholder is sent as it is.
        let resolved = map(&[
            ("{{secret:token}}", "{{secret:other}}"),
            ("{{secret:other}}", "leaked"),
        ]);
        assert_eq!(
            substitute("Bearer {{secret:token}}!", &resolved),
            "Bearer {{secret:other}}!"
        );
        assert_eq!(
            substitute("{{secret:missing}}", &resolved),
            "{{secret:missing}}"
        );
        assert_eq!(substitute("plain", &resolved), "plain");
    }

    #[test]
    fn outbound_strips_hop_by_hop_and_cookies_and_tracks_secret_headers() {
        let (headers, secret) = outbound(
            &map(&[
                ("Authorization", "Bearer {{secret:token}}"),
                ("Accept", "application/json"),
                ("Cookie", "a=1"),
                ("Connection", "x-private"),
                ("X-Private", "1"),
                ("Host", "evil.example"),
                ("Transfer-Encoding", "chunked"),
            ]),
            &map(&[("{{secret:token}}", "s3cret")]),
        )
        .unwrap();
        let names: Vec<&str> = headers.keys().map(HeaderName::as_str).collect();
        assert_eq!(names, ["accept", "authorization"]);
        assert_eq!(headers["authorization"], "Bearer s3cret");
        assert_eq!(secret, [HeaderName::from_static("authorization")]);
        assert!(outbound(&map(&[("bad name", "x")]), &BTreeMap::new()).is_err());
        assert!(outbound(&map(&[("x", "a\nb")]), &BTreeMap::new()).is_err());
        let (headers, _) = outbound(&map(&[("X-Name", "日本語")]), &BTreeMap::new()).unwrap();
        assert_eq!(headers["x-name"].as_bytes(), "日本語".as_bytes());
    }

    #[test]
    fn inbound_joins_repeats_and_drops_cookies() {
        let mut headers = HeaderMap::new();
        headers.append("set-cookie", HeaderValue::from_static("a=1"));
        headers.append("vary", HeaderValue::from_static("accept"));
        headers.append("vary", HeaderValue::from_static("origin"));
        headers.append("connection", HeaderValue::from_static("close, x-hop"));
        headers.append("x-hop", HeaderValue::from_static("1"));
        headers.append("content-type", HeaderValue::from_static("text/plain"));
        assert_eq!(
            inbound(&headers),
            map(&[("content-type", "text/plain"), ("vary", "accept, origin")])
        );
    }
}
