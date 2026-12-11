//! One `git clone --progress` process: progress out, cancellable, stopped
//! when it stays silent too long.
//!
//! Nobody can answer a prompt: stdin is closed, `GIT_TERMINAL_PROMPT=0`
//! (`git_command`), and SSH runs in batch mode unless the user configured
//! their own SSH command. The process leads its own group so a cancel stops
//! `ssh` and the remote helpers with it.

use std::path::Path;
use std::process::Stdio;
use std::time::Duration;

use tokio::io::AsyncReadExt;
use tokio_util::sync::CancellationToken;

use super::progress::{parse_line, CloneProgress, OutputTail};
use crate::shared::git_cli::{git_command, run_git_readonly_bounded};
#[cfg(unix)]
use crate::shared::process_group::{lead_new_process_group, terminate_process_group};

/// Git prints progress at least every second while it works; this long
/// without a byte means the connection is stuck.
const STALL_TIMEOUT: Duration = Duration::from_secs(180);
/// Time git gets after SIGTERM to remove its partial clone.
const TERMINATE_GRACE: Duration = Duration::from_secs(5);
/// Used when the user has no SSH command of their own.
const BATCH_SSH_COMMAND: &str = "ssh -o BatchMode=yes -o ConnectTimeout=30";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CloneRunEnd {
    Succeeded,
    Failed,
    Cancelled,
    Stalled,
}

#[derive(Debug)]
pub struct CloneRun {
    pub end: CloneRunEnd,
    /// The tail of git's output.
    pub output: String,
}

/// `git clone` arguments, shared by the run and the command shown to the
/// user.
pub fn clone_args<'a>(url: &'a str, destination: &'a str) -> [&'a str; 5] {
    ["clone", "--progress", "--", url, destination]
}

/// The command to paste in a terminal, every argument shell-quoted.
pub fn display_command(url: &str, destination: &str) -> String {
    let quoted: Vec<String> = clone_args(url, destination)
        .iter()
        .map(|arg| shell_quote(arg))
        .collect();
    format!("git {}", quoted.join(" "))
}

/// Plain arguments stay bare so the command reads like one typed by hand.
fn shell_quote(arg: &str) -> String {
    let plain = arg
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || "-_./:@%+=,~".contains(c));
    if plain && !arg.is_empty() {
        arg.to_string()
    } else {
        cli_discovery::shell_quote(std::ffi::OsStr::new(arg))
    }
}

/// Run the clone of `url` into `destination` (whose parent exists). `Err`
/// when git could not be started, its output could not be read, or it could
/// not be stopped; the caller then cleans up `destination` itself.
pub async fn run_git_clone(
    url: &str,
    destination: &Path,
    cancel: &CancellationToken,
    mut on_progress: impl FnMut(CloneProgress),
) -> std::io::Result<CloneRun> {
    let parent = destination.parent().unwrap_or(destination);
    let ssh_override = batch_ssh_command(parent).await;
    let destination_arg = destination.to_string_lossy();
    let mut command = git_command();
    command
        .args(clone_args(url, &destination_arg))
        .current_dir(parent)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    if let Some(ssh) = ssh_override {
        command.env("GIT_SSH_COMMAND", ssh);
    }
    #[cfg(unix)]
    lead_new_process_group(&mut command);
    let mut child = command.spawn()?;
    let mut stderr = child
        .stderr
        .take()
        .ok_or_else(|| std::io::Error::other("cannot capture git's output"))?;
    let mut tail = OutputTail::default();
    let mut buffer = [0_u8; 4096];
    let interrupted = loop {
        tokio::select! {
            () = cancel.cancelled() => break Some(CloneRunEnd::Cancelled),
            read = tokio::time::timeout(STALL_TIMEOUT, stderr.read(&mut buffer)) => match read {
                Err(_) => break Some(CloneRunEnd::Stalled),
                Ok(Ok(0)) => break None,
                Ok(Ok(n)) => {
                    let chunk = String::from_utf8_lossy(&buffer[..n]);
                    if let Some(progress) = tail.push(&chunk).iter().rev().find_map(|l| parse_line(l)) {
                        on_progress(progress);
                    }
                }
                // Stop git's whole group before giving up, so nothing keeps
                // writing into the folder the caller is about to remove.
                Ok(Err(error)) => return Err(match stop(&mut child).await {
                    Ok(()) => error,
                    Err(stop_error) => std::io::Error::other(format!(
                        "{error}; git could not be stopped either: {stop_error}"
                    )),
                }),
            },
        }
    };
    let end = match interrupted {
        Some(end) => {
            stop(&mut child).await?;
            end
        }
        None => {
            let status = tokio::select! {
                () = cancel.cancelled() => None,
                status = child.wait() => Some(status?),
            };
            match status {
                Some(status) if status.success() => CloneRunEnd::Succeeded,
                Some(_) => CloneRunEnd::Failed,
                None => {
                    stop(&mut child).await?;
                    CloneRunEnd::Cancelled
                }
            }
        }
    };
    Ok(CloneRun {
        end,
        output: tail.text(),
    })
}

async fn stop(child: &mut tokio::process::Child) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        terminate_process_group(child, TERMINATE_GRACE).await?;
    }
    #[cfg(not(unix))]
    {
        child.kill().await?;
    }
    Ok(())
}

/// The SSH command to force batch mode with, unless the user set their own
/// (`GIT_SSH_COMMAND`, `GIT_SSH` or `core.sshCommand`), which is kept.
async fn batch_ssh_command(cwd: &Path) -> Option<&'static str> {
    if std::env::var_os("GIT_SSH_COMMAND").is_some() || std::env::var_os("GIT_SSH").is_some() {
        return None;
    }
    match run_git_readonly_bounded(
        &["config", "--default", "", "--get", "core.sshCommand"],
        cwd,
    )
    .await
    {
        Ok(configured) if configured.is_empty() => Some(BATCH_SSH_COMMAND),
        Ok(_) => None,
        // An unreadable config: git will read it the same way and say why.
        Err(_) => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_displayed_command_is_shell_safe() {
        assert_eq!(
            display_command("git@github.com:o/r.git", "/data/projects/github.com/o/r"),
            "git clone --progress -- git@github.com:o/r.git /data/projects/github.com/o/r"
        );
        assert_eq!(
            display_command("https://h/o/r", "/Users/me/My Repos/it's"),
            r"git clone --progress -- https://h/o/r '/Users/me/My Repos/it'\''s'"
        );
    }

    #[tokio::test]
    async fn clones_a_local_bare_repository_with_progress() {
        let root = tempfile::tempdir().unwrap();
        let bare = crate::domain::projects::test_git::bare_repository(root.path(), "bare");
        let destination = root.path().join("clone");
        let bare = format!("file://{}", bare.display());
        let mut stages = Vec::new();
        let run = run_git_clone(&bare, &destination, &CancellationToken::new(), |p| {
            stages.push(p.stage)
        })
        .await
        .unwrap();
        assert_eq!(run.end, CloneRunEnd::Succeeded, "{}", run.output);
        assert!(destination.join("README.md").is_file());
        assert!(!stages.is_empty(), "{}", run.output);
    }

    #[tokio::test]
    async fn a_missing_repository_fails_with_git_output() {
        let root = tempfile::tempdir().unwrap();
        let run = run_git_clone(
            "/definitely/not/here.git",
            &root.path().join("clone"),
            &CancellationToken::new(),
            |_| {},
        )
        .await
        .unwrap();
        assert_eq!(run.end, CloneRunEnd::Failed);
        assert!(run.output.contains("does not exist"), "{}", run.output);
    }

    #[tokio::test]
    async fn a_cancelled_clone_stops() {
        let root = tempfile::tempdir().unwrap();
        let cancel = CancellationToken::new();
        cancel.cancel();
        let run = run_git_clone(
            "https://192.0.2.1/o/r.git",
            &root.path().join("clone"),
            &cancel,
            |_| {},
        )
        .await
        .unwrap();
        assert_eq!(run.end, CloneRunEnd::Cancelled);
    }
}
