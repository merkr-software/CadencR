use std::future::Future;
use std::path::Path;

use crate::error::{AppError, Origin};

use super::super::{safe_path_args, safe_ref_args, validate_positionals, GitCall};
use super::child::{capture, Captured};
use super::{prepend_no_optional_locks, GitReadDeadline};

/// Outcome of a bounded read-only Git capture.
#[derive(Debug, PartialEq, Eq)]
pub enum BoundedGitOutput {
    Bytes(Vec<u8>),
    ExceededLimit,
}

/// Run a read-only Git command with `--no-optional-locks`, feeding `stdin_bytes`
/// under [`GitReadDeadline::Scan`].
#[track_caller]
pub fn run_git_background_with_stdin<'a>(
    args: &'a [&'a str],
    cwd: &'a Path,
    stdin_bytes: &'a [u8],
) -> impl Future<Output = Result<String, AppError>> + 'a {
    let origin = Origin::here();
    async move {
        let args = prepend_no_optional_locks(args);
        let call = GitCall::new(origin, &args);
        super::run_checked_background_with_stdin(
            call,
            cwd,
            Some(stdin_bytes),
            GitReadDeadline::Scan,
        )
        .await
    }
}

/// [`run_git_probe_background`](super::run_git_probe_background), feeding
/// `stdin_bytes`: `check-ignore --stdin` answers "none of them" with status 1.
#[track_caller]
pub fn run_git_probe_background_with_stdin<'a>(
    args: &'a [&'a str],
    cwd: &'a Path,
    stdin_bytes: &'a [u8],
) -> impl Future<Output = Result<Option<String>, AppError>> + 'a {
    super::probe(Origin::here(), args, cwd, Some(stdin_bytes))
}

/// Run a read-only Git command with `--no-optional-locks`, capturing at most
/// `max_bytes` of output under [`GitReadDeadline::Scan`].
#[track_caller]
pub fn run_git_background_bounded<'a>(
    args: &'a [&'a str],
    cwd: &'a Path,
    max_bytes: usize,
) -> impl Future<Output = Result<BoundedGitOutput, AppError>> + 'a {
    let origin = Origin::here();
    async move {
        let args = prepend_no_optional_locks(args);
        run_bounded_background(GitCall::new(origin, &args), cwd, max_bytes).await
    }
}

/// Read-only bounded counterpart to `run_git_safe_background`.
#[track_caller]
pub fn run_git_safe_background_bounded<'a>(
    subcommand_args: &'a [&'a str],
    flags: &'a [&'a str],
    positionals: &'a [&'a str],
    cwd: &'a Path,
    max_bytes: usize,
) -> impl Future<Output = Result<BoundedGitOutput, AppError>> + 'a {
    let origin = Origin::here();
    async move {
        validate_positionals(positionals)?;
        let safe_args = safe_path_args(subcommand_args, flags, positionals);
        let args = prepend_no_optional_locks(&safe_args);
        run_bounded_background(GitCall::new(origin, &args), cwd, max_bytes).await
    }
}

/// Read-only bounded counterpart to `run_git_safe_refs_background`.
#[track_caller]
pub fn run_git_safe_refs_background_bounded<'a>(
    subcommand_args: &'a [&'a str],
    flags: &'a [&'a str],
    positionals: &'a [&'a str],
    cwd: &'a Path,
    max_bytes: usize,
) -> impl Future<Output = Result<BoundedGitOutput, AppError>> + 'a {
    let origin = Origin::here();
    async move {
        validate_positionals(positionals)?;
        let safe_args = safe_ref_args(subcommand_args, flags, positionals);
        let args = prepend_no_optional_locks(&safe_args);
        run_bounded_background(GitCall::new(origin, &args), cwd, max_bytes).await
    }
}

async fn run_bounded_background(
    call: GitCall<'_>,
    cwd: &Path,
    max_bytes: usize,
) -> Result<BoundedGitOutput, AppError> {
    match capture(call, cwd, None, max_bytes, GitReadDeadline::Scan.limit()).await? {
        Captured::Output(output) if output.status.success() => {
            Ok(BoundedGitOutput::Bytes(output.stdout))
        }
        Captured::Output(output) => Err(call.refusal(&output.stderr)),
        Captured::StdoutExceeded => Ok(BoundedGitOutput::ExceededLimit),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn init_repo(dir: &Path) {
        for args in [
            &["init", "-q", "-b", "main"][..],
            &["config", "user.email", "t@t"],
            &["config", "user.name", "T"],
            &["config", "commit.gpgsign", "false"],
        ] {
            let status = std::process::Command::new("git")
                .args(args)
                .current_dir(dir)
                .status()
                .unwrap();
            assert!(status.success(), "git {args:?}");
        }
    }

    #[tokio::test]
    async fn bounded_capture_reports_limit_exceeded_without_failing() {
        let dir = tempfile::tempdir().unwrap();
        init_repo(dir.path());
        std::fs::write(dir.path().join("big.txt"), "a".repeat(16 * 1024)).unwrap();
        let status = std::process::Command::new("git")
            .args(["add", "big.txt"])
            .current_dir(dir.path())
            .status()
            .unwrap();
        assert!(status.success());
        let status = std::process::Command::new("git")
            .args(["commit", "-qm", "big"])
            .current_dir(dir.path())
            .status()
            .unwrap();
        assert!(status.success());

        let outcome = run_git_background_bounded(&["show", "HEAD:big.txt"], dir.path(), 4096)
            .await
            .unwrap();
        assert_eq!(outcome, BoundedGitOutput::ExceededLimit);
    }
}
