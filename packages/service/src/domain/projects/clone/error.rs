//! Why a clone failed, in terms the user can act on.
//!
//! Git's own output is classified (`classify`) from untranslated messages:
//! clones run through `git_cli::git_command`, which forces English Git
//! messages; `ssh` and `curl` messages are never translated. The raw tail
//! stays attached so nothing is lost when a message is not recognized.

use axum::http::StatusCode;
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use crate::domain::projects::remote_identity::RemoteTransport;
use crate::error::AppError;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum CloneErrorCode {
    GitMissing,
    AuthFailed,
    HostUnreachable,
    RepositoryNotFoundOrNoAccess,
    DestinationConflict,
    DiskFull,
    Cancelled,
    Unknown,
}

/// The precise cause within a code, when git told it: the hint depends on it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum CloneErrorDetail {
    /// SSH reached the host, which accepted none of this machine's keys.
    SshKey,
    /// This machine does not trust the host's SSH key (unknown or changed).
    SshHostKey,
    /// The HTTPS URL needs credentials git does not have or were refused.
    HttpsCredentials,
    Dns,
    Network,
    Timeout,
    /// The destination holds another repository.
    OtherRepository,
    /// The destination holds files that are not a repository.
    NotEmpty,
    /// A symbolic link, a file or another repository's folder stands on the
    /// way to the destination: Cadencr never clones through it.
    UnsafePath,
}

/// A clone failure as the API returns it, in a failed job or an error body.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct CloneError {
    pub code: CloneErrorCode,
    pub detail: Option<CloneErrorDetail>,
    /// What happened, in one English sentence.
    pub message: String,
    /// What to do about it, in English; clients translate by `code`/`detail`.
    pub hint: String,
    /// The last lines git printed (empty when git did not run), with anything
    /// credential-like masked (`redact`).
    pub raw_output: String,
    /// The command to run in a terminal to reproduce the clone.
    pub git_command: String,
}

impl CloneErrorCode {
    pub fn http_status(self) -> StatusCode {
        match self {
            Self::GitMissing => StatusCode::SERVICE_UNAVAILABLE,
            // Not 401: that status means "this device's Cadencr token" to
            // the clients.
            Self::AuthFailed => StatusCode::FORBIDDEN,
            Self::HostUnreachable | Self::Unknown => StatusCode::BAD_GATEWAY,
            Self::RepositoryNotFoundOrNoAccess => StatusCode::NOT_FOUND,
            Self::DestinationConflict | Self::Cancelled => StatusCode::CONFLICT,
            Self::DiskFull => StatusCode::INSUFFICIENT_STORAGE,
        }
    }

    /// The stable `{error, code}` envelope code.
    pub fn envelope_code(self) -> &'static str {
        match self {
            Self::GitMissing => "CLONE_GIT_MISSING",
            Self::AuthFailed => "CLONE_AUTH_FAILED",
            Self::HostUnreachable => "CLONE_HOST_UNREACHABLE",
            Self::RepositoryNotFoundOrNoAccess => "CLONE_REPOSITORY_NOT_FOUND_OR_NO_ACCESS",
            Self::DestinationConflict => "CLONE_DESTINATION_CONFLICT",
            Self::DiskFull => "CLONE_DISK_FULL",
            Self::Cancelled => "CLONE_CANCELLED",
            Self::Unknown => "CLONE_FAILED",
        }
    }
}

impl CloneError {
    /// An error with the standard message and hint for `code` and `detail`.
    pub fn new(code: CloneErrorCode, detail: Option<CloneErrorDetail>, host: &str) -> Self {
        let (message, hint) = super::error_text::describe(code, detail, host);
        Self {
            code,
            detail,
            message,
            hint,
            raw_output: String::new(),
            git_command: String::new(),
        }
    }

    /// A failure of Cadencr's own around the clone. `problem` must already
    /// be redacted.
    pub(super) fn service(host: &str, problem: &str, command: String) -> Self {
        Self::new(CloneErrorCode::Unknown, None, host).with_output(problem.to_string(), command)
    }

    pub fn with_output(mut self, raw_output: String, git_command: String) -> Self {
        self.raw_output = raw_output;
        self.git_command = git_command;
        self
    }
}

impl From<CloneError> for AppError {
    fn from(error: CloneError) -> Self {
        let inner = AppError::Coded {
            status: error.code.http_status(),
            code: error.code.envelope_code(),
            message: error.message.clone(),
        };
        match serde_json::to_value(&error) {
            Ok(details) => AppError::WithPublicDetails {
                error: Box::new(inner),
                details,
            },
            Err(serialize) => {
                AppError::internal(format!("clone error unserializable: {serialize}"))
            }
        }
    }
}

const DISK_FULL: &[&str] = &["no space left on device", "disk quota exceeded"];
const DESTINATION_TAKEN: &[&str] = &["already exists and is not an empty directory"];
const GIT_MISSING: &[&str] = &[
    "xcrun: error: invalid active developer path",
    "no developer tools were found",
    "unable to find remote helper for",
];
const DNS: &[&str] = &[
    "could not resolve hostname",
    "could not resolve host",
    "name or service not known",
    "temporary failure in name resolution",
    "nodename nor servname provided",
    "no address associated with hostname",
];
const SSH_HOST_KEY: &[&str] = &[
    "host key verification failed",
    "remote host identification has changed",
];
const SSH_KEY: &[&str] = &[
    "permission denied (publickey",
    "permission denied, please try again",
    "sign_and_send_pubkey",
    "agent refused operation",
    "no supported authentication methods",
    "too many authentication failures",
];
const NOT_FOUND: &[&str] = &[
    "repository not found",
    "does not exist",
    "does not appear to be a git repository",
    "could not be found or you don't have permission",
    "the requested url returned error: 404",
    "the requested url returned error: 403",
    "denied to",
];
const HTTPS_CREDENTIALS: &[&str] = &[
    "could not read username",
    "could not read password",
    "authentication failed for",
    "invalid username or token",
    "invalid username or password",
    "password authentication is not supported",
    "the requested url returned error: 401",
    "http basic: access denied",
];
const TIMEOUT: &[&str] = &["timed out", "operation too slow", "connection timeout"];
const NETWORK: &[&str] = &[
    "connection refused",
    "couldn't connect to server",
    "failed to connect to",
    "network is unreachable",
    "no route to host",
    "connection reset",
    "connection closed by",
    "kex_exchange_identification",
    "early eof",
    "unexpected disconnect",
    "rpc failed",
    "ssl certificate problem",
    "gnutls_handshake() failed",
    "ssl_connect",
];

/// Classify git's output for a clone over `transport`. The order matters: a
/// disk or destination problem explains everything after it, and an
/// authentication line beats the generic "could not read from remote".
pub fn classify(
    output: &str,
    transport: RemoteTransport,
) -> (CloneErrorCode, Option<CloneErrorDetail>) {
    use CloneErrorCode as Code;
    use CloneErrorDetail as Detail;
    let text = output.to_ascii_lowercase();
    let has = |patterns: &[&str]| patterns.iter().any(|p| text.contains(p));
    if has(DISK_FULL) {
        (Code::DiskFull, None)
    } else if has(DESTINATION_TAKEN) {
        (Code::DestinationConflict, Some(Detail::NotEmpty))
    } else if has(GIT_MISSING) {
        (Code::GitMissing, None)
    } else if has(DNS) {
        (Code::HostUnreachable, Some(Detail::Dns))
    } else if has(SSH_HOST_KEY) {
        (Code::AuthFailed, Some(Detail::SshHostKey))
    } else if has(SSH_KEY) {
        (Code::AuthFailed, Some(Detail::SshKey))
    } else if has(NOT_FOUND) {
        (Code::RepositoryNotFoundOrNoAccess, None)
    } else if has(HTTPS_CREDENTIALS) {
        let detail = (transport == RemoteTransport::Http).then_some(Detail::HttpsCredentials);
        (Code::AuthFailed, detail)
    } else if has(TIMEOUT) {
        (Code::HostUnreachable, Some(Detail::Timeout))
    } else if has(NETWORK) {
        (Code::HostUnreachable, Some(Detail::Network))
    } else {
        (Code::Unknown, None)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use CloneErrorCode as Code;
    use CloneErrorDetail as Detail;
    use RemoteTransport::{Http, Local, Ssh};

    const READ_FROM_REMOTE: &str = "fatal: Could not read from remote repository.\n\n\
        Please make sure you have the correct access rights\nand the repository exists.\n";

    /// Real stderr of `git clone` (Apple Git 2.54 on macOS; Debian/Ubuntu
    /// git with OpenSSH and curl/glibc for the Linux variants).
    #[test]
    fn real_git_messages_classify() {
        let ssh_denied = format!("Cloning into 'r'...\ngit@github.com: Permission denied (publickey).\n{READ_FROM_REMOTE}");
        let host_key =
            format!("Cloning into 'r'...\nHost key verification failed.\n{READ_FROM_REMOTE}");
        let ssh_not_found =
            format!("Cloning into 'r'...\nERROR: Repository not found.\n{READ_FROM_REMOTE}");
        let ssh_dns_macos = format!("ssh: Could not resolve hostname nope.invalid: nodename nor servname provided, or not known\n{READ_FROM_REMOTE}");
        let ssh_dns_linux = format!("ssh: Could not resolve hostname nope.invalid: Name or service not known\n{READ_FROM_REMOTE}");
        let ssh_dns_linux_tmp = format!("ssh: Could not resolve hostname github.com: Temporary failure in name resolution\n{READ_FROM_REMOTE}");
        let ssh_timeout_macos = format!(
            "ssh: connect to host 10.255.255.1 port 22: Operation timed out\n{READ_FROM_REMOTE}"
        );
        let ssh_timeout_linux = format!(
            "ssh: connect to host 10.255.255.1 port 22: Connection timed out\n{READ_FROM_REMOTE}"
        );
        let ssh_refused = format!(
            "ssh: connect to host localhost port 22: Connection refused\n{READ_FROM_REMOTE}"
        );
        let ssh_unreachable =
            format!("ssh: connect to host 10.0.0.1 port 22: No route to host\n{READ_FROM_REMOTE}");
        let ssh_kex = format!("kex_exchange_identification: Connection closed by remote host\nConnection closed by 140.82.121.4 port 22\n{READ_FROM_REMOTE}");
        let gitlab_ssh_not_found = format!("remote: \nremote: ========================================================================\nremote: \nremote: The project you were looking for could not be found or you don't have permission to view it.\n{READ_FROM_REMOTE}");
        let cases: Vec<(&str, RemoteTransport, Code, Option<Detail>)> = vec![
            (&ssh_denied, Ssh, Code::AuthFailed, Some(Detail::SshKey)),
            (&host_key, Ssh, Code::AuthFailed, Some(Detail::SshHostKey)),
            (&ssh_not_found, Ssh, Code::RepositoryNotFoundOrNoAccess, None),
            (&gitlab_ssh_not_found, Ssh, Code::RepositoryNotFoundOrNoAccess, None),
            (&ssh_dns_macos, Ssh, Code::HostUnreachable, Some(Detail::Dns)),
            (&ssh_dns_linux, Ssh, Code::HostUnreachable, Some(Detail::Dns)),
            (&ssh_dns_linux_tmp, Ssh, Code::HostUnreachable, Some(Detail::Dns)),
            (&ssh_timeout_macos, Ssh, Code::HostUnreachable, Some(Detail::Timeout)),
            (&ssh_timeout_linux, Ssh, Code::HostUnreachable, Some(Detail::Timeout)),
            (&ssh_refused, Ssh, Code::HostUnreachable, Some(Detail::Network)),
            (&ssh_unreachable, Ssh, Code::HostUnreachable, Some(Detail::Network)),
            (&ssh_kex, Ssh, Code::HostUnreachable, Some(Detail::Network)),
            (
                "Cloning into 'd1'...\nremote: Repository not found.\nfatal: repository 'https://github.com/o/nope.git/' not found\n",
                Http, Code::RepositoryNotFoundOrNoAccess, None,
            ),
            (
                "fatal: could not read Username for 'https://github.com': terminal prompts disabled\n",
                Http, Code::AuthFailed, Some(Detail::HttpsCredentials),
            ),
            (
                "fatal: could not read Username for 'https://gitlab.com': No such device or address\n",
                Http, Code::AuthFailed, Some(Detail::HttpsCredentials),
            ),
            (
                "remote: Invalid username or token. Password authentication is not supported for Git operations.\nfatal: Authentication failed for 'https://github.com/o/r.git/'\n",
                Http, Code::AuthFailed, Some(Detail::HttpsCredentials),
            ),
            (
                "remote: HTTP Basic: Access denied.\nfatal: Authentication failed for 'https://gitlab.com/g/r.git/'\n",
                Http, Code::AuthFailed, Some(Detail::HttpsCredentials),
            ),
            (
                "remote: Permission to o/r.git denied to someone.\nfatal: unable to access 'https://github.com/o/r.git/': The requested URL returned error: 403\n",
                Http, Code::RepositoryNotFoundOrNoAccess, None,
            ),
            (
                "fatal: unable to access 'https://nope.invalid/a/b.git/': Could not resolve host: nope.invalid\n",
                Http, Code::HostUnreachable, Some(Detail::Dns),
            ),
            (
                "fatal: unable to access 'http://127.0.0.1:9/a/b.git/': Failed to connect to 127.0.0.1 port 9 after 0 ms: Couldn't connect to server\n",
                Http, Code::HostUnreachable, Some(Detail::Network),
            ),
            (
                "fatal: unable to access 'https://10.255.255.1/a/b.git/': Failed to connect to 10.255.255.1 port 443 after 75003 ms: Connection timed out\n",
                Http, Code::HostUnreachable, Some(Detail::Timeout),
            ),
            (
                "error: RPC failed; curl 56 Recv failure: Connection reset by peer\nfatal: early EOF\nfatal: fetch-pack: invalid index-pack output\n",
                Http, Code::HostUnreachable, Some(Detail::Network),
            ),
            (
                "fatal: unable to access 'https://git.corp/a/b.git/': SSL certificate problem: unable to get local issuer certificate\n",
                Http, Code::HostUnreachable, Some(Detail::Network),
            ),
            (
                "fatal: repository '/tmp/does-not-exist-xyz/repo.git' does not exist\n",
                Local, Code::RepositoryNotFoundOrNoAccess, None,
            ),
            (
                "fatal: '/srv/not-a-repo' does not appear to be a git repository\nfatal: Could not read from remote repository.\n",
                Local, Code::RepositoryNotFoundOrNoAccess, None,
            ),
            (
                "fatal: destination path 'd8' already exists and is not an empty directory.\n",
                Http, Code::DestinationConflict, Some(Detail::NotEmpty),
            ),
            (
                "Receiving objects:  45% (450/1000)\nerror: unable to write file src/a.rs\nfatal: write error: No space left on device\nwarning: Clone succeeded, but checkout failed.\n",
                Http, Code::DiskFull, None,
            ),
            (
                "fatal: write error: Disk quota exceeded\n",
                Ssh, Code::DiskFull, None,
            ),
            (
                "xcrun: error: invalid active developer path (/Library/Developer/CommandLineTools), missing xcrun at: /Library/Developer/CommandLineTools/usr/bin/xcrun\n",
                Ssh, Code::GitMissing, None,
            ),
            (
                "git: 'remote-https' is not a git command. See 'git --help'.\nfatal: unable to find remote helper for 'https'\n",
                Http, Code::GitMissing, None,
            ),
            (
                "fatal: the remote end hung up unexpectedly\n",
                Http, Code::Unknown, None,
            ),
            ("", Ssh, Code::Unknown, None),
        ];
        for (output, transport, code, detail) in cases {
            assert_eq!(classify(output, transport), (code, detail), "{output}");
        }
    }

    #[test]
    fn credentials_need_https_to_name_a_helper() {
        assert_eq!(
            classify(
                "fatal: Authentication failed for 'git://h/r'\n",
                RemoteTransport::Git
            ),
            (Code::AuthFailed, None)
        );
    }

    #[test]
    fn every_code_has_a_status_and_an_envelope_code() {
        for code in [
            Code::GitMissing,
            Code::AuthFailed,
            Code::HostUnreachable,
            Code::RepositoryNotFoundOrNoAccess,
            Code::DestinationConflict,
            Code::DiskFull,
            Code::Cancelled,
            Code::Unknown,
        ] {
            assert!(code.http_status().is_client_error() || code.http_status().is_server_error());
            assert_ne!(code.http_status(), StatusCode::UNAUTHORIZED);
            assert!(code.envelope_code().starts_with("CLONE_"));
        }
    }

    #[test]
    fn errors_become_coded_responses_with_their_details() {
        let error = CloneError::new(
            Code::DestinationConflict,
            Some(Detail::OtherRepository),
            "github.com",
        )
        .with_output(String::new(), "git clone x y".into());
        let AppError::WithPublicDetails {
            error: inner,
            details,
        } = AppError::from(error)
        else {
            panic!("expected public details");
        };
        assert!(matches!(
            *inner,
            AppError::Coded {
                status: StatusCode::CONFLICT,
                code: "CLONE_DESTINATION_CONFLICT",
                ..
            }
        ));
        assert_eq!(details["code"], "destination_conflict");
        assert_eq!(details["detail"], "other_repository");
        assert_eq!(details["git_command"], "git clone x y");
    }
}
