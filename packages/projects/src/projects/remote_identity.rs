//! A project's identity across machines: its git remote, normalized to
//! `host[:port]/owner/repo`.
//!
//! The same repository is written many ways (`git@github.com:o/r.git`,
//! `ssh://git@github.com:22/o/r`, `https://user@github.com/o/r/`); they all
//! normalize to `github.com/o/r`. Rules: the host is lowercased, the user and
//! password are dropped, the scheme's default port is dropped but any other
//! port is kept (two servers on one host are two forges), a trailing `/` and
//! one `.git` suffix are removed, query and fragment are ignored, nested groups
//! (GitLab subgroups) stay in the path, and the path keeps its case. Local
//! remotes (`/srv/repo.git`, `file:///srv/repo.git`) get the host `local` so a
//! bare repository on disk can be cloned like any other.
//!
//! Over SSH, a server that is not a known forge (`KNOWN_FORGES`) resolves a
//! relative path in the home of the account logged in: `alice@box:repo` and
//! `bob@box:repo` are two repositories, and neither is `box:/repo`. Such a
//! path keeps its home as a first segment, `~account`: `box/~alice/repo`
//! (`~`, each machine's own login, when the URL names none: never sent on).
//! An absolute path drops the account; a `~name` segment stays as written,
//! on every transport. Only on a known forge do all forms name
//! `host/owner/repo`, whatever the account and the leading `/` or `~`.
//!
//! Two identities name one repository when their `lookup_key`s are equal:
//! paths compare ignoring ASCII case only on the forges known to treat them
//! that way (`KNOWN_FORGES`), exactly everywhere else.
//! `destination_key` is the clone folder, which never depends on whether the
//! disk ignores case.

use std::fmt;

use sha2::{Digest, Sha256};

/// Host recorded for repositories reached through the file system.
pub const LOCAL_HOST: &str = "local";

/// Forges whose SSH paths are `owner/repo` whatever the account (always
/// `git`) and whose owner and repository names ignore case:
/// `github.com/Acme/Tool` is `github.com/acme/tool` there. Any other host
/// compares paths exactly, and keeps an SSH path's home.
const KNOWN_FORGES: &[&str] = &[
    "github.com",
    "gitlab.com",
    "bitbucket.org",
    "codeberg.org",
    "gitea.com",
];

/// How git reaches a remote: the auth hints depend on it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RemoteTransport {
    Ssh,
    Http,
    Git,
    Local,
}

/// A normalized remote: lowercase host (with its port when not the scheme's
/// default) plus at least one path segment, the last of which is the
/// repository name.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RemoteIdentity {
    host: String,
    segments: Vec<String>,
}

impl RemoteIdentity {
    /// The host, with its port when it has one (`git.example:8443`).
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

    /// Whether the host ignores the case of owner and repository names.
    pub fn case_insensitive(&self) -> bool {
        is_known_forge(&self.host)
    }

    /// Whether every machine reads it as one repository: not a home path
    /// whose account the URL leaves to each machine's SSH login (`box/~/r`).
    pub fn same_on_every_machine(&self) -> bool {
        self.case_insensitive() || self.segments.first().is_none_or(|s| s != "~")
    }

    /// Equal for two identities of one repository: the identity, lowercased
    /// on a case-insensitive forge.
    pub fn lookup_key(&self) -> String {
        let text = self.to_string();
        if self.case_insensitive() {
            text.to_ascii_lowercase()
        } else {
            text
        }
    }

    /// Whether `other` names the same repository.
    pub fn same_repository(&self, other: &RemoteIdentity) -> bool {
        self.lookup_key() == other.lookup_key()
    }

    /// The clone folder, relative to the clones root (`host/owner/repo`).
    /// Distinct repositories get folders that differ even on a disk that
    /// ignores case (and Unicode normalization): a segment that is not plain
    /// lowercase ASCII keeps its spelling plus `~` and a digest of it.
    pub fn destination_key(&self) -> String {
        let fold = self.case_insensitive();
        std::iter::once(folder_segment(&self.host, false))
            .chain(self.segments.iter().map(|s| folder_segment(s, fold)))
            .collect::<Vec<_>>()
            .join("/")
    }
}

impl fmt::Display for RemoteIdentity {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}/{}", self.host, self.segments.join("/"))
    }
}

fn folder_segment(segment: &str, fold_case: bool) -> String {
    let segment = if fold_case {
        segment.to_ascii_lowercase()
    } else {
        segment.to_string()
    };
    let plain = segment.bytes().all(|b| {
        b.is_ascii_lowercase()
            || b.is_ascii_digit()
            || matches!(b, b'-' | b'_' | b'.' | b':' | b'[' | b']')
    });
    if plain {
        return segment;
    }
    let digest = Sha256::digest(segment.as_bytes());
    let hex: String = digest[..8].iter().map(|b| format!("{b:02x}")).collect();
    format!("{segment}~{hex}")
}

/// A remote URL, parsed: its identity and how git reaches it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedRemote {
    pub identity: RemoteIdentity,
    pub transport: RemoteTransport,
}

/// Normalize `url` (any form git accepts for a remote) into its identity.
pub fn normalize(url: &str) -> Result<RemoteIdentity, String> {
    parse(url).map(|parsed| parsed.identity)
}

/// Parse a remote URL. Errors never repeat the URL: it may hold credentials.
pub fn parse(url: &str) -> Result<ParsedRemote, String> {
    let url = url.trim();
    if url.is_empty() {
        return Err("the remote URL is empty".into());
    }
    if url.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err("the remote URL contains spaces or control characters".into());
    }
    let (transport, host, path, home) = split(url)?;
    let mut segments = clean_path(path)?;
    if is_known_forge(&host) {
        if segments.first().is_some_and(|first| first.starts_with('~')) {
            segments.remove(0);
            check_segments(&segments)?;
        }
    } else if let Some(home) = home {
        root_in_home(&mut segments, home);
        check_segments(&segments)?;
    }
    Ok(ParsedRemote {
        identity: RemoteIdentity { host, segments },
        transport,
    })
}

/// Parse an identity as `Display` writes it (`host[:port]/owner/repo`).
/// Unlike [`parse`], nothing is stripped: `host:8443/o/r` is a port, never
/// the scp-like path `8443/o/r`, and a repository named `r.git` stays so.
pub fn parse_identity(text: &str) -> Result<RemoteIdentity, String> {
    let text = text.trim();
    if text.contains("://") || text.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err("not a normalized remote identity".into());
    }
    let (host, path) = text
        .split_once('/')
        .ok_or("a remote identity needs a host and a repository")?;
    let host = match split_port(host) {
        (name, Some(port)) => format!("{}:{}", clean_host(name)?, clean_port(port)?),
        (name, None) => clean_host(name)?,
    };
    let segments: Vec<String> = path.split('/').map(str::to_string).collect();
    check_segments(&segments)?;
    Ok(RemoteIdentity { host, segments })
}

/// Whether `host` is a forge of `KNOWN_FORGES`.
fn is_known_forge(host: &str) -> bool {
    KNOWN_FORGES.contains(&host)
}

/// Where an SSH path is resolved: the account's home (`~account`, `~` for
/// the default account) unless the path is absolute.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Home<'a> {
    /// An `ssh://` path, or an scp-like one starting with `/`: absolute,
    /// unless it starts with `~`.
    Absolute(Option<&'a str>),
    /// An scp-like `host:path` not starting with `/`: in the home.
    Relative(Option<&'a str>),
}

/// Root an SSH path where the server resolves it: an absolute one stays
/// as is, one in a home gets `~account` first; a leading `~` names the
/// account's home.
fn root_in_home(segments: &mut Vec<String>, home: Home<'_>) {
    let (account, relative) = match home {
        Home::Absolute(account) => (account, false),
        Home::Relative(account) => (account, true),
    };
    let own_home = account.map_or_else(|| "~".to_string(), |account| format!("~{account}"));
    match segments.first().map(String::as_str) {
        Some("~") => segments[0] = own_home,
        Some(first) if first.starts_with('~') => {}
        _ if relative => segments.insert(0, own_home),
        _ => {}
    }
}

type Split<'a> = (RemoteTransport, String, &'a str, Option<Home<'a>>);

fn split(url: &str) -> Result<Split<'_>, String> {
    if let Some((scheme, rest)) = url.split_once("://") {
        let scheme = scheme.to_ascii_lowercase();
        let transport = transport_for_scheme(&scheme)?;
        if transport == RemoteTransport::Local {
            // `file:///srv/r` (empty host) or `file://localhost/srv/r`.
            let path = rest.strip_prefix("localhost").unwrap_or(rest);
            return Ok((transport, LOCAL_HOST.to_string(), path, None));
        }
        let authority_end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
        let (authority, path) = rest.split_at(authority_end);
        let host = host_with_port(strip_user(authority), default_port(&scheme))?;
        let home = (transport == RemoteTransport::Ssh).then(|| Home::Absolute(user(authority)));
        return Ok((transport, host, path, home));
    }
    if url.starts_with('/') || url.starts_with("./") || url.starts_with("../") {
        return Ok((RemoteTransport::Local, LOCAL_HOST.to_string(), url, None));
    }
    // scp-like `[user@]host:path`: a colon before any slash. Git's
    // `transport::address` form (`ext::cmd`) is not a remote to identify.
    match url.split_once(':') {
        Some((_, path)) if path.starts_with(':') => {
            Err("a git transport address is not a remote URL".into())
        }
        Some((authority, path)) if !authority.contains('/') && !authority.is_empty() => {
            let home = if path.starts_with('/') {
                Home::Absolute(user(authority))
            } else {
                Home::Relative(user(authority))
            };
            let host = clean_host(strip_user(authority))?;
            Ok((RemoteTransport::Ssh, host, path, Some(home)))
        }
        // An identity without a port: `host/owner/repo`, its home already
        // written (`host/~alice/repo`).
        _ => match url.split_once('/') {
            Some((host, path)) => Ok((RemoteTransport::Ssh, clean_host(host)?, path, None)),
            None => Err("not a git remote URL".into()),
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

fn default_port(scheme: &str) -> &'static str {
    match scheme {
        "https" => "443",
        "http" => "80",
        "git" => "9418",
        _ => "22",
    }
}

fn strip_user(authority: &str) -> &str {
    authority
        .rsplit_once('@')
        .map_or(authority, |(_, host)| host)
}

/// The account an SSH URL logs in as, without a password; `None` when it
/// names none.
fn user(authority: &str) -> Option<&str> {
    let (user, _) = authority.rsplit_once('@')?;
    let user = user.split_once(':').map_or(user, |(user, _)| user);
    (!user.is_empty()).then_some(user)
}

/// `host` or `[v6]`, then the port after `:` when there is one.
fn split_port(authority: &str) -> (&str, Option<&str>) {
    if authority.starts_with('[') {
        return match authority.find(']') {
            Some(end) => {
                let (host, rest) = authority.split_at(end + 1);
                (host, rest.strip_prefix(':'))
            }
            None => (authority, None),
        };
    }
    match authority.split_once(':') {
        Some((host, port)) => (host, Some(port)),
        None => (authority, None),
    }
}

/// The identity's host: lowercased, with the port unless it is `default`.
fn host_with_port(authority: &str, default: &str) -> Result<String, String> {
    let (name, port) = split_port(authority);
    let host = clean_host(name)?;
    match port.filter(|port| !port.is_empty()) {
        Some(port) if clean_port(port)? != default => Ok(format!("{host}:{}", clean_port(port)?)),
        _ => Ok(host),
    }
}

fn clean_port(port: &str) -> Result<String, String> {
    match port.parse::<u16>() {
        Ok(0) | Err(_) => Err("invalid port in the remote URL".into()),
        Ok(port) => Ok(port.to_string()),
    }
}

fn clean_host(host: &str) -> Result<String, String> {
    let host = host.trim_end_matches('.').to_ascii_lowercase();
    if host.is_empty() {
        return Err("the remote URL has no host".into());
    }
    // A leading `-` would read as an option to ssh; a leading `.` could name
    // a hidden folder of the clones root.
    let bad = host.starts_with(['-', '.'])
        || host.contains(['/', '\\', '@', ':', '?', '#', '%'])
            && !(host.starts_with('[') && host.ends_with(']'));
    if bad {
        return Err("invalid host in the remote URL".into());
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
    check_segments(&segments)?;
    Ok(segments)
}

/// Every segment a plain folder name: never empty, `.`, `..`, `.git` (the
/// clone would land in another repository's internals) or with a backslash.
fn check_segments(segments: &[String]) -> Result<(), String> {
    if segments.is_empty() || segments.last().is_some_and(String::is_empty) {
        return Err("the remote URL names no repository".into());
    }
    let bad = segments.iter().any(|s| {
        s.is_empty()
            || s == "."
            || s == ".."
            || s.eq_ignore_ascii_case(".git")
            || s.contains(['\\', '\0'])
    });
    if bad {
        return Err("invalid path segment in the remote URL".into());
    }
    Ok(())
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
            // ssh://, with user and port: the default one is dropped
            (
                "ssh://git@github.com/owner/repo.git",
                "github.com/owner/repo",
            ),
            (
                "ssh://git@github.com:22/owner/repo.git",
                "github.com/owner/repo",
            ),
            (
                "ssh://git@gitlab.example:2222/g/r",
                "gitlab.example:2222/g/r",
            ),
            (
                "git+ssh://git@github.com/owner/repo",
                "github.com/owner/repo",
            ),
            ("ssh://user@host/~user/repo.git", "host/~user/repo"),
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
            ("https://github.com:443/o/r", "github.com/o/r"),
            ("http://host:80/o/r", "host/o/r"),
            (
                "https://git.example:8443/team/repo.git",
                "git.example:8443/team/repo",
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
            ("git://h:9418/o/r", "h/o/r"),
            // nested groups
            (
                "git@gitlab.com:group/sub/deeper/repo.git",
                "gitlab.com/group/sub/deeper/repo",
            ),
            (
                "https://gitlab.com/group/sub/repo",
                "gitlab.com/group/sub/repo",
            ),
            // IPv6 host, its port kept
            ("ssh://git@[::1]:2222/o/r.git", "[::1]:2222/o/r"),
            ("ssh://git@[::1]/o/r.git", "[::1]/o/r"),
            // no owner
            ("https://host.example/repo.git", "host.example/repo"),
            // local repositories
            ("/srv/git/repo.git", "local/srv/git/repo"),
            ("file:///srv/git/repo.git", "local/srv/git/repo"),
            ("file://localhost/srv/git/repo", "local/srv/git/repo"),
            // already normalized, without a port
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
    fn ports_and_case_tell_repositories_apart_where_the_host_does() {
        let id = |url: &str| normalize(url).unwrap();
        assert!(!id("https://h.example:8443/o/r").same_repository(&id("https://h.example/o/r")));
        assert!(!id("ssh://h.example:2222/o/r").same_repository(&id("ssh://h.example:2223/o/r")));
        assert!(id("git@github.com:Acme/Tool").same_repository(&id("https://github.com/acme/tool")));
        assert!(id("https://GitLab.com/G/R").same_repository(&id("gitlab.com/g/r")));
        assert!(
            !id("https://git.corp/Team/Repo").same_repository(&id("https://git.corp/team/repo"))
        );
        assert!(id("https://git.corp/Team/Repo").same_repository(&id("git.corp/Team/Repo")));
    }

    /// Off the known forges an SSH path is resolved in the account's home:
    /// two accounts, or a home and the root, are two repositories.
    #[test]
    fn ssh_accounts_and_homes_tell_repositories_apart_off_the_known_forges() {
        let id = |url: &str| normalize(url).unwrap().to_string();
        assert_eq!(id("alice@box.lan:repo.git"), "box.lan/~alice/repo");
        assert_eq!(id("box.lan:team/repo"), "box.lan/~/team/repo");
        assert_eq!(id("alice@box.lan:~/repo"), "box.lan/~alice/repo");
        assert_eq!(id("alice@box.lan:~bob/repo"), "box.lan/~bob/repo");
        assert_eq!(id("ssh://alice:pw@box.lan/~/repo"), "box.lan/~alice/repo");
        assert_eq!(id("ssh://alice@box.lan/~/repo"), "box.lan/~alice/repo");
        assert_eq!(id("ssh://alice@box.lan/~bob/repo"), "box.lan/~bob/repo");
        assert_eq!(id("alice@box.lan:/srv/repo.git"), "box.lan/srv/repo");
        assert_eq!(id("ssh://alice@box.lan/srv/repo.git"), "box.lan/srv/repo");
        assert_eq!(id("https://box.lan/~alice/repo"), "box.lan/~alice/repo");
        let same = |a: &str, b: &str| {
            normalize(a)
                .unwrap()
                .same_repository(&normalize(b).unwrap())
        };
        assert!(!same("alice@box.lan:repo", "bob@box.lan:repo"));
        assert!(!same("alice@box.lan:repo", "alice@box.lan:/repo"));
        assert!(!same("alice@box.lan:repo", "box.lan:repo"));
        assert!(!same("ssh://box.lan/~alice/r", "ssh://box.lan/~bob/r"));
        assert!(same(
            "alice@box.lan:repo",
            "ssh://alice@box.lan/~alice/repo"
        ));
        assert!(same("alice@box.lan:repo", "ssh://alice@box.lan/~/repo"));
        assert!(same("alice@box.lan:/srv/r", "bob@box.lan:/srv/r"));
        // A known forge: one repository whatever the account and the leading `/`.
        assert!(same("git@github.com:o/r", "someone@github.com:/o/r"));
        assert!(same("git@gitlab.com:g/r", "ssh://other@gitlab.com/g/r"));
    }

    #[test]
    fn a_home_path_without_an_account_stays_on_its_machine() {
        let everywhere = |url: &str| normalize(url).unwrap().same_on_every_machine();
        assert!(!everywhere("box.lan:repo"));
        assert!(!everywhere("box.lan:~/repo"));
        assert!(!everywhere("ssh://box.lan/~/repo"));
        for url in [
            "alice@box.lan:repo",
            "box.lan:/srv/repo",
            "box.lan:~bob/repo",
            "github.com:o/r",
            "https://box.lan/team/repo",
            "/srv/repo.git",
        ] {
            assert!(everywhere(url), "{url}");
        }
    }

    #[test]
    fn identities_parse_back_as_identities() {
        for url in [
            "alice@box.lan:repo.git",
            "box.lan:repo",
            "ssh://box.lan/~bob/repo",
            "ssh://git@[::1]:2222/o/r.git",
            "ssh://git@[::1]/o/r.git",
            "https://git.example:8443/team/repo",
            "git@github.com:Acme/Tool.git",
            "https://h/o/r.git.git",
            "https://gitlab.com/g/sub/deeper/repo",
            "/srv/git/repo.git",
        ] {
            let identity = normalize(url).unwrap();
            assert_eq!(
                parse_identity(&identity.to_string()),
                Ok(identity.clone()),
                "{url}"
            );
        }
        for text in [
            "",
            "host",
            "https://h/o/r",
            "h//r",
            "h/o/../r",
            "h:0/o/r",
            "h:x/o/r",
        ] {
            assert!(parse_identity(text).is_err(), "{text:?}");
        }
    }

    #[test]
    fn destination_keys_differ_even_on_a_disk_that_ignores_case() {
        let key = |url: &str| normalize(url).unwrap().destination_key();
        assert_eq!(key("git@github.com:Acme/Tool.git"), "github.com/acme/tool");
        assert_eq!(key("https://github.com/acme/tool"), "github.com/acme/tool");
        assert_eq!(key("https://git.corp/team/repo"), "git.corp/team/repo");
        let upper = key("https://git.corp/Team/Repo");
        assert!(upper.starts_with("git.corp/Team~"), "{upper}");
        assert_ne!(upper.to_lowercase(), key("https://git.corp/team/repo"));
        assert_ne!(
            upper.to_lowercase(),
            key("https://git.corp/TEAM/REPO").to_lowercase()
        );
        assert_eq!(key("https://h.example:8443/o/r"), "h.example:8443/o/r");
        assert_eq!(key("ssh://[::1]:2222/o/r"), "[::1]:2222/o/r");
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
    fn malformed_remotes_are_refused_without_echoing_them() {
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
            "ssh://-oProxyCommand=x/o/r",
            "https://.hidden/o/r",
            "https://host/o/.git/r",
            "https://host:99999/o/r",
            "https://tok@host:x/o/r",
            "https://h.example?x=1/o/r",
        ] {
            let error = normalize(url).expect_err(url);
            assert!(
                url.trim().is_empty() || !error.contains(url.trim()),
                "{error}"
            );
        }
    }
}
