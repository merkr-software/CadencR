//! The machine's own human name, the default name of its node.
//!
//! macOS: the Computer Name of System Settings › Sharing (`scutil`), e.g.
//! "Raphaël's MacBook Pro". Linux: the pretty hostname systemd keeps in
//! `/etc/machine-info`. Either falls back to the hostname, without the
//! `.local` mDNS suffix macOS adds.

use std::path::Path;
use std::time::Duration;

/// `scutil` answers in milliseconds; past this the hostname is used.
const COMPUTER_NAME_TIMEOUT: Duration = Duration::from_secs(3);
/// When even the hostname is unreadable.
pub const FALLBACK_NAME: &str = "CadencR machine";
const LINUX_MACHINE_INFO: &str = "/etc/machine-info";

pub async fn detect() -> String {
    let preferred = if cfg!(target_os = "macos") {
        macos_computer_name().await
    } else {
        linux_pretty_hostname(Path::new(LINUX_MACHINE_INFO)).await
    };
    choose(preferred, system_hostname())
}

/// The first usable name: the platform's human name, else the hostname.
pub fn choose(preferred: Option<String>, hostname: Option<String>) -> String {
    let preferred = preferred.and_then(|name| clean(&name));
    let hostname = hostname.and_then(|name| clean(trim_local_suffix(&name)));
    preferred
        .or(hostname)
        .unwrap_or_else(|| FALLBACK_NAME.to_string())
}

async fn macos_computer_name() -> Option<String> {
    let mut command = tokio::process::Command::new("/usr/sbin/scutil");
    command
        .args(["--get", "ComputerName"])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true);
    match crate::shared::bounded_command::capture_bounded(command, COMPUTER_NAME_TIMEOUT).await {
        Ok(output) if output.status.success() => {
            Some(String::from_utf8_lossy(&output.stdout).into_owned())
        }
        Ok(output) => {
            tracing::info!(status = %output.status, "no macOS computer name; using the hostname");
            None
        }
        Err(error) => {
            tracing::warn!(%error, "cannot read the macOS computer name; using the hostname");
            None
        }
    }
}

async fn linux_pretty_hostname(machine_info: &Path) -> Option<String> {
    match tokio::fs::read_to_string(machine_info).await {
        Ok(contents) => pretty_hostname(&contents),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
        Err(error) => {
            tracing::warn!(path = %machine_info.display(), %error, "cannot read the pretty hostname; using the hostname");
            None
        }
    }
}

/// `PRETTY_HOSTNAME=` from `machine-info(5)`: shell-style `KEY=VALUE` lines,
/// the value optionally quoted.
pub fn pretty_hostname(machine_info: &str) -> Option<String> {
    machine_info.lines().find_map(|line| {
        let value = line.trim().strip_prefix("PRETTY_HOSTNAME=")?;
        Some(unquote(value.trim()))
    })
}

fn unquote(value: &str) -> String {
    let Some(quote) = value.chars().next().filter(|c| *c == '"' || *c == '\'') else {
        return value.to_string();
    };
    let inner = value
        .strip_prefix(quote)
        .and_then(|rest| rest.strip_suffix(quote))
        .unwrap_or(&value[1..]);
    if quote == '\'' {
        return inner.to_string();
    }
    let mut unescaped = String::with_capacity(inner.len());
    let mut chars = inner.chars();
    while let Some(ch) = chars.next() {
        if ch == '\\' {
            if let Some(next) = chars.next() {
                unescaped.push(next);
            }
        } else {
            unescaped.push(ch);
        }
    }
    unescaped
}

fn trim_local_suffix(hostname: &str) -> &str {
    let trimmed = hostname.trim();
    trimmed.strip_suffix(".local").unwrap_or(trimmed)
}

/// Trimmed, control characters dropped; `None` when nothing is left.
/// Without control characters, trimmed and no longer than a name the user
/// could type (`MAX_NAME_CHARS`).
fn clean(name: &str) -> Option<String> {
    let cleaned: String = name.chars().filter(|ch| !ch.is_control()).collect();
    let cleaned: String = cleaned.trim().chars().take(super::MAX_NAME_CHARS).collect();
    let cleaned = cleaned.trim_end();
    (!cleaned.is_empty()).then(|| cleaned.to_string())
}

fn system_hostname() -> Option<String> {
    #[cfg(unix)]
    {
        let mut buffer = [0_u8; 256];
        // SAFETY: the buffer outlives the call and its length is passed.
        let result =
            unsafe { libc::gethostname(buffer.as_mut_ptr().cast(), buffer.len() as libc::size_t) };
        if result != 0 {
            tracing::warn!(error = %std::io::Error::last_os_error(), "cannot read the hostname");
            return None;
        }
        let end = buffer
            .iter()
            .position(|byte| *byte == 0)
            .unwrap_or(buffer.len());
        Some(String::from_utf8_lossy(&buffer[..end]).into_owned())
    }
    #[cfg(not(unix))]
    {
        std::env::var("COMPUTERNAME").ok()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_human_name_wins_over_the_hostname() {
        assert_eq!(
            choose(
                Some("Raphaël's MacBook Pro\n".into()),
                Some("rmbp.local".into())
            ),
            "Raphaël's MacBook Pro"
        );
    }

    #[test]
    fn the_hostname_drops_its_mdns_suffix() {
        assert_eq!(choose(None, Some("studio.local".into())), "studio");
        assert_eq!(
            choose(Some("  ".into()), Some("build-box".into())),
            "build-box"
        );
    }

    #[test]
    fn a_long_name_is_cut_to_what_a_user_could_type() {
        let long = format!("{} tail", "é".repeat(super::super::MAX_NAME_CHARS));
        let chosen = choose(Some(long), None);
        assert_eq!(chosen.chars().count(), super::super::MAX_NAME_CHARS);
        assert!(chosen.chars().all(|ch| ch == 'é'));
    }

    #[test]
    fn nothing_usable_gives_the_fallback() {
        assert_eq!(choose(None, None), FALLBACK_NAME);
        assert_eq!(
            choose(Some("\u{7}".into()), Some(".local".into())),
            FALLBACK_NAME
        );
    }

    #[test]
    fn machine_info_values_are_unquoted() {
        let info =
            "CHASSIS=laptop\nPRETTY_HOSTNAME=\"Raphaël's \\\"Desk\\\" PC\"\nDEPLOYMENT=dev\n";
        assert_eq!(
            pretty_hostname(info).as_deref(),
            Some("Raphaël's \"Desk\" PC")
        );
        assert_eq!(
            pretty_hostname("PRETTY_HOSTNAME='Lab box'").as_deref(),
            Some("Lab box")
        );
        assert_eq!(
            pretty_hostname("PRETTY_HOSTNAME=plain").as_deref(),
            Some("plain")
        );
        assert_eq!(pretty_hostname("CHASSIS=server\n"), None);
    }

    #[tokio::test]
    async fn linux_reads_machine_info_and_tolerates_its_absence() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("machine-info");
        assert_eq!(linux_pretty_hostname(&path).await, None);
        std::fs::write(&path, "PRETTY_HOSTNAME=\"Home server\"\n").unwrap();
        assert_eq!(
            linux_pretty_hostname(&path).await.as_deref(),
            Some("Home server")
        );
    }

    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn macos_reads_the_computer_name() {
        let name = macos_computer_name()
            .await
            .expect("scutil gives a computer name");
        assert!(!name.trim().is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn the_hostname_is_readable() {
        assert!(system_hostname().is_some_and(|name| !name.is_empty()));
    }

    #[tokio::test]
    async fn detection_always_names_the_machine() {
        assert!(!detect().await.trim().is_empty());
    }
}
