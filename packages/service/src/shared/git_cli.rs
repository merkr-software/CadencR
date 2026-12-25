//! The service's captured (non-PTY) Git runners. Each runner whose failures
//! telemetry reports is a `#[track_caller]` function returning a future rather
//! than an `async fn`, so they name the line that called it; see [`failure`].

use std::future::Future;
use std::path::{Path, PathBuf};

use crate::error::{AppError, Origin};

mod background;
mod batch_check;
mod failure;
mod launcher;
mod read_only;
mod redact;
mod spawn;
pub mod version;

pub use background::{
    git_ref_resolves_background, head_commit_exists, head_is_unborn, ref_exists_exactly,
    run_git_background, run_git_background_bounded, run_git_background_head_bytes,
    run_git_background_stream, run_git_background_with_stdin, run_git_background_within,
    run_git_output_background, run_git_probe_background, run_git_safe_background,
    run_git_safe_background_bounded, run_git_safe_background_within, run_git_safe_refs_background,
    run_git_safe_refs_background_bounded, BoundedGitOutput, GitReadDeadline,
};
pub(crate) use batch_check::{parse_batch_check_line, BatchCheckEntry};
pub use failure::git_output_error;
use failure::GitCall;
pub use read_only::{git_ref_resolves_readonly, run_git_readonly_bounded, run_git_readonly_bytes};
pub use spawn::{git_command, git_std_command};

tokio::task_local! {
    static LINKED_CHECKOUT: (PathBuf, PathBuf, PathBuf);
}

/// Bind Git processes in an operation to a verified linked checkout. If its
/// marker disappears, Git fails instead of discovering an ancestor checkout.
pub(crate) fn in_linked_checkout<T, F: Future<Output = T>>(
    binding: Option<(&Path, &Path)>,
    cwd: &Path,
    operation: F,
) -> impl Future<Output = T> + use<T, F> {
    let scope = binding
        .map(|(root, git_dir)| (root.to_path_buf(), cwd.to_path_buf(), git_dir.to_path_buf()));
    // Git workflows contain nested and concurrent command futures. Keep
    // their storage out of the task-local wrapper and caller's stack.
    let operation = Box::pin(operation);
    async move {
        match scope {
            Some(scope) => LINKED_CHECKOUT.scope(scope, operation).await,
            None => operation.await,
        }
    }
}

type CheckoutEnv = [(&'static str, PathBuf); 2];

/// The `GIT_DIR` / `GIT_WORK_TREE` pinning a Git process in `cwd` to the
/// operation's verified linked checkout, if [`in_linked_checkout`] bound one.
#[track_caller]
pub(crate) fn linked_checkout_env(cwd: &Path) -> Result<Option<CheckoutEnv>, AppError> {
    linked_checkout_env_for(Origin::here(), cwd)
}

/// [`linked_checkout_env`] for the code at `origin`, which runs Git in `cwd`.
fn linked_checkout_env_for(origin: Origin, cwd: &Path) -> Result<Option<CheckoutEnv>, AppError> {
    LINKED_CHECKOUT
        .try_with(|(root, feature_cwd, git_dir)| {
            if cwd == feature_cwd || cwd.starts_with(root) {
                // Pin the admin directory selected by the resolver. The
                // worktree's pointer can change while a request is running.
                if !root.join(".git").is_file() {
                    return Err(AppError::git_rejected_at(
                        origin,
                        None,
                        "The linked checkout marker is unavailable",
                    ));
                }
                Ok(Some([
                    ("GIT_DIR", git_dir.clone()),
                    ("GIT_WORK_TREE", root.clone()),
                ]))
            } else {
                Ok(None)
            }
        })
        .unwrap_or(Ok(None))
}

fn git_command_in(origin: Origin, cwd: &Path) -> Result<tokio::process::Command, AppError> {
    let mut command = git_command();
    if let Some(env) = linked_checkout_env_for(origin, cwd)? {
        command.envs(env);
    }
    command.current_dir(cwd);
    Ok(command)
}

/// Convert owned UTF-8 bytes into a `String` without copying in the common
/// valid-UTF-8 case, falling back to lossy replacement only when invalid bytes
/// are present. Avoids doubling peak memory on multi-MB diffs and outputs.
pub(crate) fn bytes_to_string_lossy(bytes: Vec<u8>) -> String {
    String::from_utf8(bytes)
        .unwrap_or_else(|error| String::from_utf8_lossy(error.as_bytes()).into_owned())
}

/// Run a git command with the given arguments in the specified working directory.
///
/// Prefer `run_git_safe` / `run_git_safe_refs` for new code — those validate
/// user-controlled positionals against flag-prefix injection. This raw variant
/// remains for call sites that compose fully static arg lists.
#[track_caller]
pub fn run_git<'a>(
    args: &'a [&'a str],
    cwd: &'a Path,
) -> impl Future<Output = Result<String, AppError>> + 'a {
    run_raw(GitCall::here(args), cwd)
}

/// Spawn a fully caller-controlled Git command and return its output even when
/// Git exits unsuccessfully. Callers that pass user-controlled values must run
/// [`guard_positionals`] first.
#[track_caller]
pub fn run_git_output_with_env<'a>(
    args: &'a [&'a str],
    cwd: &'a Path,
    env: &'a [(&'a str, &'a str)],
) -> impl Future<Output = Result<std::process::Output, AppError>> + 'a {
    output_with_env(GitCall::here(args), cwd, env)
}

async fn output_with_env(
    call: GitCall<'_>,
    cwd: &Path,
    env: &[(&str, &str)],
) -> Result<std::process::Output, AppError> {
    git_command_in(call.origin, cwd)?
        .args(call.args)
        .envs(env.iter().copied())
        .output()
        .await
        .map_err(|error| call.command_error(format!("Failed to spawn git: {error}")))
}

/// Run a git command with extra environment variables injected for this one
/// invocation. Used by the checkpoints subsystem to snapshot a worktree with an
/// **isolated index** (`GIT_INDEX_FILE`) so the user's real `.git/index` is
/// never touched, and to supply a deterministic committer identity to
/// `commit-tree` so it can't fail on a worktree with no configured `user.name`.
///
/// Composes a fully-static (caller-controlled) arg list — there is no
/// user-supplied positional here — so it does not run the flag-injection guard.
#[track_caller]
pub fn run_git_with_env<'a>(
    args: &'a [&'a str],
    cwd: &'a Path,
    env: &'a [(&'a str, &'a str)],
) -> impl Future<Output = Result<String, AppError>> + 'a {
    checked_with_env(GitCall::here(args), cwd, env)
}

async fn checked_with_env(
    call: GitCall<'_>,
    cwd: &Path,
    env: &[(&str, &str)],
) -> Result<String, AppError> {
    let output = output_with_env(call, cwd, env).await?;
    if !output.status.success() {
        return Err(call.refusal(&output.stderr));
    }
    Ok(bytes_to_string_lossy(output.stdout))
}

/// Make `dir` a repository whose first commit holds everything in it, as
/// Cadencr (`author_email`). Idempotent and repairing: `init` only without
/// `.git`, the commit only while `HEAD` does not resolve — so a folder created
/// or copied by hand, or a creation interrupted after `init`, is completed on
/// the next call and an existing history is never touched.
#[track_caller]
pub fn ensure_repository_with_initial_commit<'a>(
    dir: &'a Path,
    author_email: &'a str,
    message: &'a str,
) -> impl Future<Output = Result<(), AppError>> + 'a {
    initial_commit(Origin::here(), dir, author_email, message)
}

async fn initial_commit(
    origin: Origin,
    dir: &Path,
    author_email: &str,
    message: &str,
) -> Result<(), AppError> {
    let call = |args| GitCall::new(origin, args);
    if !dir.join(".git").exists() {
        // `init -b` needs Git 2.28; naming the unborn branch works on any Git.
        run_raw(call(&["init", "-q"]), dir).await?;
        run_raw(call(&["symbolic-ref", "HEAD", "refs/heads/main"]), dir).await?;
    }
    let head = output_with_env(call(&["rev-parse", "--verify", "HEAD"]), dir, &[]).await?;
    if head.status.success() {
        return Ok(());
    }
    run_raw(call(&["add", "-A"]), dir).await?;
    // A fresh repository inherits no identity of its own and `git commit`
    // refuses without one. `-c commit.gpgsign=false`: this commit is
    // Cadencr's, and a global signing config would stop it on a key prompt.
    let identity = [
        ("GIT_AUTHOR_NAME", "Cadencr"),
        ("GIT_AUTHOR_EMAIL", author_email),
        ("GIT_COMMITTER_NAME", "Cadencr"),
        ("GIT_COMMITTER_EMAIL", author_email),
    ];
    let commit = ["-c", "commit.gpgsign=false", "commit", "-qm", message];
    checked_with_env(call(&commit), dir, &identity).await?;
    Ok(())
}

/// Run a git command that operates on paths. Validates that no positional
/// starts with `-` (which would be parsed as a flag) and inserts `--` between
/// flags and positionals so the tokens cannot be reinterpreted as options.
///
/// Layout: `git <subcommand_args>... <flags>... -- <positionals>...`
///
/// Use for subcommands whose trailing positionals are file paths: `diff`,
/// `blame`, `log -- <path>`, `checkout -- <path>` (file-checkout form), etc.
#[track_caller]
pub fn run_git_safe<'a>(
    subcommand_args: &'a [&'a str],
    flags: &'a [&'a str],
    positionals: &'a [&'a str],
    cwd: &'a Path,
) -> impl Future<Output = Result<String, AppError>> + 'a {
    let origin = Origin::here();
    async move {
        validate_positionals(positionals)?;
        let args = safe_path_args(subcommand_args, flags, positionals);
        run_raw(GitCall::new(origin, &args), cwd).await
    }
}

/// Run a git command whose positionals are refs (branches, SHAs) rather than
/// file paths — `--` changes the meaning of these subcommands (e.g.
/// `git checkout -- foo` treats `foo` as a path, not a branch). We only
/// validate that positionals do not start with `-`.
///
/// Layout: `git <subcommand_args>... <flags>... <positionals>...`
#[track_caller]
pub fn run_git_safe_refs<'a>(
    subcommand_args: &'a [&'a str],
    flags: &'a [&'a str],
    positionals: &'a [&'a str],
    cwd: &'a Path,
) -> impl Future<Output = Result<String, AppError>> + 'a {
    let origin = Origin::here();
    async move {
        let stdout = safe_refs_bytes(origin, subcommand_args, flags, positionals, cwd).await?;
        Ok(bytes_to_string_lossy(stdout))
    }
}

/// Raw-byte variant of [`run_git_safe_refs`] for binary blobs such as images.
#[track_caller]
pub fn run_git_safe_refs_bytes<'a>(
    subcommand_args: &'a [&'a str],
    flags: &'a [&'a str],
    positionals: &'a [&'a str],
    cwd: &'a Path,
) -> impl Future<Output = Result<Vec<u8>, AppError>> + 'a {
    safe_refs_bytes(Origin::here(), subcommand_args, flags, positionals, cwd)
}

async fn safe_refs_bytes(
    origin: Origin,
    subcommand_args: &[&str],
    flags: &[&str],
    positionals: &[&str],
    cwd: &Path,
) -> Result<Vec<u8>, AppError> {
    validate_positionals(positionals)?;
    let args = safe_ref_args(subcommand_args, flags, positionals);
    run_raw_bytes(GitCall::new(origin, &args), cwd).await
}

fn safe_path_args<'a>(
    subcommand_args: &[&'a str],
    flags: &[&'a str],
    positionals: &[&'a str],
) -> Vec<&'a str> {
    let mut args = Vec::with_capacity(subcommand_args.len() + flags.len() + positionals.len() + 1);
    args.extend_from_slice(subcommand_args);
    args.extend_from_slice(flags);
    args.push("--");
    args.extend_from_slice(positionals);
    args
}

fn safe_ref_args<'a>(
    subcommand_args: &[&'a str],
    flags: &[&'a str],
    positionals: &[&'a str],
) -> Vec<&'a str> {
    let mut args = Vec::with_capacity(subcommand_args.len() + flags.len() + positionals.len());
    args.extend_from_slice(subcommand_args);
    args.extend_from_slice(flags);
    args.extend_from_slice(positionals);
    args
}

fn validate_positionals(positionals: &[&str]) -> Result<(), AppError> {
    for p in positionals {
        if p.starts_with('-') {
            return Err(AppError::BadRequest(format!(
                "refusing to pass flag-prefixed value to git: {p:?}"
            )));
        }
    }
    Ok(())
}

/// Validate user-controlled positionals for flag-prefix injection. Use in
/// call sites that need to keep their existing `Command` setup (e.g. to
/// inspect non-zero exit codes as first-class outcomes rather than errors).
pub fn guard_positionals(positionals: &[&str]) -> Result<(), AppError> {
    validate_positionals(positionals)
}

/// Spawn `git` with `args` in `cwd`. Returns stdout on success. A spawn
/// failure is an internal `GitCommandError`; a non-zero exit is a user-facing
/// `GitRejected` carrying the (sanitized) stderr.
///
/// This is the default / mutating spawn path. Use it for any command that
/// is part of a user-initiated flow — `commit`, `push`, `merge`, `rebase`,
/// `cherry-pick`, `reset`, `stash`, `fetch`, etc. — so any required git
/// locks behave with normal semantics.
///
/// For **periodic / read-style** commands issued from polling or
/// observational code paths (the watcher, UI cleanliness probes, post-
/// commit snapshot refreshes), use [`run_git_background`] instead so they
/// pass `--no-optional-locks` and can't race a concurrent user-initiated
/// mutation for `.git/index.lock`.
async fn run_raw(call: GitCall<'_>, cwd: &Path) -> Result<String, AppError> {
    let stdout = run_raw_bytes(call, cwd).await?;
    Ok(bytes_to_string_lossy(stdout))
}

async fn run_raw_bytes(call: GitCall<'_>, cwd: &Path) -> Result<Vec<u8>, AppError> {
    let output = output_with_env(call, cwd, &[]).await?;
    if !output.status.success() {
        return Err(call.refusal(&output.stderr));
    }
    Ok(output.stdout)
}

/// Run a git command and return the **raw** stderr verbatim on failure
/// (only the home-dir prefix is stripped to avoid leaking the user's
/// real path). Intended for user-facing operations like commit and push
/// where the original git error message is the actionable signal —
/// `error-handling.md` forbids dropping it. Validates positionals against
/// flag-prefix injection.
///
/// Layout: `git <subcommand_args>... <flags>... <positionals>...`
#[track_caller]
pub fn run_git_capture<'a>(
    subcommand_args: &'a [&'a str],
    flags: &'a [&'a str],
    positionals: &'a [&'a str],
    cwd: &'a Path,
) -> impl Future<Output = Result<String, AppError>> + 'a {
    let origin = Origin::here();
    async move {
        validate_positionals(positionals)?;
        let args = safe_ref_args(subcommand_args, flags, positionals);
        let call = GitCall::new(origin, &args);
        let output = output_with_env(call, cwd, &[]).await?;
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            return Err(call.rejected(redact::scrub_home_prefix(stderr.trim())));
        }
        Ok(bytes_to_string_lossy(output.stdout))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::env::temp_dir;

    #[tokio::test]
    async fn run_git_safe_rejects_flag_positional() {
        let err = run_git_safe(&["log"], &[], &["--upload-pack=evil"], &temp_dir())
            .await
            .unwrap_err();
        assert!(matches!(err, AppError::BadRequest(_)), "{err:?}");
    }

    #[tokio::test]
    async fn run_git_safe_refs_rejects_flag_positional() {
        let err = run_git_safe_refs(
            &["merge"],
            &["--no-ff"],
            &["--exec=curl attacker"],
            &temp_dir(),
        )
        .await
        .unwrap_err();
        assert!(matches!(err, AppError::BadRequest(_)), "{err:?}");
    }

    #[tokio::test]
    async fn run_git_capture_rejects_flag_positional() {
        let err = run_git_capture(&["log"], &[], &["--upload-pack=evil"], &temp_dir())
            .await
            .unwrap_err();
        assert!(matches!(err, AppError::BadRequest(_)), "{err:?}");
    }

    #[tokio::test]
    async fn run_git_safe_accepts_benign_positional() {
        // Validation runs before spawn; we only care that validation itself
        // passes. Use a non-existent cwd so git fails fast after validation.
        let cwd = temp_dir().join("cadencr-no-such-dir-git-safe");
        let err = run_git_safe(&["log"], &[], &["foo/bar.txt"], &cwd)
            .await
            .unwrap_err();
        // Must NOT be BadRequest from our validator.
        match err {
            AppError::BadRequest(_) => panic!("validation should pass for non-flag positional"),
            _ => {}
        }
    }
}
