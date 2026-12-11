//! A project's identity across machines: its git remote, normalized to
//! `host/owner/repo`.
//!
//! The same repository is written many ways (`git@github.com:o/r.git`,
//! `ssh://git@github.com:22/o/r`, `https://user@github.com/o/r/`); they all
//! normalize to `github.com/o/r`. Rules: the host is lowercased, the user,
//! password and port are dropped (whatever the scheme), a trailing `/` and one
//! `.git` suffix are removed, query and fragment are ignored, nested groups
//! (GitLab subgroups) stay in the path, and the path keeps its case. Local
//! remotes (`/srv/repo.git`, `file:///srv/repo.git`) get the host `local` so a
//! bare repository on disk can be cloned like any other.

use std::fmt;

/// Host recorded for repositories reached through the file system.
pub const LOCAL_HOST: &str = "local";

/// How git reaches a remote: the auth hints depend on it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RemoteTransport {
    Ssh,
    Http,
    Git,
    Local,
}

/// A normalized remote: lowercase host plus at least one path segment, the
/// last of which is the repository name.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RemoteIdentity {
    host: String,
    segments: Vec<String>,
}

impl RemoteIdentity {
    pub fn host(&self) -> &str {
        &self.host
    }

    /// The repository name (the last path segment).
    pub fn repo(&self) -> &str {
        self.segments.last().map(String::as_str).unwrap_or_default()
    }

    /// The path between the host and the repository (`group/subgroup`),
    /// empty for a repository at the host's root.
    pub fn owner(&self) -> String {
        self.segments[..self.segments.len().saturating_sub(1)].join("/")
    }
}

impl fmt::Display for RemoteIdentity {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}/{}", self.host, self.segments.join("/"))
    }
}

/// A remote URL, parsed: its identity and how git reaches it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedRemote {
    pub identity: RemoteIdentity,
    pub transport: RemoteTransport,
}

/// Normalize `url` (any form git accepts for a remote, or an identity
/// already normalized) into its identity.
pub fn normalize(url: &str) -> Result<RemoteIdentity, String> {
    parse(url).map(|parsed| parsed.identity)
}

pub fn parse(url: &str) -> Result<ParsedRemote, String> {
    let url = url.trim();
    if url.is_empty() {
        return Err("the remote URL is empty".into());
    }
    if url.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err("the remote URL contains spaces or control characters".into());
    }
    let (transport, host, path) = split(url)?;
    let host = clean_host(host)?;
    let segments = clean_path(path)?;
    Ok(ParsedRemote {
        identity: RemoteIdentity { host, segments },
        transport,
    })
}

/// `url` without credentials. An HTTP(S) URL loses its whole user info,
/// since a token often stands in the user part (`https://<token>@host/p`);
/// another URL keeps its user (`ssh://git@host/p`) but loses any password.
/// Scp-like and local forms carry no credentials and come back unchanged.
pub fn redact_credentials(url: &str) -> String {
    let Some((scheme, rest)) = url.split_once("://") else {
        return url.to_string();
    };
    let authority_end = rest.find('/').unwrap_or(rest.len());
    let (authority, path) = rest.split_at(authority_end);
    let Some((userinfo, host)) = authority.rsplit_once('@') else {
        return url.to_string();
    };
    let http = matches!(scheme.to_ascii_lowercase().as_str(), "http" | "https");
    match userinfo.split_once(':').map_or(userinfo, |(user, _)| user) {
        user if http || user.is_empty() => format!("{scheme}://{host}{path}"),
        user => format!("{scheme}://{user}@{host}{path}"),
    }
}

fn split(url: &str) -> Result<(RemoteTransport, &str, &str), String> {
    if let Some((scheme, rest)) = url.split_once("://") {
        let transport = transport_for_scheme(&scheme.to_ascii_lowercase())?;
        if transport == RemoteTransport::Local {
            // `file:///srv/r` (empty host) or `file://localhost/srv/r`.
            let path = rest.strip_prefix("localhost").unwrap_or(rest);
            return Ok((transport, LOCAL_HOST, path));
        }
        let authority_end = rest.find('/').unwrap_or(rest.len());
        let (authority, path) = rest.split_at(authority_end);
        return Ok((transport, strip_port(strip_user(authority)), path));
    }
    if url.starts_with('/') || url.starts_with("./") || url.starts_with("../") {
        return Ok((RemoteTransport::Local, LOCAL_HOST, url));
    }
    // scp-like `[user@]host:path`: a colon before any slash. Git's
    // `transport::address` form (`ext::cmd`) is not a remote to identify.
    match url.split_once(':') {
        Some((_, path)) if path.starts_with(':') => Err(format!(
            "{url:?} is a git transport address, not a remote URL"
        )),
        Some((authority, path)) if !authority.contains('/') && !authority.is_empty() => {
            Ok((RemoteTransport::Ssh, strip_user(authority), path))
        }
        // An identity already normalized: `host/owner/repo`.
        _ => match url.split_once('/') {
            Some((host, path)) => Ok((RemoteTransport::Ssh, host, path)),
            None => Err(format!("{url:?} is not a git remote URL")),
        },
    }
}

fn transport_for_scheme(scheme: &str) -> Result<RemoteTransport, String> {
    match scheme {
        "ssh" | "git+ssh" | "ssh+git" => Ok(RemoteTransport::Ssh),
        "https" | "http" => Ok(RemoteTransport::Http),
        "git" => Ok(RemoteTransport::Git),
        "file" => Ok(RemoteTransport::Local),
        other => Err(format!("unsupported remote scheme {other:?}")),
    }
}

fn strip_user(authority: &str) -> &str {
    authority
        .rsplit_once('@')
        .map_or(authority, |(_, host)| host)
}

fn strip_port(host: &str) -> &str {
    if host.starts_with('[') {
        // IPv6 literal: `[::1]:22`.
        return host.find(']').map_or(host, |end| &host[..=end]);
    }
    host.split_once(':').map_or(host, |(name, _)| name)
}

fn clean_host(host: &str) -> Result<String, String> {
    let host = host.trim_end_matches('.').to_ascii_lowercase();
    if host.is_empty() {
        return Err("the remote URL has no host".into());
    }
    if host.contains(['/', '\\']) || host == "." || host == ".." {
        return Err(format!("invalid remote host {host:?}"));
    }
    Ok(host)
}

fn clean_path(path: &str) -> Result<Vec<String>, String> {
    let path = path.split(['?', '#']).next().unwrap_or_default();
    let mut segments: Vec<String> = path
        .split('/')
        .filter(|segment| !segment.is_empty())
        .map(str::to_string)
        .collect();
    if let Some(last) = segments.last_mut() {
        if let Some(stripped) = last.strip_suffix(".git") {
            *last = stripped.to_string();
        }
    }
    if segments.first().is_some_and(|first| first.starts_with('~')) {
        segments.remove(0);
    }
    if segments.is_empty() || segments.last().is_some_and(String::is_empty) {
        return Err("the remote URL names no repository".into());
    }
    if let Some(bad) = segments
        .iter()
        .find(|s| *s == "." || *s == ".." || s.contains('\\'))
    {
        return Err(format!("invalid path segment {bad:?} in the remote URL"));
    }
    Ok(segments)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_form_of_a_remote_normalizes_to_its_identity() {
        let cases = [
            // scp-like
            ("git@github.com:owner/repo.git", "github.com/owner/repo"),
            ("git@github.com:owner/repo", "github.com/owner/repo"),
            ("github.com:owner/repo.git", "github.com/owner/repo"),
            ("git@GitHub.COM:Owner/Repo.git", "github.com/Owner/Repo"),
            (
                "git@host.example:/owner/repo.git/",
                "host.example/owner/repo",
            ),
            // ssh://, with user and port
            (
                "ssh://git@github.com/owner/repo.git",
                "github.com/owner/repo",
            ),
            (
                "ssh://git@github.com:22/owner/repo.git",
                "github.com/owner/repo",
            ),
            ("ssh://git@gitlab.example:2222/g/r", "gitlab.example/g/r"),
            (
                "git+ssh://git@github.com/owner/repo",
                "github.com/owner/repo",
            ),
            ("ssh://user@host/~user/repo.git", "host/repo"),
            // https / http, with user, password, port, slash, query
            ("https://github.com/owner/repo", "github.com/owner/repo"),
            ("https://github.com/owner/repo.git", "github.com/owner/repo"),
            ("https://github.com/owner/repo/", "github.com/owner/repo"),
            (
                "https://github.com/owner/repo.git/",
                "github.com/owner/repo",
            ),
            (
                "https://user@github.com/owner/repo.git",
                "github.com/owner/repo",
            ),
            (
                "https://u:tok@github.com/owner/repo",
                "github.com/owner/repo",
            ),
            (
                "https://git.example:8443/team/repo.git",
                "git.example/team/repo",
            ),
            (
                "http://GIT.Example/Team/Repo?x=1#frag",
                "git.example/Team/Repo",
            ),
            // git://
            (
                "git://git.kernel.org/pub/scm/git/git.git",
                "git.kernel.org/pub/scm/git/git",
            ),
            // nested groups
            (
                "git@gitlab.com:group/sub/deeper/repo.git",
                "gitlab.com/group/sub/deeper/repo",
            ),
            (
                "https://gitlab.com/group/sub/repo",
                "gitlab.com/group/sub/repo",
            ),
            // IPv6 host
            ("ssh://git@[::1]:2222/o/r.git", "[::1]/o/r"),
            // no owner
            ("https://host.example/repo.git", "host.example/repo"),
            // local repositories
            ("/srv/git/repo.git", "local/srv/git/repo"),
            ("file:///srv/git/repo.git", "local/srv/git/repo"),
            ("file://localhost/srv/git/repo", "local/srv/git/repo"),
            // already normalized
            ("github.com/owner/repo", "github.com/owner/repo"),
            ("  git@github.com:owner/repo.git  ", "github.com/owner/repo"),
        ];
        for (url, expected) in cases {
            assert_eq!(
                normalize(url).map(|identity| identity.to_string()),
                Ok(expected.to_string()),
                "{url}"
            );
        }
    }

    #[test]
    fn the_forms_of_one_repository_share_an_identity() {
        let forms = [
            "git@github.com:o/r.git",
            "ssh://git@github.com:22/o/r",
            "https://someone@github.com/o/r/",
            "git://github.com/o/r.git",
            "github.com/o/r",
        ];
        let identities: Vec<_> = forms.iter().map(|f| normalize(f).unwrap()).collect();
        assert!(identities.windows(2).all(|pair| pair[0] == pair[1]));
    }

    #[test]
    fn identity_parts() {
        let identity = normalize("git@gitlab.com:group/sub/repo.git").unwrap();
        assert_eq!(identity.host(), "gitlab.com");
        assert_eq!(identity.owner(), "group/sub");
        assert_eq!(identity.repo(), "repo");
        let rootless = normalize("https://host/repo").unwrap();
        assert_eq!(rootless.owner(), "");
    }

    #[test]
    fn transports_follow_the_url_form() {
        let cases = [
            ("git@github.com:o/r", RemoteTransport::Ssh),
            ("ssh://github.com/o/r", RemoteTransport::Ssh),
            ("https://github.com/o/r", RemoteTransport::Http),
            ("http://github.com/o/r", RemoteTransport::Http),
            ("git://github.com/o/r", RemoteTransport::Git),
            ("/srv/r.git", RemoteTransport::Local),
            ("file:///srv/r.git", RemoteTransport::Local),
        ];
        for (url, transport) in cases {
            assert_eq!(parse(url).unwrap().transport, transport, "{url}");
        }
    }

    #[test]
    fn malformed_remotes_are_refused() {
        for url in [
            "",
            "   ",
            "repo",
            "https://",
            "https://github.com",
            "https://github.com/",
            "git@github.com:",
            "git@github.com:.git",
            "ftp://host/o/r",
            "https://host/o/../r",
            "https://host/o r",
            "git@host:o/r\tx",
            "ext::cmd%Sarg",
            "fd::3/o/r",
        ] {
            assert!(normalize(url).is_err(), "{url:?} should be refused");
        }
    }

    #[test]
    fn credentials_are_redacted() {
        let cases = [
            ("https://u:tok@github.com/o/r", "https://github.com/o/r"),
            ("https://ghp_token@github.com/o/r", "https://github.com/o/r"),
            ("HTTP://u@h/o/r", "HTTP://h/o/r"),
            ("https://github.com/o/r", "https://github.com/o/r"),
            ("git@github.com:o/r.git", "git@github.com:o/r.git"),
            ("ssh://git@h:22/o/r", "ssh://git@h:22/o/r"),
            ("ssh://git:pw@h/o/r", "ssh://git@h/o/r"),
            ("file:///srv/o/r", "file:///srv/o/r"),
        ];
        for (url, expected) in cases {
            assert_eq!(redact_credentials(url), expected, "{url}");
        }
    }
}
