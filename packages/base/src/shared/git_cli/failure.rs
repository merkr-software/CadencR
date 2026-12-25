//! Errors of a Git command, built for the code that asked for it.
//!
//! `#[track_caller]` does not reach into an `async fn`, so every runner whose
//! failures telemetry reports is a plain `#[track_caller]` function returning
//! a future: it captures its caller's [`Origin`] before the future starts and
//! hands it down in a [`GitCall`]. A failure then points at the line that ran
//! Git, not at this module, and telemetry learns only the command's curated
//! subcommand. (The `read_only` runners stay `async fn`: their failures are
//! `BadRequest`s, which are never reported.)

use std::time::Duration;

use crate::error::{AppError, GitFailureKind, GitRejection, Origin};
use crate::shared::diagnostics::GitSubcommand;

use super::redact::{redact_paths, sanitize_git_stderr, scrub_home_prefix};

/// One Git command (its final arguments) and the code that asked for it.
#[derive(Clone, Copy)]
pub(super) struct GitCall<'a> {
    pub(super) origin: Origin,
    pub(super) args: &'a [&'a str],
}

impl<'a> GitCall<'a> {
    pub(super) fn new(origin: Origin, args: &'a [&'a str]) -> Self {
        Self { origin, args }
    }

    #[track_caller]
    pub(super) fn here(args: &'a [&'a str]) -> Self {
        Self::new(Origin::here(), args)
    }

    fn subcommand(self) -> Option<GitSubcommand> {
        Some(GitSubcommand::of(self.args))
    }

    /// The arguments as they may appear in a message: path-redacted like
    /// stderr, since a worktree or repository path in them would otherwise
    /// reach the response body, remote devices included.
    fn command_line(self) -> String {
        redact_paths(&self.args.join(" "))
    }

    /// Git could not be started, read or waited for: a masked 500.
    pub(super) fn command_error(self, message: impl Into<String>) -> AppError {
        AppError::git_command_at(self.origin, self.subcommand(), message)
    }

    /// Git ran past `limit` and was killed: a masked 500.
    pub(super) fn timed_out(self, limit: Duration) -> AppError {
        self.command_error(format!(
            "git {} timed out after {} seconds",
            self.command_line(),
            limit.as_secs()
        ))
    }

    /// Git refused with `message`, which must already be sanitized.
    pub(super) fn rejected(self, message: impl Into<String>) -> AppError {
        AppError::git_rejected_at(self.origin, self.subcommand(), message)
    }

    /// Git exited non-zero: `git <args> failed: <stderr>` as a user-facing
    /// refusal, arguments and stderr path-redacted. Only git's own words pick
    /// the code: a commit message or a path in the arguments must not.
    pub(super) fn refusal(self, stderr: &[u8]) -> AppError {
        let stderr = sanitize_git_stderr(String::from_utf8_lossy(stderr).trim());
        AppError::GitRejected(GitRejection {
            kind: GitFailureKind::classify(&stderr),
            message: format!("git {} failed: {stderr}", self.command_line()),
            origin: self.origin,
            subcommand: self.subcommand(),
        })
    }
}

/// Convert a captured non-zero Git result into the standard user-facing error
/// while retaining both output streams when Git split useful context between
/// them.
#[track_caller]
pub fn git_output_error(args: &[&str], output: &std::process::Output) -> AppError {
    let stderr = scrub_home_prefix(String::from_utf8_lossy(&output.stderr).trim());
    let stdout = scrub_home_prefix(String::from_utf8_lossy(&output.stdout).trim());
    let detail = match (stderr.as_str(), stdout.as_str()) {
        ("", "") => "git exited without an error message".to_string(),
        ("", stdout) => stdout.to_string(),
        (stderr, "") => stderr.to_string(),
        (stderr, stdout) => format!("{stderr} ({stdout})"),
    };
    GitCall::here(args).rejected(format!(
        "git {} failed: {detail}",
        scrub_home_prefix(&args.join(" "))
    ))
}

#[cfg(test)]
mod tests {
    use std::future::Future;
    use std::ops::ControlFlow;
    use std::path::Path;
    use std::pin::Pin;

    use super::super::*;
    use super::*;

    #[test]
    fn a_refusal_redacts_paths_in_its_arguments() {
        let error = GitCall::here(&[
            "worktree",
            "remove",
            "/Users/someone/.cadencr/worktrees/demo",
        ])
        .refusal(b"fatal: '/Users/someone/.cadencr/worktrees/demo' is not a working tree");
        let message = error.to_string();
        assert!(!message.contains("someone"), "{message}");
        assert!(
            message.contains("git worktree remove <path> failed"),
            "{message}"
        );
    }

    /// A refusal's code comes from git's stderr, never from its arguments.
    #[test]
    fn a_refusal_is_classified_on_git_stderr_only() {
        let quoted = "fix: not a git repository (or any of the parent directories)";
        let args = ["commit", "-m", quoted];
        let call = GitCall::here(&args);
        let error = call.refusal(b"error: gpg failed to sign the data");
        assert_eq!(error.code(), "GIT_COMMAND_FAILED");
        assert!(error.to_string().contains(quoted), "{error}");
        let refused =
            call.refusal(b"fatal: not a git repository (or any of the parent directories): .git");
        assert_eq!(refused.code(), "GIT_NOT_A_REPOSITORY");
    }

    const FILE: &str = "src/shared/git_cli/failure.rs";
    const NO: &[&str] = &[];

    type Failing<'a> = Pin<Box<dyn Future<Output = Result<(), AppError>> + 'a>>;

    /// A runner's future, the line it is called on (`line!()` of the macro
    /// call: keep each case on one line) and the subcommand it must report.
    macro_rules! at {
        (none, $runner:expr) => {
            (
                line!(),
                None,
                Box::pin(async { $runner.await.map(drop) }) as Failing<'_>,
            )
        };
        ($subcommand:literal, $runner:expr) => {
            (
                line!(),
                Some($subcommand),
                Box::pin(async { $runner.await.map(drop) }) as Failing<'_>,
            )
        };
    }

    /// Runners are not `async fn`s so that their failures name the line that
    /// called them (here, in this file), not their own module or this one's
    /// helpers: every reported runner, refusal or spawn failure, composite
    /// runners and the linked checkout guard included.
    #[tokio::test]
    async fn every_runner_failure_reports_its_caller_and_curated_subcommand() {
        let temp = tempfile::tempdir().unwrap();
        let d = temp.path(); // In no repository.
        let gone = Path::new("/nonexistent/cadencr-git-cli-caller-test");
        let each = |_: &[u8]| ControlFlow::Continue(());
        let probe = GitReadDeadline::Probe;
        let checkout = Some((d, d)); // A linked checkout whose marker is missing.
        let (batch, blob) = (
            ["cat-file", "--batch-check"],
            ["cat-file", "blob", "HEAD:a"],
        );
        // One row per line: `at!` pairs each runner with the line it is on.
        #[rustfmt::skip]
        let cases = [
            at!("status", run_git(&["status"], d)),
            at!("log", run_git(&["log"], gone)),
            at!("status", run_git_output_with_env(&["status"], gone, &[])),
            at!("status", run_git_with_env(&["status"], d, &[])),
            at!("init", ensure_repository_with_initial_commit(gone, "a@b", "m")),
            at!("diff", run_git_safe(&["diff"], NO, &["a"], d)),
            at!("log", run_git_safe_refs(&["log"], NO, &["main"], d)),
            at!("show", run_git_safe_refs_bytes(&["show"], NO, &["HEAD"], d)),
            at!("commit", run_git_capture(&["commit"], &["-m", "x"], NO, d)),
            at!("diff", run_git_background(&["diff"], d)),
            at!("status", run_git_background_within(&["status"], d, probe)),
            at!("status", run_git_output_background(&["status"], gone)),
            at!("rev-parse", git_ref_resolves_background("HEAD", d)),
            at!("symbolic-ref", run_git_probe_background(&["symbolic-ref", "HEAD"], d)),
            at!("ls-files", run_git_safe_background(&["ls-files"], NO, &["a"], d)),
            at!("ls-files", run_git_safe_background_within(&["ls-files"], NO, &["a"], d, probe)),
            at!("log", run_git_safe_refs_background(&["log"], NO, &["main"], d)),
            at!("symbolic-ref", head_is_unborn(d)),
            at!("rev-parse", head_commit_exists(d)),
            at!("for-each-ref", ref_exists_exactly("refs/heads/main", d)),
            at!("cat-file", run_git_background_with_stdin(&batch, d, b"HEAD\n")),
            at!("show", run_git_background_bounded(&["show"], d, 9)),
            at!("diff", run_git_safe_background_bounded(&["diff"], NO, &["a"], d, 9)),
            at!("log", run_git_safe_refs_background_bounded(&["log"], NO, &["main"], d, 9)),
            at!("cat-file", run_git_background_head_bytes(&blob, d, 9)),
            at!("show", run_git_background_stream(&["show"], d, 9, each)),
            at!(none, in_linked_checkout(checkout, d, run_git(&["status"], d))),
            at!(none, in_linked_checkout(checkout, d, run_git_background(&["status"], d))),
            at!(none, in_linked_checkout(checkout, d, async { linked_checkout_env(d) })),
        ];
        for (line, subcommand, runner) in cases {
            let error = runner.await.expect_err("the runner fails");
            let expected = (FILE.to_string(), line, subcommand);
            assert_eq!(error.reported_site(), Some(expected), "{error:?}");
        }
    }

    #[test]
    fn a_captured_output_error_reports_its_caller() {
        let output = git_std_command()
            .args(["rev-parse", "--verify", "HEAD"])
            .current_dir(tempfile::tempdir().unwrap().path())
            .output()
            .unwrap();
        let line = line!() + 1;
        let error = git_output_error(&["rev-parse", "--verify", "HEAD"], &output);
        let expected = (FILE.to_string(), line, Some("rev-parse"));
        assert_eq!(error.reported_site(), Some(expected));
    }
}
