//! A remote URL split into what may be shown and stored, and what may not.
//!
//! The public URL is what git clones, what `remote.origin.url` records and
//! what the API returns: no password, no HTTP(S) user (a token often stands
//! there: `https://<token>@host/p`), no query (`?private_token=…`) and no
//! fragment. The HTTP(S) user and password become a [`RemoteAuth`] that the
//! clone hands to git through its credential mechanism only.

use percent_encoding::percent_decode_str;

/// Credentials taken out of an HTTP(S) URL. Never serialized, never logged.
#[derive(Clone, PartialEq, Eq)]
pub struct RemoteAuth {
    pub username: String,
    pub password: Option<String>,
}

impl std::fmt::Debug for RemoteAuth {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("RemoteAuth(<redacted>)")
    }
}

impl RemoteAuth {
    /// The secret strings, for redacting output.
    pub fn secrets(&self) -> Vec<String> {
        std::iter::once(&self.username)
            .chain(self.password.as_ref())
            .filter(|secret| !secret.is_empty())
            .cloned()
            .collect()
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SplitRemote {
    pub public_url: String,
    pub auth: Option<RemoteAuth>,
}

/// Split `url` into its public form and its HTTP(S) credentials. Scp-like
/// and local forms carry neither and come back unchanged.
pub fn split_credentials(url: &str) -> SplitRemote {
    let url = url.trim();
    let unchanged = || SplitRemote {
        public_url: url.to_string(),
        auth: None,
    };
    let Some((scheme, rest)) = url.split_once("://") else {
        return unchanged();
    };
    let lower = scheme.to_ascii_lowercase();
    if lower == "file" {
        return unchanged();
    }
    let rest = rest.split(['?', '#']).next().unwrap_or_default();
    let authority_end = rest.find('/').unwrap_or(rest.len());
    let (authority, path) = rest.split_at(authority_end);
    let Some((userinfo, host)) = authority.rsplit_once('@') else {
        return SplitRemote {
            public_url: format!("{scheme}://{authority}{path}"),
            auth: None,
        };
    };
    let (user, password) = match userinfo.split_once(':') {
        Some((user, password)) => (user, Some(password)),
        None => (userinfo, None),
    };
    if matches!(lower.as_str(), "http" | "https") {
        let decode = |text: &str| percent_decode_str(text).decode_utf8_lossy().into_owned();
        let auth =
            (!user.is_empty() || password.is_some_and(|p| !p.is_empty())).then(|| RemoteAuth {
                username: decode(user),
                password: password.map(decode).filter(|p| !p.is_empty()),
            });
        return SplitRemote {
            public_url: format!("{scheme}://{host}{path}"),
            auth,
        };
    }
    // SSH and git:// keep the user (`ssh://git@host/p`): it is no secret, and
    // ssh never reads a password from the URL.
    let public_url = if user.is_empty() {
        format!("{scheme}://{host}{path}")
    } else {
        format!("{scheme}://{user}@{host}{path}")
    };
    SplitRemote {
        public_url,
        auth: None,
    }
}

/// `url` as it may be shown and stored.
pub fn public_url(url: &str) -> String {
    split_credentials(url).public_url
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn public_urls_lose_credentials_query_and_fragment() {
        let cases = [
            ("https://u:tok@github.com/o/r", "https://github.com/o/r"),
            ("https://ghp_token@github.com/o/r", "https://github.com/o/r"),
            ("HTTP://u@h/o/r", "HTTP://h/o/r"),
            ("https://github.com/o/r", "https://github.com/o/r"),
            (
                "https://gitlab.example/g/r.git?private_token=abc#x",
                "https://gitlab.example/g/r.git",
            ),
            ("https://h/o/r?x=@y", "https://h/o/r"),
            ("git@github.com:o/r.git", "git@github.com:o/r.git"),
            ("ssh://git@h:22/o/r", "ssh://git@h:22/o/r"),
            ("ssh://git:pw@h/o/r", "ssh://git@h/o/r"),
            ("ssh://:pw@h/o/r", "ssh://h/o/r"),
            ("file:///srv/o/r", "file:///srv/o/r"),
            ("/srv/o/r", "/srv/o/r"),
        ];
        for (url, expected) in cases {
            assert_eq!(public_url(url), expected, "{url}");
        }
    }

    #[test]
    fn http_credentials_become_auth() {
        let split = split_credentials("https://me%40corp:s%3Acret@git.corp/o/r");
        assert_eq!(split.public_url, "https://git.corp/o/r");
        let auth = split.auth.unwrap();
        assert_eq!(auth.username, "me@corp");
        assert_eq!(auth.password.as_deref(), Some("s:cret"));
        assert_eq!(format!("{auth:?}"), "RemoteAuth(<redacted>)");

        let token = split_credentials("https://ghp_abc@github.com/o/r")
            .auth
            .unwrap();
        assert_eq!((token.username.as_str(), token.password), ("ghp_abc", None));
        assert_eq!(split_credentials("https://github.com/o/r").auth, None);
        assert_eq!(split_credentials("ssh://git:pw@h/o/r").auth, None);
    }
}
