//! Run the project's `destroy_worktree` commands inside a worktree just
//! before Cadencr removes it, so users can release what their setup created
//! (containers, databases, caches) while the checkout still exists.

use std::collections::VecDeque;
use std::path::Path;
use std::time::Duration;

use sqlx::SqlitePool;
use tokio_util::sync::CancellationToken;

use super::setup::build_command_script;
use crate::shared::cli_stderr::{mask, secret_values, strip_terminal_escapes};

/// Project setting holding the destroy commands, one per line.
const DESTROY_WORKTREE_SETTING: &str = "destroy_worktree";

/// A cleanup that never ends must not keep the removal waiting forever.
const DESTROY_TIMEOUT: Duration = Duration::from_secs(10 * 60);
/// How long a stopped script may take to report its end; past it the run is
/// dropped, which kills what is left of its process group.
const STOP_GRACE: Duration = Duration::from_secs(5);
/// Output kept for the error the user reads when the script fails: its last
/// lines, each cut short, so a minified log cannot bloat the message.
const OUTPUT_TAIL_LINES: usize = 20;
const OUTPUT_LINE_CHARS: usize = 400;

/// Why the destroy commands did not complete.
#[derive(Debug, PartialEq, Eq)]
pub enum DestroyError {
    /// They failed, timed out or could not start: the message, then the
    /// output's tail.
    Failed(String),
    /// The caller cancelled them (an archive cleanup stopped by an unarchive).
    Cancelled,
}

/// The project's destroy commands, `None` when unset or blank.
pub async fn resolve_destroy_commands(
    read_pool: &SqlitePool,
    project_id: i64,
) -> Result<Option<String>, String> {
    crate::domain::settings_store::project_get(read_pool, project_id, DESTROY_WORKTREE_SETTING)
        .await
        .map(|value| value.filter(|commands| !commands.trim().is_empty()))
        .map_err(|error| format!("Failed to read the worktree destroy commands: {error}"))
}

/// Run `commands` (one per line, stopping at the first failure) in
/// `worktree_path`, until they end, time out, or `cancellation` fires.
pub async fn run_destroy_commands(
    commands: &str,
    worktree_path: &Path,
    cancellation: &CancellationToken,
) -> Result<(), DestroyError> {
    run_with_timeout(commands, worktree_path, cancellation, DESTROY_TIMEOUT).await
}

async fn run_with_timeout(
    commands: &str,
    worktree_path: &Path,
    cancellation: &CancellationToken,
    timeout: Duration,
) -> Result<(), DestroyError> {
    let script = build_command_script(commands);
    // A child: the caller's cancellation stops the script, a timeout here
    // does not cancel the caller.
    let stop = cancellation.child_token();
    let (output_tx, output_rx) = crate::shared::terminal_shell::terminal_output_channel();
    let run = crate::shared::terminal_shell::run_terminal_shell_script_cancellable(
        &script,
        worktree_path,
        output_tx,
        stop.clone(),
    );
    let bounded = async {
        tokio::pin!(run);
        let finished = tokio::select! {
            result = &mut run => Some(result),
            () = tokio::time::sleep(timeout) => None,
            () = stop.cancelled() => None,
        };
        if finished.is_some() {
            return finished;
        }
        // Cancelling kills the script's whole process group; a child that
        // escaped it and holds the terminal must not hold the removal.
        stop.cancel();
        tokio::time::timeout(STOP_GRACE, &mut run).await.ok()
    };
    let (result, tail) = tokio::join!(bounded, collect_tail(output_rx, secret_values([])));
    if cancellation.is_cancelled() {
        return Err(DestroyError::Cancelled);
    }
    // No cwd in the message: it is the worktree being removed, and its long
    // path would push the failing command's output out of sight.
    let message = match result {
        Some(Ok(exit)) if exit.success() => return Ok(()),
        Some(Ok(exit)) => format!("Destroy script exited with status {}", exit.exit_code),
        _ if stop.is_cancelled() => {
            format!("Destroy script timed out after {} s", timeout.as_secs())
        }
        Some(Err(error)) => format!("Destroy script could not run: {error}"),
        None => "Destroy script did not stop".to_string(),
    };
    Err(DestroyError::Failed(with_output(message, &tail)))
}

/// The output's last lines, with the service's own credentials masked: the
/// tail is kept in the cleanup journal and shown to agents.
async fn collect_tail(
    mut output_rx: tokio::sync::mpsc::Receiver<String>,
    secrets: Vec<String>,
) -> VecDeque<String> {
    let mut tail = VecDeque::with_capacity(OUTPUT_TAIL_LINES);
    while let Some(line) = output_rx.recv().await {
        let line = strip_terminal_escapes(line.trim_end_matches(['\r', '\n']));
        if line.trim().is_empty() {
            continue;
        }
        if tail.len() == OUTPUT_TAIL_LINES {
            tail.pop_front();
        }
        tail.push_back(shorten(mask(&line, &secrets)));
    }
    tail
}

fn shorten(line: String) -> String {
    match line.char_indices().nth(OUTPUT_LINE_CHARS) {
        Some((cut, _)) => format!("{}…", &line[..cut]),
        None => line,
    }
}

fn with_output(message: String, tail: &VecDeque<String>) -> String {
    if tail.is_empty() {
        return message;
    }
    let output = tail
        .iter()
        .map(String::as_str)
        .collect::<Vec<_>>()
        .join("\n");
    format!("{message}\n{output}")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shared::test_env::EnvVarGuard;

    #[tokio::test]
    async fn the_kept_output_masks_the_services_credentials() {
        let (output_tx, output_rx) = tokio::sync::mpsc::channel(4);
        output_tx
            .send("DATABASE_PASSWORD=hunter2-secret-value".to_string())
            .await
            .expect("send");
        drop(output_tx);

        let tail = collect_tail(output_rx, vec!["hunter2-secret-value".to_string()]).await;

        assert_eq!(tail, ["DATABASE_PASSWORD=•••"]);
    }

    fn failed(result: Result<(), DestroyError>) -> String {
        match result {
            Err(DestroyError::Failed(message)) => message,
            other => panic!("expected a failure, got {other:?}"),
        }
    }

    #[tokio::test]
    async fn commands_run_inside_the_worktree_in_order() {
        let _guard = crate::shared::test_env::async_env_lock().lock().await;
        let _shell = EnvVarGuard::set("SHELL", "/bin/sh");
        let worktree = tempfile::tempdir().expect("tempdir");

        run_destroy_commands(
            "pwd > cwd.out\n\necho second >> cwd.out",
            worktree.path(),
            &CancellationToken::new(),
        )
        .await
        .expect("destroy script");

        let written = std::fs::read_to_string(worktree.path().join("cwd.out")).expect("output");
        let mut lines = written.lines();
        let cwd = std::fs::canonicalize(lines.next().expect("pwd line")).expect("cwd");
        assert_eq!(
            cwd,
            std::fs::canonicalize(worktree.path()).expect("worktree")
        );
        assert_eq!(lines.next(), Some("second"));
    }

    #[tokio::test]
    async fn a_failing_command_stops_the_script_and_reports_its_clean_output() {
        let _guard = crate::shared::test_env::async_env_lock().lock().await;
        let _shell = EnvVarGuard::set("SHELL", "/bin/sh");
        let worktree = tempfile::tempdir().expect("tempdir");

        let error = failed(
            run_destroy_commands(
                "printf '\\033[31mstopping containers\\033[0m\\n'\nexit 3\ntouch never.out",
                worktree.path(),
                &CancellationToken::new(),
            )
            .await,
        );

        assert!(
            error.starts_with("Destroy script exited with status 3"),
            "{error}"
        );
        // The output's tail, colors stripped.
        assert!(error.contains("\nstopping containers\n"), "{error}");
        assert!(!error.contains('\u{1b}'), "{error}");
        assert!(!worktree.path().join("never.out").exists());
    }

    #[tokio::test]
    async fn a_script_past_its_deadline_is_killed() {
        let _guard = crate::shared::test_env::async_env_lock().lock().await;
        let _shell = EnvVarGuard::set("SHELL", "/bin/sh");
        let worktree = tempfile::tempdir().expect("tempdir");

        let error = failed(
            run_with_timeout(
                "sleep 30",
                worktree.path(),
                &CancellationToken::new(),
                Duration::from_millis(200),
            )
            .await,
        );

        assert!(error.starts_with("Destroy script timed out"), "{error}");
    }

    #[tokio::test]
    async fn the_callers_cancellation_stops_the_script() {
        let _guard = crate::shared::test_env::async_env_lock().lock().await;
        let _shell = EnvVarGuard::set("SHELL", "/bin/sh");
        let worktree = tempfile::tempdir().expect("tempdir");
        let cancellation = CancellationToken::new();
        let stopper = cancellation.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(200)).await;
            stopper.cancel();
        });

        let started = std::time::Instant::now();
        let result = run_destroy_commands("sleep 30", worktree.path(), &cancellation).await;

        assert_eq!(result, Err(DestroyError::Cancelled));
        assert!(started.elapsed() < Duration::from_secs(10));
    }

    #[test]
    fn the_error_keeps_only_the_last_lines_each_cut_short() {
        let tail = (0..OUTPUT_TAIL_LINES)
            .map(|index| format!("line {index}"))
            .collect::<VecDeque<_>>();
        let message = with_output("failed".into(), &tail);
        assert!(message.starts_with("failed\nline 0\n"));
        assert_eq!(with_output("failed".into(), &VecDeque::new()), "failed");
        let long = shorten("é".repeat(OUTPUT_LINE_CHARS + 5));
        assert_eq!(long.chars().count(), OUTPUT_LINE_CHARS + 1);
        assert!(long.ends_with('…'));
    }
}
