//! One `git clone --progress` process: progress out, cancellable, stopped
//! when it stays silent too long.
//!
//! Nobody can answer a prompt: stdin is closed, `GIT_TERMINAL_PROMPT=0`
//! (`git_command`), and SSH runs in batch mode unless the user configured
//! their own SSH command. Git gets the public URL only: credentials taken out
//! of it reach git through a one-shot credential helper reading them from its
//! environment, so `remote.origin.url` never records them and the user's own
//! helpers never store them. `GIT_ALLOW_PROTOCOL` pins the transports git may
//! use, whatever `url.*.insteadOf` rewrites the URL to. The process leads its
//! own group, guarded until it and every descendant are gone, so a cancel, a
//! stall or a dropped task stops `ssh` and the remote helpers with it.

use std::path::Path;
use std::process::Stdio;
use std::time::Duration;

use tokio::io::AsyncReadExt;
use tokio_util::sync::CancellationToken;

use super::progress::{parse_line, CloneProgress, OutputTail};
use crate::domain::projects::remote_url::RemoteAuth;
use crate::shared::git_cli::{git_command, run_git_readonly_bounded};
use crate::shared::process_group::KillGroupOnDrop;
#[cfg(unix)]
use crate::shared::process_group::{
    kill_group_after_leader_exit_and_drain, lead_new_process_group, terminate_process_group,
};

/// Git prints progress at least every second while it works; this long
/// without a byte (or, once its output closed, without exiting) means it is
/// stuck.
const STALL_TIMEOUT: Duration = Duration::from_secs(180);
/// Time git gets after SIGTERM to remove its partial clone.
const TERMINATE_GRACE: Duration = Duration::from_secs(5);
/// Used when the user has no SSH command of their own.
const BATCH_SSH_COMMAND: &str = "ssh -o BatchMode=yes -o ConnectTimeout=30";
/// Answers git's `get` with the credentials of the environment, only for
/// the protocol and host they were given for (not one an `insteadOf` rule or
/// a redirect leads to), and ignores `store` and `erase`.
const CREDENTIAL_HELPER: &str = "!f() { test \"$1\" = get || exit 0; matched=0; \
    while IFS= read -r line; do case \"$line\" in \
    \"protocol=$CADENCR_CLONE_PROTOCOL\"|\"host=$CADENCR_CLONE_HOST\") matched=$((matched + 1));; esac; done; \
    test \"$matched\" = 2 || exit 0; \
    printf 'username=%s\\n' \"$CADENCR_CLONE_USERNAME\"; \
    if [ -n \"$CADENCR_CLONE_PASSWORD\" ]; then printf 'password=%s\\n' \"$CADENCR_CLONE_PASSWORD\"; fi; }; f";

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
    /// The tail of git's output, unfiltered: redact it before it leaves.
    pub output: String,
}

/// What to clone, and how git may reach it.
pub struct CloneSpec<'a> {
    /// The public URL (`remote_url::public_url`).
    pub url: &'a str,
    pub auth: Option<&'a RemoteAuth>,
    /// An empty folder whose parent exists.
    pub destination: &'a Path,
    /// `GIT_ALLOW_PROTOCOL`: the transports git may use (`https:ssh:git`).
    pub protocols: &'a str,
    /// `GIT_SSH_COMMAND`, when Cadencr sets one.
    pub ssh_command: Option<String>,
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

fn command_for(spec: &CloneSpec<'_>) -> tokio::process::Command {
    let parent = spec.destination.parent().unwrap_or(spec.destination);
    let destination_arg = spec.destination.to_string_lossy();
    let mut command = git_command();
    if let Some(auth) = spec.auth {
        use_credentials(&mut command, auth, spec.url);
    }
    command
        .args(clone_args(spec.url, &destination_arg))
        .current_dir(parent)
        .env("GIT_ALLOW_PROTOCOL", spec.protocols)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    if let Some(ssh) = &spec.ssh_command {
        command.env("GIT_SSH_COMMAND", ssh);
    }
    #[cfg(unix)]
    lead_new_process_group(&mut command);
    command
}

/// Make `auth` git's only credentials (an empty `credential.helper` first
/// drops the helpers configured so far, so none of them stores the secret).
/// `protocol` and `host` (with its port) as git's credential protocol names
/// those of `url`.
fn credential_target(url: &str) -> (String, String) {
    let (scheme, rest) = url.split_once("://").unwrap_or(("", url));
    let authority = rest.split('/').next().unwrap_or_default();
    let host = authority
        .rsplit_once('@')
        .map_or(authority, |(_, host)| host);
    (scheme.to_ascii_lowercase(), host.to_string())
}

fn use_credentials(command: &mut tokio::process::Command, auth: &RemoteAuth, url: &str) {
    let (protocol, host) = credential_target(url);
    command
        .env("CADENCR_CLONE_PROTOCOL", protocol)
        .env("CADENCR_CLONE_HOST", host)
        .args(["-c", "credential.helper=", "-c"])
        .arg(format!("credential.helper={CREDENTIAL_HELPER}"))
        .env("CADENCR_CLONE_USERNAME", &auth.username)
        .env(
            "CADENCR_CLONE_PASSWORD",
            auth.password.as_deref().unwrap_or_default(),
        );
}

/// Run the clone. `Err` when git could not be started, its output could not
/// be read, or it could not be stopped; the caller then cleans up the
/// destination itself.
pub async fn run_git_clone(
    spec: &CloneSpec<'_>,
    cancel: &CancellationToken,
    mut on_progress: impl FnMut(CloneProgress),
) -> std::io::Result<CloneRun> {
    let mut child = command_for(spec).spawn()?;
    let pid = child.id();
    // Until git and all it started are gone: a task dropped mid-clone (the
    // service shutting down, a panic) kills the whole group.
    let mut group = KillGroupOnDrop::new(pid);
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
                Ok(Err(error)) => return Err(match stop(&mut child, &mut group).await {
                    Ok(()) => error,
                    Err(stop_error) => std::io::Error::other(format!(
                        "{error}; git could not be stopped either: {stop_error}"
                    )),
                }),
            },
        }
    };
    let end = match interrupted {
        Some(end) => end,
        // Git closed its output: it still gets a bounded time to exit.
        None => tokio::select! {
            () = cancel.cancelled() => CloneRunEnd::Cancelled,
            status = tokio::time::timeout(STALL_TIMEOUT, child.wait()) => match status {
                Err(_) => CloneRunEnd::Stalled,
                Ok(status) => {
                    let status = status?;
                    reap_descendants(pid, &mut group).await?;
                    return Ok(CloneRun {
                        end: if status.success() { CloneRunEnd::Succeeded } else { CloneRunEnd::Failed },
                        output: tail.text(),
                    });
                }
            },
        },
    };
    stop(&mut child, &mut group).await?;
    Ok(CloneRun {
        end,
        output: tail.text(),
    })
}

/// After git exited: stop whatever it left in its group (a helper that
/// outlived it), then release the guard.
async fn reap_descendants(pid: Option<u32>, group: &mut KillGroupOnDrop) -> std::io::Result<()> {
    #[cfg(unix)]
    if let Some(pid) = pid {
        kill_group_after_leader_exit_and_drain(pid, TERMINATE_GRACE).await?;
    }
    #[cfg(not(unix))]
    drop(pid);
    group.disarm();
    Ok(())
}

/// Stop git and its whole group; the guard is released once they are gone.
async fn stop(
    child: &mut tokio::process::Child,
    group: &mut KillGroupOnDrop,
) -> std::io::Result<()> {
    #[cfg(unix)]
    terminate_process_group(child, TERMINATE_GRACE).await?;
    #[cfg(not(unix))]
    child.kill().await?;
    group.disarm();
    Ok(())
}

/// The SSH command to force batch mode with, unless the user set their own
/// (`GIT_SSH_COMMAND`, `GIT_SSH` or `core.sshCommand`), which is kept.
pub(super) async fn batch_ssh_command(cwd: &Path) -> Option<String> {
    if std::env::var_os("GIT_SSH_COMMAND").is_some() || std::env::var_os("GIT_SSH").is_some() {
        return None;
    }
    match run_git_readonly_bounded(
        &["config", "--default", "", "--get", "core.sshCommand"],
        cwd,
    )
    .await
    {
        Ok(configured) if configured.is_empty() => Some(BATCH_SSH_COMMAND.to_string()),
        Ok(_) => None,
        // An unreadable config: git will read it the same way and say why.
        Err(_) => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(unix)]
    use crate::shared::test_processes::{wait_for_published_pid, wait_until_gone, KillOnDrop};

    fn spec<'a>(url: &'a str, destination: &'a Path, protocols: &'a str) -> CloneSpec<'a> {
        CloneSpec {
            url,
            auth: None,
            destination,
            protocols,
            ssh_command: None,
        }
    }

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
        let run = run_git_clone(
            &spec(&bare, &destination, "file"),
            &CancellationToken::new(),
            |p| stages.push(p.stage),
        )
        .await
        .unwrap();
        assert_eq!(run.end, CloneRunEnd::Succeeded, "{}", run.output);
        assert!(destination.join("README.md").is_file());
        assert!(!stages.is_empty(), "{}", run.output);
    }

    #[tokio::test]
    async fn a_transport_outside_the_allowed_ones_is_refused() {
        let root = tempfile::tempdir().unwrap();
        let bare = crate::domain::projects::test_git::bare_repository(root.path(), "bare");
        let bare = format!("file://{}", bare.display());
        let destination = root.path().join("clone");
        let run = run_git_clone(
            &spec(&bare, &destination, "https:ssh:git"),
            &CancellationToken::new(),
            |_| {},
        )
        .await
        .unwrap();
        assert_eq!(run.end, CloneRunEnd::Failed);
        assert!(run.output.contains("not allowed"), "{}", run.output);
        assert!(!destination.join("README.md").exists());
    }

    #[tokio::test]
    async fn a_missing_repository_fails_with_git_output() {
        let root = tempfile::tempdir().unwrap();
        let run = run_git_clone(
            &spec(
                "/definitely/not/here.git",
                &root.path().join("clone"),
                "file",
            ),
            &CancellationToken::new(),
            |_| {},
        )
        .await
        .unwrap();
        assert_eq!(run.end, CloneRunEnd::Failed);
        assert!(run.output.contains("does not exist"), "{}", run.output);
    }

    async fn credential_fill(auth: &RemoteAuth, url: &str, request: &str) -> String {
        let mut command = git_command();
        use_credentials(&mut command, auth, url);
        let mut child = command
            .args(["credential", "fill"])
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GIT_ASKPASS", "")
            .env("SSH_ASKPASS", "")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        use tokio::io::AsyncWriteExt;
        let mut stdin = child.stdin.take().unwrap();
        stdin.write_all(request.as_bytes()).await.unwrap();
        drop(stdin);
        let output = child.wait_with_output().await.unwrap();
        String::from_utf8(output.stdout).unwrap()
    }

    #[tokio::test]
    async fn the_credential_helper_answers_only_for_its_own_host() {
        let auth = RemoteAuth {
            username: "me@corp".into(),
            password: Some("p'a\"ss".into()),
        };
        let url = "https://git.corp:8443/o/r.git";
        let text = credential_fill(&auth, url, "protocol=https\nhost=git.corp:8443\n\n").await;
        assert!(text.contains("username=me@corp\n"), "{text}");
        assert!(text.contains("password=p'a\"ss\n"), "{text}");
        for elsewhere in [
            "protocol=https\nhost=evil.example\n\n",
            "protocol=https\nhost=git.corp\n\n",
            "protocol=http\nhost=git.corp:8443\n\n",
        ] {
            let text = credential_fill(&auth, url, elsewhere).await;
            assert!(!text.contains("p'a"), "answered {elsewhere:?}: {text}");
        }
    }

    /// An HTTP server that refuses every request with a Basic challenge and
    /// records each request's head.
    fn refusing_server() -> (u16, std::sync::Arc<std::sync::Mutex<Vec<String>>>) {
        use std::io::{BufRead, BufReader, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let heads = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        let seen = heads.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { return };
                let mut head = String::new();
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                while reader.read_line(&mut head).is_ok_and(|n| n > 2) {}
                seen.lock().unwrap().push(head);
                let reply = "HTTP/1.1 401 Unauthorized\r\nWWW-Authenticate: Basic realm=\"x\"\r\n\
                    Content-Length: 0\r\nConnection: close\r\n\r\n";
                if stream.write_all(reply.as_bytes()).is_err() {
                    return;
                }
            }
        });
        (port, heads)
    }

    #[tokio::test]
    async fn credentials_reach_the_server_through_the_helper_never_the_url() {
        use base64::Engine;
        let (port, heads) = refusing_server();
        let root = tempfile::tempdir().unwrap();
        let destination = root.path().join("clone");
        let url = format!("http://127.0.0.1:{port}/o/r.git");
        let auth = RemoteAuth {
            username: "me".into(),
            password: Some("s3cret-pass".into()),
        };
        let mut clone_spec = spec(&url, &destination, "http");
        clone_spec.auth = Some(&auth);
        let run = run_git_clone(&clone_spec, &CancellationToken::new(), |_| {})
            .await
            .unwrap();
        assert_eq!(run.end, CloneRunEnd::Failed);
        assert!(!run.output.contains("s3cret-pass"), "{}", run.output);
        let basic = base64::engine::general_purpose::STANDARD.encode("me:s3cret-pass");
        let heads = heads.lock().unwrap().join("\n---\n");
        assert!(
            heads.contains(&format!("Authorization: Basic {basic}")),
            "{heads}"
        );
        assert!(
            !heads.contains("s3cret-pass"),
            "never in a request line: {heads}"
        );
        // Git gets them through its environment only, never an argument
        // (and so never `remote.origin.url`).
        let command = command_for(&clone_spec);
        let command = command.as_std();
        assert!(command
            .get_args()
            .all(|arg| !arg.to_string_lossy().contains("s3cret")));
        for (key, value) in command.get_envs() {
            let value = value.map(|value| value.to_string_lossy().into_owned());
            if value
                .as_deref()
                .is_some_and(|value| value.contains("s3cret"))
            {
                assert_eq!(key, "CADENCR_CLONE_PASSWORD");
            }
        }
    }

    /// A fake `ssh` that starts a descendant, records its pid, then hangs.
    #[cfg(unix)]
    fn hanging_ssh(dir: &Path) -> (String, std::path::PathBuf) {
        use std::os::unix::fs::PermissionsExt;
        let pid_file = dir.join("descendant.pid");
        let script = dir.join("fake-ssh.sh");
        std::fs::write(
            &script,
            format!(
                "#!/bin/sh\nsleep 300 &\necho $! > '{}'\nwait\n",
                pid_file.display()
            ),
        )
        .unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        (script.display().to_string(), pid_file)
    }

    #[cfg(unix)]
    async fn descendant_pid(pid_file: &Path) -> libc::pid_t {
        wait_for_published_pid(pid_file, Duration::from_secs(5))
            .await
            .expect("the fake ssh never started its descendant")
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn cancelling_a_running_clone_stops_git_and_its_descendants() {
        let root = tempfile::tempdir().unwrap();
        let (ssh, pid_file) = hanging_ssh(root.path());
        let _cleanup = KillOnDrop::default().group_of_pid_in(&pid_file);
        let destination = root.path().join("clone");
        let cancel = CancellationToken::new();
        let mut clone_spec = spec("ssh://fake.invalid/o/r.git", &destination, "ssh");
        clone_spec.ssh_command = Some(ssh);
        let run = run_git_clone(&clone_spec, &cancel, |_| {});
        let canceller = async {
            let pid = descendant_pid(&pid_file).await;
            cancel.cancel();
            pid
        };
        let (run, pid) = tokio::join!(run, canceller);
        assert_eq!(run.unwrap().end, CloneRunEnd::Cancelled);
        assert!(
            wait_until_gone(pid, Duration::from_secs(5)).await,
            "the ssh descendant {pid} outlived the cancel"
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_dropped_clone_task_kills_git_and_its_descendants() {
        let root = tempfile::tempdir().unwrap();
        let (ssh, pid_file) = hanging_ssh(root.path());
        let _cleanup = KillOnDrop::default().group_of_pid_in(&pid_file);
        let destination = root.path().join("clone");
        let task = tokio::spawn(async move {
            let mut clone_spec = spec("ssh://fake.invalid/o/r.git", &destination, "ssh");
            clone_spec.ssh_command = Some(ssh);
            run_git_clone(&clone_spec, &CancellationToken::new(), |_| {}).await
        });
        let pid = descendant_pid(&pid_file).await;
        task.abort();
        assert!(task.await.unwrap_err().is_cancelled());
        assert!(
            wait_until_gone(pid, Duration::from_secs(5)).await,
            "the ssh descendant {pid} outlived the task"
        );
    }
}
