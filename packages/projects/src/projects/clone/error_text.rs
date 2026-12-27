//! The English message and hint of each clone error. Clients show their own
//! translation by `code` and `detail` and fall back to these.

use super::error::{CloneErrorCode as Code, CloneErrorDetail as Detail};

pub(super) fn describe(code: Code, detail: Option<Detail>, host: &str) -> (String, String) {
    let (message, hint) = match (code, detail) {
        (Code::GitMissing, _) => (
            "Git is not installed on this machine, or is incomplete.".to_string(),
            "Install Git (on macOS: xcode-select --install; on Linux: your distribution's git package), then retry.".to_string(),
        ),
        (Code::AuthFailed, Some(Detail::SshHostKey)) => (
            format!("This machine does not trust the SSH key of {host}."),
            format!("Run `ssh -T {}` once in a terminal on this machine, check the fingerprint and accept it, then retry.", ssh_target(host)),
        ),
        (Code::AuthFailed, Some(Detail::SshKey)) => (
            format!("{host} refused this machine's SSH keys."),
            format!("Load your key into the SSH agent (ssh-add) or add this machine's public key to your {host} account, then retry. Or use the HTTPS URL."),
        ),
        (Code::AuthFailed, Some(Detail::HttpsCredentials)) => (
            format!("{host} asked for credentials Git does not have."),
            "Set up a Git credential helper (or sign in with your forge's CLI, such as gh auth login) or use a personal access token, then retry. Or use the SSH URL.".to_string(),
        ),
        (Code::AuthFailed, _) => (
            format!("{host} refused the authentication."),
            "Check that this machine's account can reach the repository, then retry.".to_string(),
        ),
        (Code::HostUnreachable, Some(Detail::Dns)) => (
            format!("The host name {host} could not be resolved."),
            "Check the URL for typos, and this machine's network, DNS or VPN.".to_string(),
        ),
        (Code::HostUnreachable, Some(Detail::Timeout)) => (
            format!("The connection to {host} timed out."),
            "Check this machine's network, VPN or proxy, then retry.".to_string(),
        ),
        (Code::HostUnreachable, _) => (
            format!("{host} could not be reached."),
            "Check this machine's network, VPN, proxy or firewall, then retry.".to_string(),
        ),
        (Code::RepositoryNotFoundOrNoAccess, _) => (
            format!("The repository does not exist on {host}, or this machine has no access to it."),
            "Check the URL. For a private repository, make sure the account Git uses on this machine has access.".to_string(),
        ),
        (Code::DestinationConflict, Some(Detail::OtherRepository)) => (
            "The clone folder already holds another repository.".to_string(),
            "Move or delete that folder, then retry.".to_string(),
        ),
        (Code::DestinationConflict, Some(Detail::UnsafePath)) => (
            "A symbolic link or another repository stands on the way to the clone folder.".to_string(),
            "Cadencr never clones through a link. Replace the link with a plain folder or move that repository, then retry.".to_string(),
        ),
        (Code::DestinationConflict, _) => (
            "The clone folder already exists and is not empty.".to_string(),
            "Move or delete that folder, then retry.".to_string(),
        ),
        (Code::DiskFull, _) => (
            "This machine ran out of disk space during the clone.".to_string(),
            "Free some disk space, then retry.".to_string(),
        ),
        (Code::Cancelled, _) => (
            "The clone was cancelled.".to_string(),
            "Nothing was kept; retry whenever you want.".to_string(),
        ),
        (Code::Unknown, _) => (
            "The repository could not be cloned.".to_string(),
            "The details below say why. Retry, or run the command in a terminal to see more.".to_string(),
        ),
    };
    (message, hint)
}

/// What follows `ssh -T` to reach `host` (`host`, `host:port`, `[v6]:port`).
fn ssh_target(host: &str) -> String {
    let (name, port) = match host.rsplit_once(':') {
        Some((name, port))
            if !port.is_empty()
                && port.chars().all(|c| c.is_ascii_digit())
                && (!name.contains(':') || name.ends_with(']')) =>
        {
            (name, Some(port))
        }
        _ => (host, None),
    };
    let name = name.trim_start_matches('[').trim_end_matches(']');
    match port {
        Some(port) => format!("-p {port} git@{name}"),
        None => format!("git@{name}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn auth_hints_follow_the_transport() {
        let (_, ssh) = describe(Code::AuthFailed, Some(Detail::SshKey), "github.com");
        assert!(ssh.contains("ssh-add"));
        let (_, host_key) = describe(Code::AuthFailed, Some(Detail::SshHostKey), "github.com");
        assert!(host_key.contains("ssh -T git@github.com`"));
        let (_, ported) = describe(Code::AuthFailed, Some(Detail::SshHostKey), "git.corp:2222");
        assert!(ported.contains("ssh -T -p 2222 git@git.corp`"), "{ported}");
        assert_eq!(ssh_target("[::1]:2222"), "-p 2222 git@::1");
        let (_, https) = describe(
            Code::AuthFailed,
            Some(Detail::HttpsCredentials),
            "github.com",
        );
        assert!(https.contains("credential helper"));
    }
}
